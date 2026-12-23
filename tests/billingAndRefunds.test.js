"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    calculateOrderBilling,
    computeSplitTenderBalanceSummary,
} = require("../utils/orderBillingRecalculator");
const {
    computePartialItemRefundAmount,
    computeItemGrossAmount,
} = require("../utils/orderRefundCalculator");

test("calculateOrderBilling computes exclusive taxes and net subtotal", () => {
    const res = calculateOrderBilling({
        items: [
            { itemid: 1, itemname: "Burger", price: 10, qty: 2, addons: [] },
        ],
        ordertype: "Dine-in",
        branchSetting: {
            taxApplicationMode: "branch_level",
            taxes: [
                { taxid: 1, taxname: "VAT", taxtype: "percentage", taxcomputation: "exclusive", price: 10 },
            ],
        },
        decimalPlaces: 2,
    });

    assert.equal(res.subtotalprice, 20);
    assert.equal(res.totaltax, 2);
    assert.equal(res.totalprice, 22);
});

test("calculateOrderBilling extracts embedded inclusive tax correctly without double charging", () => {
    // Price is $110 inclusive of 10% tax => embedded tax = 110 * 10 / 110 = 10, payable total stays 110
    const res = calculateOrderBilling({
        items: [
            { itemid: 2, itemname: "Steak", price: 110, qty: 1, addons: [] },
        ],
        ordertype: "Dine-in",
        branchSetting: {
            taxApplicationMode: "branch_level",
            inclusiveTaxIncreasesPrice: false,
            taxes: [
                { taxid: 2, taxname: "GST", taxtype: "percentage", taxcomputation: "inclusive", price: 10 },
            ],
        },
        decimalPlaces: 2,
    });

    assert.equal(res.subtotalprice, 110);
    assert.equal(res.taxes[0].calculatedAmount, 10);
    assert.equal(res.totaltax, 0);
    assert.equal(res.totalprice, 110);
});

test("calculateOrderBilling handles nearest_05 roundoff and 3-decimal currencies (BHD/KWD)", () => {
    const nearest05 = calculateOrderBilling({
        items: [{ itemid: 3, itemname: "Tea", price: 10.03, qty: 1, addons: [] }],
        branchSetting: {
            roundoff: { status: true, roundoffType: "nearest_05" },
        },
        decimalPlaces: 2,
    });
    assert.equal(nearest05.totalprice, 10.05);
    assert.equal(nearest05.roundoffAmount, 0.02);

    const bhd = calculateOrderBilling({
        items: [{ itemid: 4, itemname: "Coffee", price: 1.255, qty: 1, addons: [] }],
        branchSetting: {
            taxApplicationMode: "branch_level",
            taxes: [{ taxid: 3, taxname: "VAT", taxtype: "percentage", taxcomputation: "exclusive", price: 10 }],
        },
        decimalPlaces: 3,
    });
    assert.equal(bhd.subtotalprice, 1.255);
    assert.equal(bhd.totaltax, 0.126);
    assert.equal(bhd.totalprice, 1.381);
});

test("computeSplitTenderBalanceSummary deducts reservation deposit, gift card, and wallet sequentially", () => {
    const summary = computeSplitTenderBalanceSummary({
        totalprice: 100,
        reservationDepositApplied: 25,
        giftCardPaidAmount: 40,
        walletPaidAmount: 15,
        decimalPlaces: 2,
    });

    assert.equal(summary.reservationDepositApplied, 25);
    assert.equal(summary.giftCardPaidAmount, 40);
    assert.equal(summary.walletPaidAmount, 15);
    assert.equal(summary.remainingPaidAmount, 20);
    assert.equal(summary.balanceDue, 20);
});

test("computePartialItemRefundAmount factors discounts, taxes, percentage charges, and roundoff", () => {
    const item = {
        itemid: 10,
        price: 50,
        qty: 1,
        addons: [{ addonprice: 0, selected: true }],
        appliedTaxes: [{ taxname: "VAT", taxcomputation: "exclusive", calculatedAmount: 4.5 }],
    };

    assert.equal(computeItemGrossAmount(item, 2), 50);

    const order = {
        subtotalprice: 100,
        discountAmount: 10,
        membershipDiscountAmount: 0,
        loyaltyPointsDiscount: 0,
        totaltax: 9,
        additionalCharges: [{ chargetype: "percentage", amount: 5 }],
        specialDayCharges: [],
        roundoffAmount: 0.4,
    };

    // 50% of subtotal => net item = 50 * 0.9 = 45, tax = 4.5, charge = 2.5, roundoff = 0.2 => 52.2
    const refund = computePartialItemRefundAmount({ order, item, decimalPlaces: 2 });
    assert.equal(refund, 52.2);
});
