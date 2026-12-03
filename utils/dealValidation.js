function hasUnlimitedDeal(items) {
    if (!Array.isArray(items)) return false;
    return items.some((item) => {
        if (!item) return false;
        const isDeal = Boolean(
            item.isDeal ||
            item.isdeal ||
            item.dealsbundlesid ||
            item.dealId ||
            (Array.isArray(item.bundleItems) && item.bundleItems.length > 0) ||
            (Array.isArray(item.bundleitems) && item.bundleitems.length > 0)
        );
        const bType = String(item.bundletype || item.bundleType || "").trim().toLowerCase();
        return isDeal && bType === "unlimited";
    });
}

function isAllowedUnlimitedOrderType({ ordertype, isQuickOrder = false, hasTable = false }) {
    if (isQuickOrder || hasTable) return true;
    const clean = String(ordertype || "").toLowerCase().replace(/[\s_-]+/g, "");
    return clean === "quickorder" || clean === "quick" || clean === "dinein" || clean === "dine";
}

function validateUnlimitedDealOrder({ items, ordertype, isQuickOrder = false, hasTable = false }) {
    if (hasUnlimitedDeal(items) && !isAllowedUnlimitedOrderType({ ordertype, isQuickOrder, hasTable })) {
        return {
            isValid: false,
            message: "Unlimited deals are only available for Quick Order and Dine-in.",
        };
    }
    return { isValid: true };
}

function isComboOrUnlimitedItem(item) {
    if (!item) return false;
    return Boolean(
        item.isDeal ||
        item.isdeal ||
        (item.dealsbundlesid != null && !isNaN(Number(item.dealsbundlesid))) ||
        (item.dealsBundlesId != null && !isNaN(Number(item.dealsBundlesId))) ||
        (item.dealId != null && !isNaN(Number(item.dealId))) ||
        item.bundletype ||
        item.bundleType ||
        item.dealGroupId ||
        item.parentDealItemId ||
        (Array.isArray(item.bundleItems) && item.bundleItems.length > 0) ||
        (Array.isArray(item.bundleitems) && item.bundleitems.length > 0)
    );
}

module.exports = {
    validateUnlimitedDealOrder,
    isComboOrUnlimitedItem,
};