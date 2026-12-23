const round2 = (val) => Number((Number(val) || 0).toFixed(2));

/**
 * Resolves membership subtotal discount without double-counting allowanceSavings.
 * Newer orders store (discountamount + allowanceSavings) in membershipDiscountAmount;
 * legacy documents may only store nested fields on membership.
 */
const resolveOrderMembershipBreakdown = (order = {}) => {
    const mem = order?.membership || null;
    const planDiscount = Number(mem?.discountamount ?? 0) || 0;
    const allowanceSavings = Number(mem?.allowanceSavings ?? 0) || 0;
    const explicitSubtotalDisc = Number(order?.membershipDiscountAmount || 0) || 0;
    const membershipDiscount = explicitSubtotalDisc > 0 ? explicitSubtotalDisc : planDiscount + allowanceSavings;

    return {
        planDiscount: round2(planDiscount),
        allowanceSavings: round2(allowanceSavings),
        membershipDiscount: round2(membershipDiscount),
        totalMemberBenefit: round2(membershipDiscount),
    };
};

const resolveOrderCouponDiscount = (order = {}) => {
    return round2(Number(order?.discountAmount ?? order?.coupon?.discountamount ?? 0) || 0);
};

const resolveOrderLoyaltyDiscount = (order = {}) => {
    return round2(Number(order?.loyaltyPointsDiscount ?? order?.loyalty?.discountAmount ?? 0) || 0);
};

const resolveOrderChargesTotal = (order = {}) => {
    let sum = 0;
    (order?.additionalCharges || []).forEach((c) => {
        sum += Number(c?.amount) || 0;
    });
    (order?.specialDayCharges || []).forEach((c) => {
        sum += Number(c?.amount) || 0;
    });
    return round2(sum);
};

const resolveOrderFinancialSummary = (order = {}) => {
    const subtotal = Number(order?.subtotalprice ?? order?.subtotalPrice ?? 0) || 0;
    const mem = resolveOrderMembershipBreakdown(order);
    const couponDiscount = resolveOrderCouponDiscount(order);
    const loyaltyDiscount = resolveOrderLoyaltyDiscount(order);
    const totalDiscount = round2(mem.membershipDiscount + couponDiscount + loyaltyDiscount);
    const afterMembershipSubtotal = round2(Math.max(0, subtotal - mem.membershipDiscount));
    const netSubtotal = round2(Math.max(0, subtotal - totalDiscount));
    const chargesTotal = resolveOrderChargesTotal(order);
    const roundoffAmount = round2(Number(order?.roundoff?.roundedAmount ?? order?.roundoffAmount ?? 0) || 0);

    return {
        subtotal: round2(subtotal),
        membershipDiscount: mem.membershipDiscount,
        membershipPlanDiscount: mem.planDiscount,
        membershipAllowanceSavings: mem.allowanceSavings,
        totalMemberBenefit: mem.totalMemberBenefit,
        couponDiscount,
        loyaltyDiscount,
        totalDiscount,
        afterMembershipSubtotal,
        netSubtotal,
        chargesTotal,
        roundoffAmount,
    };
};

module.exports = {
    round2,
    resolveOrderFinancialSummary,
};