const Item = require("../../../../models/Owner/Menu/item-model");
const { recalculateOrderBilling } = require("../../../../utils/orderBillingRecalculator");
const { restoreInventoryForOrder, restoreInventoryForKotItems } = require("../../Inventory/inventory-deduction-helper");
const {
    notifyCustomerOnOrderCancellation,
    notifyStaffOnOrderCancelled,
} = require("../../../../utils/fcmNotificationService");
const {
    computeOrderNetCollectedTotal,
    computePartialItemRefundAmount,
} = require("../../../../utils/orderRefundCalculator");
const {
    pushStatusLogIfNotDuplicate,
    processGatewayRefundForOrder,
    syncCustomerOrderCancellation,
} = require("../../../../utils/ownerOrderServiceHelper");
const {
    resolveOrderActorIdentity,
    applyOrderCancellationAttribution,
} = require("../../../../utils/orderAttributionHelper");
const {
    resolveOwnerAndManagerContext,
    loadOwnerAndOrderContext,
    computeItemRegularAmount,
    releaseOrderTables,
    releaseOrderPromosOnFullCancel,
    applyFullOrderCancellationFromKotOrItem,
} = require("./orderSharedHelper");

/**
 * Shared tender reversal, cashback clawback, and Customer Wallet refund transfer
 * for Order, KOT, and KOT-Item cancellations. Falls back to Gateway/Cash only
 * if no customer phone is associated with the order.
 */
const executeOrderCancellationRefunds = async ({
    ownerDbConnection,
    order,
    refundDelta = 0,
    reason = "Order cancelled",
    isPartialRefund = false,
    cancelRatio = 1,
    actorId = null,
    actor = "",
    refundViaGateway = true,
}) => {
    let tenderReverse = {
        walletRefunded: 0,
        giftCardRefunded: 0,
        cashOrGatewayRefundedToWallet: 0,
        cashOrGatewayRefund: refundDelta,
        cashbackClawedBack: 0,
    };

    const hasReversible =
        refundDelta > 0 ||
        Number(order.walletPaidAmount || 0) > 0 ||
        Number(order.giftCardPaidAmount || 0) > 0 ||
        Boolean(order.cashback?.credited);

    if (hasReversible) {
        try {
            const { reverseTendersAndClawbackOnCancel } = require("../../../../utils/cashbackValidator");
            tenderReverse = await reverseTendersAndClawbackOnCancel({
                ownerDbConnection,
                order,
                refundAmount: refundDelta,
                reason,
                isPartialRefund,
                cancelRatio,
                employeeId: actorId ?? null,
                employeeName: actor || "",
                transferRemainingToWallet: true,
            });
        } catch (tenderRevErr) {
            console.error("Error reversing tenders/cashback on cancellation:", tenderRevErr);
        }
    }

    const toWallet = Number(tenderReverse.cashOrGatewayRefundedToWallet || 0);
    const prevToWallet = Number(order.refundedCashOrGatewayToWallet || 0);
    let orderNeedsSave = false;

    if (toWallet > 0) {
        order.refundedCashOrGatewayToWallet = Number((prevToWallet + toWallet).toFixed(order.decimal || 2));
        orderNeedsSave = true;
    }

    const resolvedRefundMethod = (() => {
        const hasWallet = toWallet > 0 || Number(tenderReverse.walletRefunded || 0) > 0;
        const hasGiftCard = Number(tenderReverse.giftCardRefunded || 0) > 0;
        const hasFallback = Number(tenderReverse.cashOrGatewayRefund || 0) > 0;
        if (hasWallet && hasGiftCard) return "Gift Card & User Wallet";
        if (hasWallet) return "User Wallet";
        if (hasGiftCard) return "Gift Card";
        if (hasFallback) return "Cash / Payment Gateway";
        return "";
    })();

    if (resolvedRefundMethod && Array.isArray(order.refundDetails) && order.refundDetails.length > 0) {
        for (const entry of order.refundDetails) {
            if (entry && !entry.refundMethod) {
                entry.refundMethod = resolvedRefundMethod;
                orderNeedsSave = true;
            }
        }
        if (orderNeedsSave) {
            order.markModified("refundDetails");
        }
    }

    if (orderNeedsSave) {
        await order.save().catch((e) => console.error("Error persisting wallet refund tracking on order:", e));
    }

    let gatewayRefund = { attempted: false };
    if (tenderReverse.cashOrGatewayRefund > 0 && refundViaGateway !== false) {
        gatewayRefund = await processGatewayRefundForOrder({
            ownerDbConnection,
            order,
            amount: tenderReverse.cashOrGatewayRefund,
            reason,
            actor,
        });
    }

    return { tenderReverse, gatewayRefund };
};

