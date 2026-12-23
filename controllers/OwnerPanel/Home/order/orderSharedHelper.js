const jwt = require("jsonwebtoken");
const Owner = require("../../../../models/UserType/owner-model");
const Order = require("../../../../models/Owner/Home/Order-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const { pushStatusLogIfNotDuplicate } = require("../../../../utils/ownerOrderServiceHelper");
const { applyOrderCancellationAttribution } = require("../../../../utils/orderAttributionHelper");

/**
 * Decode bearer JWT safely (if present) and evaluate Owner / Manager flags.
 */
const resolveOwnerAndManagerContext = (req) => {
    let decodedToken = null;
    if (req.token) {
        try {
            decodedToken = jwt.decode(req.token);
        } catch {
            /* ignore malformed token */
        }
    }

    const isManager =
        req.userType === "Manager" ||
        decodedToken?.userType === "Manager" ||
        decodedToken?.role === "Manager" ||
        Boolean(decodedToken?.employeeId && decodedToken?.ownerId) ||
        Boolean(
            req.user && (
                String(req.user.role).toLowerCase() === "manager" ||
                (req.user.employeeid != null && req.userType !== "Owner" && !req.user.ownerfirstname)
            )
        );

    const isOwner =
        !isManager &&
        (
            req.userType === "Owner" ||
            req.userType === "Admin" ||
            Boolean(req.user && req.user.ownerfirstname != null)
        );

    return { decodedToken, isManager, isOwner };
};

/**
 * Resolve actor display name using Manager / Owner / Employee precedence.
 */
const resolveDeliveryActorName = (req, owner, decodedToken, { isManager, isOwner }) => {
    let actor = "Owner";
    if (isManager) {
        const mgrFirst = req.user?.employeefirstname || "";
        const mgrLast = req.user?.employeelastname || "";
        actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
    } else if (isOwner) {
        const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
        const last = req.user?.ownerlastname || owner?.ownerlastname || "";
        actor = `${first} ${last}`.trim() || "Owner";
    } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
        const empFirst = req.user?.employeefirstname || "";
        const empLast = req.user?.employeelastname || "";
        actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
    }
    return actor;
};

/**
 * Load owner document from admin DB, connect tenant DB, and fetch Order document.
 */
const loadOwnerAndOrderContext = async (req, ownerId, orderId) => {
    const owner = await Owner(req.db).findOne({ _id: ownerId });
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const OrderModel = ownerDbConnection.model("Order", Order);
    const order = await OrderModel.findOne({ _id: orderId });
    if (!order) return { errorStatus: 404, errorMessage: "Order not found" };

    return { owner, ownerDbConnection, OrderModel, order };
};

/**
 * Compute regular line total (unit price + selected addons) * qty.
 */
const computeItemRegularAmount = (item, decimalPlaces = 2) => {
    const itemQty = Number(item.qty ?? item.quantity) || 1;
    const itemPrice = parseFloat(item.price || 0);
    const selectedAddons = (item.addons || []).filter((a) => a.selected === true || a.selected === undefined);
    const addonsTotal = selectedAddons.reduce(
        (sum, a) => sum + parseFloat(a.addonprice ?? a.price ?? 0) * itemQty,
        0
    );
    return parseFloat((itemPrice * itemQty + addonsTotal).toFixed(decimalPlaces));
};

/**
 * Release dine-in tables linked to an order (optionally checking other active orders).
 */
const releaseOrderTables = async (
    ownerDbConnection,
    OrderModel,
    order,
    { checkOtherActive = false, logContext = "order update" } = {}
) => {
    try {
        const TableModel = ownerDbConnection.model("Table", Table);
        const tableIds = (order.areatabledetails || []).flatMap((area) =>
            (area.tables || []).map((t) => t.tableid)
        );
        if (tableIds.length === 0) return;

        if (!checkOtherActive) {
            await TableModel.updateMany(
                { branchid: order.branchid, tableid: { $in: tableIds } },
                { availiblity: "Available" }
            );
            return;
        }

        for (const tId of tableIds) {
            const otherActive = await OrderModel.findOne({
                _id: { $ne: order._id },
                branchid: order.branchid,
                orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] },
                "areatabledetails.tables.tableid": tId,
            });
            if (!otherActive) {
                await TableModel.updateOne(
                    { branchid: order.branchid, tableid: tId },
                    { availiblity: "Available" }
                );
            }
        }
    } catch (tableErr) {
        console.log(`Error releasing table upon ${logContext}:`, tableErr);
    }
};

