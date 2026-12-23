const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const CustomerOrderSchema = require("../models/Customer/Order/order-model");
const OwnerPaymentGatewaySchema = require("../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../models/Owner/Finance/payment-transaction-model");
const { issueGatewayRefund } = require("./paymentGatewayService");
const { createLogger } = require("./logger");

const logger = createLogger("ownerOrderServiceHelper");

/**
 * Appends a status log entry only if the previous log does not already share
 * the same normalized status value.
 */
const pushStatusLogIfNotDuplicate = (logsArray, newLogEntry, statusKey) => {
    if (!Array.isArray(logsArray)) return [newLogEntry];
    const lastEntry = logsArray[logsArray.length - 1];
    if (
        lastEntry &&
        String(lastEntry[statusKey] || "").toLowerCase() ===
            String(newLogEntry?.[statusKey] || "").toLowerCase()
    ) {
        return logsArray;
    }
    logsArray.push(newLogEntry);
    return logsArray;
};

/**
 * Collapses consecutive duplicate status transitions based on `key`.
 */
const deduplicateConsecutiveStatusLogs = (logs, key) => {
    if (!Array.isArray(logs)) return [];
    return logs.filter((log, idx, arr) => {
        if (idx === 0) return true;
        const prev = String(arr[idx - 1]?.[key] || "").toLowerCase();
        const curr = String(log?.[key] || "").toLowerCase();
        return prev !== curr;
    });
};

/**
 * Processes an automatic online refund via the Business's payment gateway when an
 * online-paid order or KOT item is cancelled. Fails safely so order cancellation
 * always completes even if the gateway returns an error.
 */
const processGatewayRefundForOrder = async ({
    ownerDbConnection,
    order,
    amount,
    reason = "",
    actor = "Owner",
}) => {
    if (
        !order?.paymentTransactionRef ||
        !order?.providerPaymentId ||
        !["Online", "Split"].includes(order.paymentmethod)
    ) {
        return { attempted: false };
    }

    try {
        const PaymentTransactionModel =
            ownerDbConnection.models.PaymentTransaction ||
            ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const GatewayModel =
            ownerDbConnection.models.OwnerPaymentGateway ||
            ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

        const txn = await PaymentTransactionModel.findOne({ transactionRef: order.paymentTransactionRef });
        if (!txn || !txn.providerPaymentId) {
            return { attempted: false };
        }

        const remainingRefundable = Math.max(0, Number((txn.amount - (txn.refundedTotal || 0)).toFixed(2)));
        const effectiveRefund = Math.min(remainingRefundable, Math.max(0, Number(amount || 0)));
        if (effectiveRefund <= 0) {
            return { attempted: false };
        }

        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(order.ownerid),
            businessid: Number(order.businessid),
        }).lean();

        if (!gatewayDoc) {
            return { attempted: true, ok: false, message: "Business payment gateway configuration not found." };
        }

        const refundRes = await issueGatewayRefund({
            gatewayDoc,
            provider: txn.provider,
            providerPaymentId: txn.providerPaymentId,
            amount: effectiveRefund,
            currency: txn.currency,
            reason: reason || `Order #${order.orderno} cancellation refund`,
        });

        const nowIso = new Date().toISOString();
        txn.refundedTotal = Number(((txn.refundedTotal || 0) + effectiveRefund).toFixed(2));
        txn.status = txn.refundedTotal >= txn.amount ? "refunded" : "partially_refunded";
        txn.refunds.push({
            refundId: `RFD-${Date.now().toString(36).toUpperCase()}`,
            providerRefundId: refundRes.providerRefundId || "",
            amount: effectiveRefund,
            reason: reason || "Order cancellation",
            status: refundRes.status || "succeeded",
            refundedBy: actor,
            refundedAt: nowIso,
        });
        txn.updatedAt = nowIso;
        await txn.save();

        return {
            attempted: true,
            ok: true,
            provider: txn.provider,
            providerRefundId: refundRes.providerRefundId || "",
            amount: effectiveRefund,
            currency: txn.currency,
            status: refundRes.status || "succeeded",
        };
    } catch (gwRefundErr) {
        logger.error(`[GatewayRefund] Failed for order #${order.orderno}`, gwRefundErr.message);
        return {
            attempted: true,
            ok: false,
            message: gwRefundErr.message || "Gateway refund failed.",
        };
    }
};

/**
 * Mirrors Owner-side full/partial KOT/item cancellations back onto the matching CustomerDB order.
 */
