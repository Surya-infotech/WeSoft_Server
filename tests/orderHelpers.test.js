const test = require("node:test");
const assert = require("node:assert/strict");

const {
    pushStatusLogIfNotDuplicate,
    deduplicateConsecutiveStatusLogs,
} = require("../utils/ownerOrderServiceHelper");
const { consolidateDealItems } = require("../utils/customerOrderServiceHelper");

test("pushStatusLogIfNotDuplicate ignores consecutive same-status logs (case-insensitive)", () => {
    const logs = [{ status: "Preparing", updatedAt: "2026-01-01T10:00:00Z" }];
    const unchanged = pushStatusLogIfNotDuplicate(
        logs,
        { status: "preparing", updatedAt: "2026-01-01T10:01:00Z" },
        "status"
    );
    assert.equal(unchanged.length, 1);

    const updated = pushStatusLogIfNotDuplicate(
        logs,
        { status: "Ready", updatedAt: "2026-01-01T10:05:00Z" },
        "status"
    );
    assert.equal(updated.length, 2);
    assert.equal(updated[1].status, "Ready");
});

test("deduplicateConsecutiveStatusLogs collapses adjacent matching entries only", () => {
    const input = [
        { newStatus: "Pending" },
        { newStatus: "pending" },
        { newStatus: "Preparing" },
        { newStatus: "Pending" },
        { newStatus: "Pending" },
    ];
    const deduped = deduplicateConsecutiveStatusLogs(input, "newStatus");
    assert.deepEqual(
        deduped.map((e) => e.newStatus),
        ["Pending", "Preparing", "Pending"]
    );
});

test("consolidateDealItems merges split deal lines and sums bundleItems/addons/amount", () => {
    const items = [
        {
            isDeal: true,
            dealsbundlesid: 77,
            itemname: "Family Combo",
            qty: 2,
            price: 0,
            bundleItems: [{ itemid: 1, itemname: "Burger" }],
            addons: [{ addonid: 5, addonname: "Cheese", addonprice: 1.5, selected: true }],
        },
        {
            isDeal: true,
            dealsbundlesid: 77,
            itemname: "Family Combo",
            qty: 2,
            price: 10,
            bundleItems: [
                { itemid: 1, itemname: "Burger" },
                { itemid: 2, itemname: "Fries" },
            ],
            addons: [{ addonid: 6, addonname: "Dip", addonprice: 0.5, selected: true }],
        },
        {
            isDeal: false,
            itemname: "Solo Soda",
            qty: 1,
            price: 2,
        },
    ];

    const result = consolidateDealItems(items, 2);
    assert.equal(result.length, 2);
    const deal = result[0];
    assert.equal(deal.price, 10);
    assert.equal(deal.bundleItems.length, 2);
    assert.equal(deal.addons.length, 2);
    // price(10)*qty(2) + (1.5+0.5)*qty(2) = 24
    assert.equal(deal.amount, 24);
    assert.equal(result[1].itemname, "Solo Soda");
});

test("consolidateDealItems preserves non-split lists unchanged", () => {
    const items = [
        { isDeal: true, dealsbundlesid: 1, itemname: "Combo A", qty: 1, price: 12 },
        { isDeal: false, itemname: "Coffee", qty: 1, price: 3 },
    ];
    const result = consolidateDealItems(items, 2);
    assert.equal(result.length, 2);
});