/**
 * Mark all non-cancelled KOTs and items on an order as Completed.
 */
const markAllKotsAndItemsCompleted = (order, now, { deduplicateLogs = true } = {}) => {
    if (!Array.isArray(order.kotDetails)) return;
    order.kotDetails.forEach((kot) => {
        const isKotCancelled = String(kot.kotStatus || "").toLowerCase() === "cancelled";
        if (!isKotCancelled && kot.kotStatus !== "Completed") {
            kot.kotStatus = "Completed";
            if (!Array.isArray(kot.kotstatusLogs)) {
                kot.kotstatusLogs = [];
            }
            const kotLog = { newkotStatus: "Completed", updatedAt: now };
            if (deduplicateLogs) {
                pushStatusLogIfNotDuplicate(kot.kotstatusLogs, kotLog, "newkotStatus");
            } else {
                kot.kotstatusLogs.push(kotLog);
            }
        }
        if (!isKotCancelled && Array.isArray(kot.kotItems)) {
            kot.kotItems.forEach((item) => {
                const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled";
                if (!isItemCancelled && item.itemStatus !== "Completed") {
                    item.itemStatus = "Completed";
                    if (!Array.isArray(item.itemstatusLogs)) {
                        item.itemstatusLogs = [];
                    }
                    const itemLog = { newitemStatus: "Completed", updatedAt: now };
                    if (deduplicateLogs) {
                        pushStatusLogIfNotDuplicate(item.itemstatusLogs, itemLog, "newitemStatus");
                    } else {
                        item.itemstatusLogs.push(itemLog);
                    }
                }
            });
        }
    });
};

/**
 * Release coupon, membership, loyalty points, and reservation deposit when all KOTs / entire order are cancelled.
 */
const releaseOrderPromosOnFullCancel = async ({
    ownerDbConnection,
    owner,
    order,
    trimmedReason,
    actorId,
    actor,
    loyaltyFallbackReason = "Order cancelled",
    logScope = "order cancellation",
}) => {
    if (order.coupon?.couponcode || order.coupon?.couponid) {
        try {
            const { releaseCouponAtomic } = require("../../../../utils/couponValidator");
            await releaseCouponAtomic(ownerDbConnection, order.coupon, {
                orderId: String(order._id),
                orderno: order.orderno,
                branchid: order.branchid,
            });
        } catch (couponErr) {
            console.error(`Error releasing coupon on ${logScope}:`, couponErr);
        }
    }

    if (order.membership?.membershipid || order.membership?.memberCode) {
        try {
            const { releaseMembershipAtomic } = require("../../../../utils/membershipValidator");
            await releaseMembershipAtomic(ownerDbConnection, order.membership, {
                orderId: String(order._id),
                orderno: order.orderno,
                branchid: order.branchid,
            });
        } catch (memberErr) {
            console.error(`Error releasing membership on ${logScope}:`, memberErr);
        }
    }

    if (Number(order.loyalty?.pointsRedeemed || 0) > 0) {
        try {
            const { releasePointsAtomic } = require("../../../../utils/rewardValidator");
            await releasePointsAtomic({
                ownerDbConnection,
                ownerId: owner.ownerid,
                businessId: order.businessid,
                branchId: order.branchid,
                customerid: order.customerid ?? null,
                customerphone: order.customerphone || order.phone || "",
                orderId: String(order._id),
                orderno: order.orderno,
                pointsToRelease: order.loyalty.pointsRedeemed,
                channel: order.createdBy || "",
                reason: trimmedReason || loyaltyFallbackReason,
                employeeId: actorId ?? null,
                employeeName: actor || "",
            });
        } catch (loyaltyErr) {
            console.error(`Error reversing loyalty points on ${logScope}:`, loyaltyErr);
        }
    }

    try {
        const { revertAppliedReservationDepositOnOrderVoid } = require("../../../../utils/reservationDepositHelper");
        await revertAppliedReservationDepositOnOrderVoid({
            ownerDbConnection,
            orderDoc: order,
            revertedByName: actor,
            reason: trimmedReason,
        });
    } catch (depRevertErr) {
        console.error(`Error reverting reservation deposit on ${logScope}:`, depRevertErr);
    }
};