/**
 * Recalculate billing totals on UnPaid orders after partial KOT or item cancellation.
 */
const recalculateUnpaidOrderAfterPartialCancel = async (ownerDbConnection, order, logLabel) => {
    try {
        const Branch = require("../../../../models/Owner/Main/branch-model");
        const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
        const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        const branchData = (await BranchModel.findOne({ branchid: order.branchid }).lean()) || {};
        const branchSetting = (await BranchSettingModel.findOne({ branchid: order.branchid }).lean()) || {};
        const ItemModel = ownerDbConnection.model("Item", Item);
        const catalogItems = await ItemModel.find().lean();

        recalculateOrderBilling(order, branchSetting, branchData, {}, branchData.decimal || 2, catalogItems);
        const { recomputeLinkedReservationDepositOnOrder } = require("../../../../utils/reservationDepositHelper");
        await recomputeLinkedReservationDepositOnOrder({
            ownerDbConnection,
            orderDoc: order,
            branchSettingDoc: branchSetting,
        }).catch(() => {});
    } catch (calcErr) {
        console.log(`Error recalculating order billing after ${logLabel}:`, calcErr);
    }
};

const cancel_order = async (req, res) => {
    const { ownerId, id } = req.params;
    const { cancelReason } = req.body;

    try {
        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel the order" });
        }

        const loaded = await loadOwnerAndOrderContext(req, ownerId, id);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, OrderModel, order } = loaded;

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        const { actorId, actorName: actor } = resolveOrderActorIdentity(req, owner, decodedToken);
        const now = new Date().toISOString();

        const previousPaymentStatus = order.paymentstatus;
        const newPaymentStatus = previousPaymentStatus === "Paid" ? "Refunded" : "Void";

        order.orderstatus = "Cancelled";
        applyOrderCancellationAttribution(order, {
            employeeId: actorId,
            employeeName: actor,
            reason: trimmedReason,
            isPaidOrder: previousPaymentStatus === "Paid",
        });
        order.cancelledat = now;
        order.updatedAt = now;
        order.paymentstatus = newPaymentStatus;

        let refundDelta = 0;
        if (previousPaymentStatus === "Paid") {
            const netCollectedTotal = order.balanceDue != null
                ? Math.max(0, (Number(order.balanceDue) || 0) + (Number(order.giftCardPaidAmount) || 0) + (Number(order.walletPaidAmount) || 0))
                : Math.max(0, (Number(order.totalprice) || 0) - (Number(order.reservationDepositApplied) || 0));
            const remainingToRefund = Math.max(0, Number((netCollectedTotal - (Number(order.refundAmount) || 0)).toFixed(order.decimal || 2)));
            refundDelta = remainingToRefund;
            order.refundAmount = Number(((order.refundAmount || 0) + remainingToRefund).toFixed(order.decimal || 2));
            if (!Array.isArray(order.refundDetails)) {
                order.refundDetails = [];
            }
            if (refundDelta > 0) {
                order.refundDetails.push({
                    refundType: "order",
                    amount: refundDelta,
                    reason: trimmedReason,
                    refundedBy: actor,
                    refundedByEmployeeId: actorId,
                    refundedAt: now,
                });
            }
            order.markModified("refundAmount");
            order.markModified("refundDetails");
        }

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: "Cancelled",
            updatedByEmployeeName: actor,
            updatedAt: now,
        }, "newStatus");

        if (Array.isArray(order.kotDetails)) {
            order.kotDetails.forEach((kot) => {
                if (kot.kotStatus !== "Completed" && kot.kotStatus !== "Cancelled") {
                    kot.kotStatus = "Cancelled";
                    kot.cancelreason = trimmedReason;
                    kot.cancelledby = actor;
                    kot.cancelledat = now;
                    if (!Array.isArray(kot.kotstatusLogs)) {
                        kot.kotstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(kot.kotstatusLogs, {
                        newkotStatus: "Cancelled",
                        updatedAt: now,
                    }, "newkotStatus");
                }
                if (Array.isArray(kot.kotItems)) {
                    kot.kotItems.forEach((item) => {
                        if (item.itemStatus !== "Completed" && item.itemStatus !== "Cancelled") {
                            item.itemStatus = "Cancelled";
                            if (!item.amount || Number(item.amount) === 0) {
                                item.amount = computeItemRegularAmount(item, order.decimal || 2);
                            }
                            item.cancelreason = trimmedReason;
                            item.cancelledby = actor;
                            item.cancelledat = now;
                            if (!Array.isArray(item.itemstatusLogs)) {
                                item.itemstatusLogs = [];
                            }
                            pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                                newitemStatus: "Cancelled",
                                updatedAt: now,
                            }, "newitemStatus");
                        }
                    });
                }
            });
        }

        await releaseOrderTables(ownerDbConnection, OrderModel, order, {
            checkOtherActive: false,
            logContext: "order cancellation",
        });

        try {
            await restoreInventoryForOrder(ownerDbConnection, owner.ownerid, order.branchid, order, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
        } catch (invErr) {
            console.error("Error restoring inventory on order cancellation:", invErr);
        }

        order.markModified("kotDetails");
        await order.save();

        await releaseOrderPromosOnFullCancel({
            ownerDbConnection,
            owner,
            order,
            trimmedReason,
            actorId,
            actor,
            loyaltyFallbackReason: "Order cancelled",
            logScope: "order cancellation",
        });

        const { gatewayRefund } = await executeOrderCancellationRefunds({
            ownerDbConnection,
            order,
            refundDelta,
            reason: trimmedReason || "Order cancelled",
            isPartialRefund: false,
            cancelRatio: 1,
            actorId,
            actor,
            refundViaGateway: req.body?.refundViaGateway !== false,
        });

        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            trimmedReason,
            actor,
            now,
            allKotsCancelled: true,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "order",
            allKotsCancelled: true,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on order cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "order",
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on order cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Order cancelled successfully",
            gatewayRefund,
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
                cancelreason: order.cancelreason,
                cancelledby: order.cancelledby,
                cancelledat: order.cancelledat,
                paymentStatus: order.paymentstatus,
            },
        });
    } catch (error) {
        console.log("Error cancelling order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_kot = async (req, res) => {
    const { ownerId, orderId } = req.params;
    const { kotNo, cancelReason } = req.body;

    try {
        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel KOT" });
        }

        const loaded = await loadOwnerAndOrderContext(req, ownerId, orderId);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, OrderModel, order } = loaded;

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        const targetKot = (order.kotDetails || []).find((k) => Number(k.kotNo) === Number(kotNo));
        if (!targetKot) {
            return res.status(404).json({ message: `KOT #${kotNo} not found in order` });
        }

        if (targetKot.kotStatus === "Cancelled") {
            return res.status(400).json({ message: `KOT #${kotNo} is already cancelled` });
        }

        if (targetKot.kotStatus === "Completed") {
            return res.status(400).json({ message: `Completed KOT #${kotNo} cannot be cancelled` });
        }

        const { actorId, actorName: actor } = resolveOrderActorIdentity(req, owner, decodedToken);
        const now = new Date().toISOString();

        targetKot.kotStatus = "Cancelled";
        targetKot.cancelreason = trimmedReason;
        targetKot.cancelledby = actor;
        targetKot.cancelledat = now;
        if (!Array.isArray(targetKot.kotstatusLogs)) {
            targetKot.kotstatusLogs = [];
        }
        pushStatusLogIfNotDuplicate(targetKot.kotstatusLogs, {
            newkotStatus: "Cancelled",
            updatedAt: now,
        }, "newkotStatus");

        const isPaidOrder = order.paymentstatus === "Paid" || order.paymentstatus === "Refunded";

        if (Array.isArray(targetKot.kotItems)) {
            targetKot.kotItems.forEach((item) => {
                if (item.itemStatus !== "Completed" && item.itemStatus !== "Cancelled") {
                    item.itemStatus = "Cancelled";
                    const regularAmount = computeItemRegularAmount(item, order.decimal || 2);

                    if (isPaidOrder) {
                        item.amount = regularAmount;
                    } else {
                        item.amount = 0;
                        if (Array.isArray(item.appliedTaxes)) {
                            item.appliedTaxes.forEach((t) => { t.calculatedAmount = 0; });
                        }
                    }

                    item.cancelreason = trimmedReason;
                    item.cancelledby = actor;
                    item.cancelledat = now;
                    if (!Array.isArray(item.itemstatusLogs)) {
                        item.itemstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                        newitemStatus: "Cancelled",
                        updatedAt: now,
                    }, "newitemStatus");
                }
            });
        }

        const orderDecimals = order.decimal ?? 2;
        const kotRefundItems = [];
        (targetKot.kotItems || []).forEach((item) => {
            const itemQty = Number(item.qty ?? item.quantity) || 1;
            const itemAmt = computePartialItemRefundAmount({
                order,
                item,
                decimalPlaces: orderDecimals,
            });
            kotRefundItems.push({
                refundType: "kot",
                itemId: String(item._id || item.itemid || ""),
                itemname: item.itemname || "",
                kotNo: Number(targetKot.kotNo),
                qty: itemQty,
                amount: itemAmt,
                reason: trimmedReason,
                refundedBy: actor,
                refundedByEmployeeId: actorId,
                refundedAt: now,
            });
        });

        const allKotsCancelled = (order.kotDetails || []).every((k) => k.kotStatus === "Cancelled");
        let kotRefundDelta = 0;

        if (allKotsCancelled) {
            kotRefundDelta = await applyFullOrderCancellationFromKotOrItem({
                ownerDbConnection,
                OrderModel,
                order,
                actorId,
                actor,
                trimmedReason,
                now,
                tableLogContext: "KOT cancellation",
            });
        } else if (isPaidOrder) {
            if (!Array.isArray(order.refundDetails)) {
                order.refundDetails = [];
            }
            const maxNetCollected = computeOrderNetCollectedTotal(order);
            kotRefundItems.forEach((kItem) => {
                const alreadyRefunded = order.refundDetails.some((r) => r.itemId === kItem.itemId);
                if (!alreadyRefunded) {
                    const prevRefunded = Number(order.refundAmount) || 0;
                    const remainingCap = Math.max(0, Number((maxNetCollected - prevRefunded).toFixed(orderDecimals)));
                    const cappedItemAmt = Math.min(kItem.amount, remainingCap);
                    kItem.amount = cappedItemAmt;
                    kotRefundDelta = Number((kotRefundDelta + cappedItemAmt).toFixed(orderDecimals));
                    order.refundAmount = Number((prevRefunded + cappedItemAmt).toFixed(orderDecimals));
                    order.refundDetails.push(kItem);
                }
            });
            order.markModified("refundAmount");
            order.markModified("refundDetails");
        } else {
            await recalculateUnpaidOrderAfterPartialCancel(ownerDbConnection, order, "KOT cancellation");
        }

        order.updatedAt = now;

        try {
            if (!targetKot.inventoryRestored) {
                await restoreInventoryForKotItems(ownerDbConnection, owner.ownerid, order.branchid, targetKot.kotItems, order.orderno, targetKot.kotNo, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
                targetKot.inventoryRestored = true;
                targetKot.inventoryDeducted = false;
            }
        } catch (invErr) {
            console.error("Error restoring inventory on KOT cancellation:", invErr);
        }

        await order.save();

        if (allKotsCancelled) {
            await releaseOrderPromosOnFullCancel({
                ownerDbConnection,
                owner,
                order,
                trimmedReason,
                actorId,
                actor,
                loyaltyFallbackReason: "All KOTs cancelled",
                logScope: "KOT cancellation",
            });
        }

        const baseTotal = Math.max(0.01, Number(order.totalprice || order.subtotalprice || 1));
        const cancelRatio = allKotsCancelled ? 1 : Math.min(1, kotRefundDelta / baseTotal);
        const { gatewayRefund } = await executeOrderCancellationRefunds({
            ownerDbConnection,
            order,
            refundDelta: kotRefundDelta,
            reason: trimmedReason || "KOT cancelled",
            isPartialRefund: !allKotsCancelled,
            cancelRatio,
            actorId,
            actor,
            refundViaGateway: req.body?.refundViaGateway !== false,
        });

        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            cancelledKot: targetKot,
            trimmedReason,
            actor,
            now,
            allKotsCancelled,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "kot",
            cancelledKot: targetKot,
            allKotsCancelled,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on KOT cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "kot",
            cancelledKot: targetKot,
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on KOT cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "KOT cancelled successfully",
            gatewayRefund,
            order: order.toObject(),
        });
    } catch (error) {
        console.log("Error cancelling KOT:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_kot_item = async (req, res) => {
    const { ownerId, orderId } = req.params;
    const { kotNo, itemId, cancelReason } = req.body;

    try {
        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel item" });
        }

        const loaded = await loadOwnerAndOrderContext(req, ownerId, orderId);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, OrderModel, order } = loaded;

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        const targetKot = (order.kotDetails || []).find((k) => Number(k.kotNo) === Number(kotNo));
        if (!targetKot) {
            return res.status(404).json({ message: `KOT #${kotNo} not found in order` });
        }

        const targetItem = (targetKot.kotItems || []).find((i) => String(i._id) === String(itemId) || String(i.itemid) === String(itemId));
        if (!targetItem) {
            return res.status(404).json({ message: "Item not found in KOT" });
        }

        if (targetItem.itemStatus === "Cancelled") {
            return res.status(400).json({ message: "Item is already cancelled" });
        }

        if (targetItem.itemStatus === "Completed") {
            return res.status(400).json({ message: "Completed item cannot be cancelled" });
        }

        const { actorId, actorName: actor } = resolveOrderActorIdentity(req, owner, decodedToken);
        const now = new Date().toISOString();

        const isPaidOrder = order.paymentstatus === "Paid" || order.paymentstatus === "Refunded";

        targetItem.itemStatus = "Cancelled";
        const itemQty = Number(targetItem.qty ?? targetItem.quantity) || 1;
        const targetItemAmt = computeItemRegularAmount(targetItem, order.decimal || 2);

        if (isPaidOrder) {
            targetItem.amount = targetItemAmt;
        } else {
            targetItem.amount = 0;
            if (Array.isArray(targetItem.appliedTaxes)) {
                targetItem.appliedTaxes.forEach((t) => { t.calculatedAmount = 0; });
            }
        }

        targetItem.cancelreason = trimmedReason;
        targetItem.cancelledby = actor;
        targetItem.cancelledat = now;
        if (!Array.isArray(targetItem.itemstatusLogs)) {
            targetItem.itemstatusLogs = [];
        }
        pushStatusLogIfNotDuplicate(targetItem.itemstatusLogs, {
            newitemStatus: "Cancelled",
            updatedAt: now,
        }, "newitemStatus");

        const allItemsInKotCancelled = (targetKot.kotItems || []).every((i) => i.itemStatus === "Cancelled");
        if (allItemsInKotCancelled && targetKot.kotStatus !== "Cancelled") {
            targetKot.kotStatus = "Cancelled";
            targetKot.cancelreason = trimmedReason;
            targetKot.cancelledby = actor;
            targetKot.cancelledat = now;
            if (!Array.isArray(targetKot.kotstatusLogs)) {
                targetKot.kotstatusLogs = [];
            }
            pushStatusLogIfNotDuplicate(targetKot.kotstatusLogs, {
                newkotStatus: "Cancelled",
                updatedAt: now,
            }, "newkotStatus");
        }

        const allKotsCancelled = (order.kotDetails || []).every((k) => k.kotStatus === "Cancelled");
        let kotRefundDelta = 0;

        if (allKotsCancelled) {
            kotRefundDelta = await applyFullOrderCancellationFromKotOrItem({
                ownerDbConnection,
                OrderModel,
                order,
                actorId,
                actor,
                trimmedReason,
                now,
                tableLogContext: "item cancellation",
            });
        } else if (isPaidOrder) {
            const orderDecimals = order.decimal ?? 2;
            if (!Array.isArray(order.refundDetails)) {
                order.refundDetails = [];
            }
            const alreadyRefunded = order.refundDetails.some((r) => r.itemId === String(targetItem._id || targetItem.itemid));
            if (!alreadyRefunded) {
                const maxNetCollected = computeOrderNetCollectedTotal(order);
                const prevRefunded = Number(order.refundAmount) || 0;
                const remainingCap = Math.max(0, Number((maxNetCollected - prevRefunded).toFixed(orderDecimals)));
                const proportionalRefundAmt = Math.min(
                    computePartialItemRefundAmount({ order, item: targetItem, decimalPlaces: orderDecimals }),
                    remainingCap
                );
                kotRefundDelta = Number((kotRefundDelta + proportionalRefundAmt).toFixed(orderDecimals));
                order.refundAmount = Number((prevRefunded + proportionalRefundAmt).toFixed(orderDecimals));
                order.refundDetails.push({
                    refundType: "item",
                    itemId: String(targetItem._id || targetItem.itemid || ""),
                    itemname: targetItem.itemname || "",
                    kotNo: Number(targetKot.kotNo),
                    qty: itemQty,
                    amount: proportionalRefundAmt,
                    reason: trimmedReason,
                    refundedBy: actor,
                    refundedByEmployeeId: actorId,
                    refundedAt: now,
                });
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            }
        } else {
            await recalculateUnpaidOrderAfterPartialCancel(ownerDbConnection, order, "item cancellation");
        }

        order.updatedAt = now;

        try {
            if (!targetItem.inventoryRestored) {
                await restoreInventoryForKotItems(ownerDbConnection, owner.ownerid, order.branchid, [targetItem], order.orderno, targetKot.kotNo, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
                targetItem.inventoryRestored = true;
                targetItem.inventoryDeducted = false;
            }
        } catch (invErr) {
            console.error("Error restoring inventory on KOT item cancellation:", invErr);
        }

        await order.save();

        if (allKotsCancelled) {
            await releaseOrderPromosOnFullCancel({
                ownerDbConnection,
                owner,
                order,
                trimmedReason,
                actorId,
                actor,
                loyaltyFallbackReason: "All KOT items cancelled",
                logScope: "KOT item cancellation",
            });
        }

        const baseTotalItem = Math.max(0.01, Number(order.totalprice || order.subtotalprice || 1));
        const itemCancelRatio = allKotsCancelled ? 1 : Math.min(1, kotRefundDelta / baseTotalItem);
        const { gatewayRefund } = await executeOrderCancellationRefunds({
            ownerDbConnection,
            order,
            refundDelta: kotRefundDelta,
            reason: trimmedReason || "KOT item cancelled",
            isPartialRefund: !allKotsCancelled,
            cancelRatio: itemCancelRatio,
            actorId,
            actor,
            refundViaGateway: req.body?.refundViaGateway !== false,
        });

        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            cancelledItemId: targetItem._id,
            cancelledItem: targetItem,
            cancelledKot: targetKot,
            trimmedReason,
            actor,
            now,
            allKotsCancelled,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "item",
            cancelledKot: targetKot,
            cancelledItem: targetItem,
            allKotsCancelled,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on item cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "item",
            cancelledKot: targetKot,
            cancelledItem: targetItem,
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on item cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Item cancelled successfully",
            gatewayRefund,
            order: order.toObject(),
        });
    } catch (error) {
        console.log("Error cancelling item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    cancel_order,
    cancel_kot,
    cancel_kot_item,
};
