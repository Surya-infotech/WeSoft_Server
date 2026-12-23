const jwt = require("jsonwebtoken");

/**
 * Safely parse an optional numeric employee ID from request input.
 */
const parseOptionalEmployeeId = (rawVal) => {
    if (rawVal === undefined || rawVal === null || rawVal === "") return null;
    const n = Number(rawVal);
    return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Compute combined discount total (coupon + manual/order discount + membership + allowance + loyalty points/reward).
 */
const computeOrderTotalDiscount = (source = {}, decimalPlaces = 2) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    const discountAmt = Number(source?.discountAmount) || 0;
    const membershipDiscountAmt = Number(source?.membershipDiscountAmount) || 0;
    const allowanceSavings = Number(source?.membership?.allowanceSavings) || 0;
    const loyaltyDiscountAmt = Number(source?.loyaltyPointsDiscount ?? source?.loyalty?.discountAmount) || 0;
    const total = Math.max(0, discountAmt + membershipDiscountAmt + allowanceSavings + loyaltyDiscountAmt);
    return Number(total.toFixed(dec));
};

/**
 * Decode request actor identity cleanly across Owner, Manager, and Employee sessions.
 */
const resolveOrderActorIdentity = (req, owner = null, preDecodedToken = null) => {
    let decodedToken = preDecodedToken;
    if (!decodedToken && req?.token) {
        try {
            decodedToken = jwt.decode(req.token);
        } catch {
            decodedToken = null;
        }
    }

    const isManager =
        req?.userType === "Manager" ||
        decodedToken?.userType === "Manager" ||
        decodedToken?.role === "Manager" ||
        Boolean(decodedToken?.employeeId && decodedToken?.ownerId) ||
        Boolean(
            req?.user && (
                String(req.user.role).toLowerCase() === "manager" ||
                (req.user.employeeid != null && req.userType !== "Owner" && !req.user.ownerfirstname)
            )
        );

    const isOwner =
        !isManager &&
        (
            req?.userType === "Owner" ||
            req?.userType === "Admin" ||
            Boolean(req?.user && req.user.ownerfirstname != null)
        );

    let actorId = null;
    let actorName = "Owner";

    if (isManager) {
        const numericId = Number(req?.user?.employeeid ?? decodedToken?.employeeNumericId);
        actorId = Number.isFinite(numericId) && numericId > 0 ? numericId : null;
        const mgrFirst = req?.user?.employeefirstname || "";
        const mgrLast = req?.user?.employeelastname || "";
        actorName =
            `${mgrFirst} ${mgrLast}`.trim() ||
            req?.user?.employeename ||
            decodedToken?.name ||
            decodedToken?.employeeName ||
            "Manager";
    } else if (isOwner) {
        actorId = 0;
        const first = req?.user?.ownerfirstname || owner?.ownerfirstname || "";
        const last = req?.user?.ownerlastname || owner?.ownerlastname || "";
        actorName = `${first} ${last}`.trim() || "Owner";
    } else if (req?.user?.employeeid != null || req?.user?.employeefirstname || req?.user?.employeelastname || req?.user?.employeename) {
        const numericId = Number(req?.user?.employeeid);
        actorId = Number.isFinite(numericId) && numericId > 0 ? numericId : null;
        const empFirst = req?.user?.employeefirstname || "";
        const empLast = req?.user?.employeelastname || "";
        actorName = `${empFirst} ${empLast}`.trim() || req?.user?.employeename || "Employee";
    }

    return { isManager, isOwner, actorId, actorName };
};

/**
 * Build standardized settlement fields when an order transitions to Paid.
 */
const buildSettlementAttributionFields = ({ employeeId = null, employeeName = "" }) => {
    const parsedId = Number(employeeId);
    const settledByEmployeeId = Number.isFinite(parsedId) && parsedId >= 0 ? parsedId : null;
    const settledByEmployeeName = String(employeeName || "").trim();
    return {
        paymentconfirmemployee: settledByEmployeeName,
        settledByEmployeeId,
        settledByEmployeeName,
    };
};

/**
 * Apply standardized void or refund attribution onto an Order document.
 */
const applyOrderCancellationAttribution = (orderDoc, { employeeId = null, employeeName = "", reason = "", isPaidOrder = false }) => {
    if (!orderDoc) return;
    const parsedId = Number(employeeId);
    const validId = Number.isFinite(parsedId) && parsedId >= 0 ? parsedId : null;
    const cleanName = String(employeeName || "").trim();
    const cleanReason = String(reason || "").trim();

    orderDoc.cancelledby = cleanName;
    orderDoc.cancelreason = cleanReason;
    orderDoc.voidOrRefundReason = cleanReason;
    if (isPaidOrder) {
        orderDoc.refundedByEmployeeId = validId;
    } else {
        orderDoc.voidedByEmployeeId = validId;
    }
};

module.exports = {
    parseOptionalEmployeeId,
    computeOrderTotalDiscount,
    resolveOrderActorIdentity,
    buildSettlementAttributionFields,
    applyOrderCancellationAttribution,
};