/**
 * Mark an order fully cancelled when its last remaining KOT or KOT item is cancelled.
 */
const applyFullOrderCancellationFromKotOrItem = async ({
    ownerDbConnection,
    OrderModel,
    order,
    actorId,
    actor,
    trimmedReason,
    now,
    tableLogContext = "KOT cancellation",
}) => {
    const previousPaymentStatus = order.paymentstatus;
    const newPaymentStatus = previousPaymentStatus === "Paid" ? "Refunded" : "Void";
    let refundDelta = 0;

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

    if (previousPaymentStatus === "Paid") {
        const netCollectedTotal = order.balanceDue != null
            ? Math.max(
                0,
                (Number(order.balanceDue) || 0) +
                (Number(order.giftCardPaidAmount) || 0) +
                (Number(order.walletPaidAmount) || 0)
            )
            : Math.max(0, (Number(order.totalprice) || 0) - (Number(order.reservationDepositApplied) || 0));
        refundDelta = Math.max(0, Number((netCollectedTotal - (Number(order.refundAmount) || 0)).toFixed(order.decimal || 2)));
        order.refundAmount = netCollectedTotal;
        order.refundDetails = netCollectedTotal > 0 ? [{
            refundType: "order",
            amount: netCollectedTotal,
            reason: trimmedReason,
            refundedBy: actor,
            refundedByEmployeeId: actorId,
            refundedAt: now,
        }] : [];
    } else {
        order.refundAmount = 0;
        order.refundDetails = [];
    }
    order.markModified("refundAmount");
    order.markModified("refundDetails");

    if (!Array.isArray(order.statusLogs)) {
        order.statusLogs = [];
    }
    pushStatusLogIfNotDuplicate(order.statusLogs, {
        newStatus: "Cancelled",
        updatedByEmployeeName: actor,
        updatedAt: now,
    }, "newStatus");

    await releaseOrderTables(ownerDbConnection, OrderModel, order, {
        checkOtherActive: false,
        logContext: tableLogContext,
    });

    (order.kotDetails || []).forEach((k) => {
        (k.kotItems || []).forEach((item) => {
            item.amount = computeItemRegularAmount(item, order.decimal || 2);
        });
    });

    return refundDelta;
};

/**
 * Find and sync order status update to CustomerDB.
 */
const findCustomerOrderForSync = async (order) => {
    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    if (!customerDbConnection) return { customerDbConnection: null, customerOrder: null };

    const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
    const baseCustQuery = {
        orderno: Number(order.orderno),
        branchid: Number(order.branchid),
        fiscalyearid: Number(order.fiscalyearid),
    };
    const custQuery = order.customerid
        ? { ...baseCustQuery, customerid: Number(order.customerid) }
        : baseCustQuery;
    let customerOrder = await CustomerOrderModel.findOne(custQuery);
    if (!customerOrder && order.customerid) {
        customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
    }
    return { customerDbConnection, customerOrder };
};

module.exports = {
    resolveOwnerAndManagerContext,
    resolveDeliveryActorName,
    loadOwnerAndOrderContext,
    computeItemRegularAmount,
    releaseOrderTables,
    markAllKotsAndItemsCompleted,
    releaseOrderPromosOnFullCancel,
    applyFullOrderCancellationFromKotOrItem,
    findCustomerOrderForSync,
};
