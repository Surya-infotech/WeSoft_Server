"use strict";

/**
 * Computes proportional refundable amounts for partial KOT or single-item cancellation
 * on a Paid order, factoring in discounts, exclusive taxes, percentage charges, and roundoff.
 */
const computeOrderNetCollectedTotal = (order = {}) => {
    if (order?.balanceDue !== undefined && order?.balanceDue !== null) {
        return Math.max(
            0,
            (Number(order.balanceDue) || 0) +
                (Number(order.giftCardPaidAmount) || 0) +
                (Number(order.walletPaidAmount) || 0)
        );
    }
    return Math.max(0, (Number(order.totalprice) || 0) - (Number(order.reservationDepositApplied) || 0));
};

const computeItemGrossAmount = (item = {}, decimalPlaces = 2) => {
    const qty = Number(item?.qty ?? item?.quantity);
    const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
    const price = parseFloat(item?.price || 0);
    const isWeight = item?.pricingMode === "weight";
    const addonMult = isWeight ? 1 : safeQty;
    const selectedAddons = (item?.addons || []).filter(
        (a) => a && (a.selected === true || a.selected === undefined)
    );
    const addonsTotal = selectedAddons.reduce(
        (sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * addonMult),
        0
    );
    const baseLine = isWeight && item?.scaleEmbeddedPrice != null && Number.isFinite(Number(item.scaleEmbeddedPrice))
        ? Number(item.scaleEmbeddedPrice)
        : (price * safeQty);
    return parseFloat((baseLine + addonsTotal).toFixed(decimalPlaces));
};

const computePartialItemRefundAmount = ({ order = {}, item = {}, decimalPlaces = 2 }) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Math.max(0, Number(decimalPlaces)) : 2;
    const itemGross = computeItemGrossAmount(item, dec);
    if (itemGross <= 0) return 0;

    const orderSubtotal = Number(order?.subtotalprice) || 0;
    const totalDiscounts =
        (Number(order?.discountAmount) || 0) +
        (Number(order?.membershipDiscountAmount) || 0) +
        (Number(order?.loyaltyPointsDiscount) || 0);
    const netOrderSubtotal = Math.max(0, orderSubtotal - totalDiscounts);
    const discountFactor = orderSubtotal > 0 ? netOrderSubtotal / orderSubtotal : 1;
    const lineRatio = orderSubtotal > 0 ? itemGross / orderSubtotal : 0;

    const itemNet = itemGross * discountFactor;

    let itemExclusiveTax;
    if (Array.isArray(item?.appliedTaxes) && item.appliedTaxes.length > 0) {
        itemExclusiveTax = item.appliedTaxes.reduce((sum, t) => {
            if (!t || String(t.taxcomputation || "exclusive").toLowerCase() === "inclusive") {
                return sum;
            }
            return sum + (Number(t.calculatedAmount) || 0);
        }, 0);
    } else {
        itemExclusiveTax = lineRatio * (Number(order?.totaltax) || 0);
    }

    const allOrderCharges = [
        ...(Array.isArray(order?.additionalCharges) ? order.additionalCharges : []),
        ...(Array.isArray(order?.specialDayCharges) ? order.specialDayCharges : []),
    ];
    const totalPctCharges = allOrderCharges.reduce((sum, c) => {
        if (!c || String(c.chargetype || "").toLowerCase() !== "percentage") return sum;
        return sum + (Number(c.amount) || 0);
    }, 0);
    const itemPctCharges = lineRatio * totalPctCharges;

    const orderRoundoff = Number(order?.roundoffAmount ?? order?.roundoff?.roundedAmount ?? 0) || 0;
    const itemRoundoff = lineRatio * orderRoundoff;

    const rawRefund = Math.max(0, itemNet + itemExclusiveTax + itemPctCharges + itemRoundoff);
    return parseFloat(rawRefund.toFixed(dec));
};

module.exports = {
    computeOrderNetCollectedTotal,
    computeItemGrossAmount,
    computePartialItemRefundAmount,
};