const syncCustomerOrderCancellation = async ({
    order,
    cancelledItemId = null,
    cancelledItem = null,
    trimmedReason = "",
    actor = "Owner",
    now = new Date().toISOString(),
    allKotsCancelled = false,
}) => {
    try {
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            logger.warn("Customer DB connection unavailable for order cancellation sync.");
            return null;
        }

        const CustomerOrder =
            customerDbConnection.models.CustomerOrder ||
            customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const query = {
            orderno: Number(order.orderno),
            branchid: Number(order.branchid),
            fiscalyearid: Number(order.fiscalyearid),
        };
        if (order.customerid) {
            query.customerid = Number(order.customerid);
        }

        let customerOrder = await CustomerOrder.findOne(query);
        if (!customerOrder && order.customerid) {
            customerOrder = await CustomerOrder.findOne({
                orderno: Number(order.orderno),
                branchid: Number(order.branchid),
                fiscalyearid: Number(order.fiscalyearid),
            });
        }

        if (!customerOrder) {
            logger.info(`CustomerOrder not found for order #${order.orderno} in CustomerDB.`);
            return null;
        }

        const cancelledItemsMap = new Map();
        const activeKotItemsMap = new Map();
        (order.kotDetails || []).forEach((k) => {
            const isKotCancelled = k.kotStatus === "Cancelled";
            (k.kotItems || []).forEach((ki) => {
                if (isKotCancelled || ki.itemStatus === "Cancelled") {
                    cancelledItemsMap.set(String(ki._id), {
                        itemname: ki.itemname,
                        price: ki.price,
                        reason: ki.cancelreason || k.cancelreason || trimmedReason,
                        by: ki.cancelledby || k.cancelledby || actor,
                        at: ki.cancelledat || k.cancelledat || now,
                    });
                } else {
                    activeKotItemsMap.set(String(ki._id), ki);
                }
            });
        });

        if (cancelledItemId || cancelledItem) {
            const idStr = cancelledItemId
                ? String(cancelledItemId)
                : cancelledItem?._id
                    ? String(cancelledItem._id)
                    : null;
            if (idStr) {
                cancelledItemsMap.set(idStr, {
                    itemname: cancelledItem?.itemname || "",
                    price: cancelledItem?.price,
                    reason: trimmedReason,
                    by: actor,
                    at: now,
                });
                activeKotItemsMap.delete(idStr);
            }
        }

        if (Array.isArray(customerOrder.items)) {
            customerOrder.items.forEach((ci) => {
                const idStr = String(ci._id);
                const match = cancelledItemsMap.get(idStr);
                if (match) {
                    ci.itemStatus = "Cancelled";
                    ci.cancelreason = match.reason;
                    ci.cancelledby = match.by;
                    ci.cancelledat = match.at;
                    if (!allKotsCancelled) {
                        ci.amount = 0;
                        ci.appliedTaxes = [];
                    }
                } else if (activeKotItemsMap.has(idStr)) {
                    const activeKi = activeKotItemsMap.get(idStr);
                    if (Array.isArray(activeKi.appliedTaxes)) {
                        ci.appliedTaxes = activeKi.appliedTaxes;
                    }
                }
            });

            cancelledItemsMap.forEach((info, ownerItemId) => {
                const alreadyMatched = customerOrder.items.some(
                    (ci) => String(ci._id) === ownerItemId && ci.itemStatus === "Cancelled"
                );
                if (!alreadyMatched && info.itemname) {
                    const fallbackMatch = customerOrder.items.find(
                        (ci) => ci.itemname === info.itemname && ci.itemStatus !== "Cancelled"
                    );
                    if (fallbackMatch) {
                        fallbackMatch.itemStatus = "Cancelled";
                        fallbackMatch.cancelreason = info.reason;
                        fallbackMatch.cancelledby = info.by;
                        fallbackMatch.cancelledat = info.at;
                        if (!allKotsCancelled) {
                            fallbackMatch.amount = 0;
                            fallbackMatch.appliedTaxes = [];
                        }
                    }
                }
            });
        }

        const allCustomerItemsCancelled = (customerOrder.items || []).every(
            (i) => i.itemStatus === "Cancelled"
        );

        if (allKotsCancelled || allCustomerItemsCancelled) {
            customerOrder.orderstatus = "Cancelled";
            customerOrder.cancelreason = trimmedReason;
            customerOrder.cancelledby = actor;
            customerOrder.cancelledat = now;
            customerOrder.paymentstatus =
                customerOrder.paymentstatus === "Paid" || order.paymentstatus === "Refunded"
                    ? "Refunded"
                    : "Void";
            if (!Array.isArray(customerOrder.statusLogs)) {
                customerOrder.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(
                customerOrder.statusLogs,
                {
                    newStatus: "Cancelled",
                    updatedByEmployeeName: actor,
                    updatedAt: now,
                },
                "newStatus"
            );
        }

        customerOrder.subtotalprice = parseFloat(order.subtotalprice) || 0;
        customerOrder.discountAmount = parseFloat(order.discountAmount) || 0;
        customerOrder.coupon = order.coupon
            ? typeof order.coupon.toObject === "function"
                ? order.coupon.toObject()
                : { ...order.coupon }
            : null;
        customerOrder.totaltax = parseFloat(order.totaltax) || 0;
        customerOrder.totalprice = parseFloat(order.totalprice) || 0;
        customerOrder.taxes = order.taxes || [];
        customerOrder.branchTaxes = order.branchTaxes || [];
        customerOrder.orderTypeTaxes = order.orderTypeTaxes || [];
        customerOrder.itemTaxes = order.itemTaxes || [];
        customerOrder.additionalCharges = order.additionalCharges || [];
        customerOrder.specialDayCharges = order.specialDayCharges || [];
        customerOrder.roundoff = order.roundoff || { status: false, roundtype: null, roundedAmount: 0 };
        customerOrder.roundoffAmount = parseFloat(order.roundoffAmount) || 0;
        customerOrder.linkedReservationId = order.linkedReservationId ?? null;
        customerOrder.reservationDepositApplied = parseFloat(order.reservationDepositApplied) || 0;
        customerOrder.balanceDue = order.balanceDue != null ? parseFloat(order.balanceDue) : null;
        customerOrder.giftCardPaidAmount = parseFloat(order.giftCardPaidAmount) || 0;
        customerOrder.giftCardPayments = Array.isArray(order.giftCardPayments) ? order.giftCardPayments : [];
        customerOrder.walletPaidAmount = parseFloat(order.walletPaidAmount) || 0;
        customerOrder.remainingPaidAmount = parseFloat(order.remainingPaidAmount) || 0;
        if (order.remainingPaymentMethod !== undefined) {
            customerOrder.remainingPaymentMethod = order.remainingPaymentMethod || "";
        }
        if (order.cashback) {
            customerOrder.cashback = order.cashback;
        }
        customerOrder.refundAmount = parseFloat(order.refundAmount) || 0;
        customerOrder.refundedCashOrGatewayToWallet = parseFloat(order.refundedCashOrGatewayToWallet) || 0;
        customerOrder.refundDetails = Array.isArray(order.refundDetails) ? order.refundDetails : [];
        customerOrder.markModified("refundAmount");
        customerOrder.markModified("refundDetails");
        customerOrder.inclusiveTaxIncreasesPrice = order.inclusiveTaxIncreasesPrice;
        customerOrder.taxApplicationMode = order.taxApplicationMode;
        customerOrder.itemTaxOverridesBranch = order.itemTaxOverridesBranch;
        customerOrder.itemTaxOverridesOrderType = order.itemTaxOverridesOrderType;
        customerOrder.orderTypeTaxOverridesBranch = order.orderTypeTaxOverridesBranch;
        customerOrder.updatedAt = now;

        customerOrder.markModified("items");
        customerOrder.markModified("statusLogs");
        customerOrder.markModified("taxes");
        customerOrder.markModified("branchTaxes");
        customerOrder.markModified("orderTypeTaxes");
        customerOrder.markModified("itemTaxes");
        customerOrder.markModified("additionalCharges");
        customerOrder.markModified("specialDayCharges");
        customerOrder.markModified("roundoff");
        customerOrder.markModified("subtotalprice");
        customerOrder.markModified("totaltax");
        customerOrder.markModified("totalprice");
        customerOrder.markModified("roundoffAmount");

        await customerOrder.save();
        return customerOrder;
    } catch (error) {
        logger.error("Error syncing customer order cancellation to CustomerDB", error);
        return null;
    }
};

module.exports = {
    pushStatusLogIfNotDuplicate,
    deduplicateConsecutiveStatusLogs,
    processGatewayRefundForOrder,
    syncCustomerOrderCancellation,
};
