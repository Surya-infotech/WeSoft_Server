const Item = require("../models/Owner/Menu/item-model");
const Addon = require("../models/Owner/Menu/addon-model");
const DealsBundles = require("../models/Owner/Menu/dealsbundles-model");
const { parseScaleBarcode, normalizeScalePluCode } = require("./scaleBarcodeParser");

const getModel = (conn, name, schema) =>
    conn?.models?.[name] || conn.model(name, schema);

const resolveBranchDocPrice = (doc, branchIdNum) => {
    const branches = Array.isArray(doc?.branches) ? doc.branches : [];
    if (branches.length > 0) {
        const matchedBranch = branches.find((b) => Number(b.branchid) === Number(branchIdNum));
        if (matchedBranch && Number.isFinite(Number(matchedBranch.price))) {
            return { foundInBranch: true, price: Number(matchedBranch.price) };
        }
        return { foundInBranch: false, price: null };
    }
    if (doc?.price != null && Number.isFinite(Number(doc.price))) {
        return { foundInBranch: true, price: Number(doc.price) };
    }
    return { foundInBranch: false, price: null };
};

const normalizeNameKey = (val) => String(val || "").trim().toLowerCase();

const computeInclusiveDisplayPrice = (rawPrice, branchSetting, itemTaxes = [], ordertype = "", decimalPlaces = 2) => {
    if (!branchSetting?.inclusiveTaxIncreasesPrice) return rawPrice;

    const branchTaxes = Array.isArray(branchSetting?.taxes) ? branchSetting.taxes : [];
    const orderTypesConfig = Array.isArray(branchSetting?.ordertypes) ? branchSetting.ordertypes : [];
    const normOt = String(ordertype || "").toLowerCase().replace(/[\s_-]+/g, "");
    let orderTypeTaxes = [];
    if (normOt && normOt !== "quickorder" && normOt !== "quick") {
        const matchedOt = orderTypesConfig.find((ot) =>
            String(ot?.ordertypename || "").toLowerCase().replace(/[\s_-]+/g, "") === normOt ||
            String(ot?.ordertypeid) === String(ordertype)
        );
        if (matchedOt && Array.isArray(matchedOt.taxes)) orderTypeTaxes = matchedOt.taxes;
    }

    const mode = String(branchSetting?.taxApplicationMode || "apply_all").toLowerCase();
    const itemTaxOverridesBranch = Boolean(branchSetting?.itemTaxOverridesBranch);
    const itemTaxOverridesOrderType = Boolean(branchSetting?.itemTaxOverridesOrderType);
    const orderTypeTaxOverridesBranch = Boolean(branchSetting?.orderTypeTaxOverridesBranch);

    let applicable;
    if (mode === "branch_level") {
        applicable = branchTaxes;
    } else if (mode === "ordertype_level") {
        applicable = orderTypeTaxes.length > 0 ? orderTypeTaxes : branchTaxes;
    } else if (mode === "item_level") {
        applicable = Array.isArray(itemTaxes) ? itemTaxes : [];
    } else {
        let finalBranch = [...branchTaxes];
        let finalOt = [...orderTypeTaxes];
        let finalItem = Array.isArray(itemTaxes) ? [...itemTaxes] : [];
        if (itemTaxOverridesBranch && finalItem.length > 0) finalBranch = [];
        if (itemTaxOverridesOrderType && finalItem.length > 0) finalOt = [];
        if (orderTypeTaxOverridesBranch && finalOt.length > 0) finalBranch = [];
        applicable = [...finalBranch, ...finalOt, ...finalItem];
    }

    const combinedTaxes = Array.from(new Map(applicable.map((t) => [t.taxid ?? t.taxname, t])).values());
    const incPercent = combinedTaxes
        .filter((t) => String(t.taxcomputation || "exclusive").toLowerCase() === "inclusive" && String(t.taxtype || "percentage").toLowerCase() === "percentage")
        .reduce((sum, t) => sum + (Number(t.price ?? t.rate) || 0) / 100, 0);
    const incFixed = combinedTaxes
        .filter((t) => String(t.taxcomputation || "exclusive").toLowerCase() === "inclusive" && String(t.taxtype || "percentage").toLowerCase() === "fixed")
        .reduce((sum, t) => sum + (Number(t.price ?? t.rate) || 0), 0);

    return Number((rawPrice * (1 + incPercent) + incFixed).toFixed(decimalPlaces));
};

/**
 * Resolves authoritative Menu Item, Deal/Bundle, Addon, and verified Scale-Barcode
 * prices from database records so client-submitted prices cannot be tampered with.
 */
const resolveAuthoritativeOrderPricing = async ({
    ownerDbConnection,
    branchId,
    branchSetting = null,
    processedItems = [],
    catalogItems = null,
    dealsList = null,
    addonsList = null,
    ordertype = "",
    decimalPlaces = 2,
}) => {
    const branchIdNum = Number(branchId);

    const needsDeals = !Array.isArray(dealsList) && processedItems.some((it) => Boolean(it?.isDeal));
    const needsAddons = !Array.isArray(addonsList) && processedItems.some((it) => Array.isArray(it?.addons) && it.addons.length > 0);

    const [resolvedItems, resolvedDeals, resolvedAddons] = await Promise.all([
        Array.isArray(catalogItems) ? catalogItems : getModel(ownerDbConnection, "Item", Item).find({}).lean(),
        Array.isArray(dealsList)
            ? dealsList
            : (needsDeals ? getModel(ownerDbConnection, "DealsBundles", DealsBundles).find({}).lean() : []),
        Array.isArray(addonsList)
            ? addonsList
            : (needsAddons ? getModel(ownerDbConnection, "Addon", Addon).find({}).lean() : []),
    ]);

    const itemById = new Map();
    const itemByMongoId = new Map();
    const itemByName = new Map();
    for (const ci of resolvedItems) {
        if (ci.itemid != null) itemById.set(Number(ci.itemid), ci);
        if (ci._id) itemByMongoId.set(String(ci._id), ci);
        const nk = normalizeNameKey(ci.itemname);
        if (nk && !itemByName.has(nk)) itemByName.set(nk, ci);
    }

    const dealById = new Map();
    const dealByMongoId = new Map();
    const dealByName = new Map();
    for (const dl of resolvedDeals) {
        if (dl.dealsbundlesid != null) dealById.set(Number(dl.dealsbundlesid), dl);
        if (dl._id) dealByMongoId.set(String(dl._id), dl);
        const nk = normalizeNameKey(dl.dealsbundlesname);
        if (nk && !dealByName.has(nk)) dealByName.set(nk, dl);
    }

    const addonById = new Map();
    const addonByMongoId = new Map();
    const addonByName = new Map();
    for (const ad of resolvedAddons) {
        if (ad.addonid != null) addonById.set(Number(ad.addonid), ad);
        if (ad._id) addonByMongoId.set(String(ad._id), ad);
        const nk = normalizeNameKey(ad.addonname);
        if (nk && !addonByName.has(nk)) addonByName.set(nk, ad);
    }

    for (const item of processedItems) {
        const isDeal = Boolean(item.isDeal);
        let matchedDeal = null;
        let matchedItem = null;

        if (isDeal) {
            const dealIdNum = item.dealsbundlesid != null ? Number(item.dealsbundlesid) : Number(item.itemid);
            if (Number.isFinite(dealIdNum)) {
                matchedDeal = dealById.get(dealIdNum) || null;
            }
            if (!matchedDeal && (item.itemId || item.id || item._id)) {
                matchedDeal =
                    dealByMongoId.get(String(item.itemId || item.id || item._id)) || null;
            }
            if (!matchedDeal && item.itemname) {
                matchedDeal = dealByName.get(normalizeNameKey(item.itemname)) || null;
            }
            if (!matchedDeal || matchedDeal.status === false) {
                return {
                    errorStatus: 400,
                    errorMessage: `Invalid or unavailable combo/deal: ${item.itemname || item.dealsbundlesid || item.itemid || "Unknown"}`,
                    catalogItems: resolvedItems,
                };
            }

            const rawQty = item.qty !== undefined ? Number(item.qty) : (item.quantity !== undefined ? Number(item.quantity) : 1);
            if (!Number.isFinite(rawQty) || rawQty <= 0) {
                return {
                    errorStatus: 400,
                    errorMessage: `Invalid quantity for combo/deal "${matchedDeal.dealsbundlesname || item.itemname}".`,
                    catalogItems: resolvedItems,
                };
            }
            item.qty = rawQty;

            const priceInfo = resolveBranchDocPrice(matchedDeal, branchIdNum);
            if (!priceInfo.foundInBranch || priceInfo.price === null || priceInfo.price < 0) {
                return {
                    errorStatus: 400,
                    errorMessage: `Deal "${matchedDeal.dealsbundlesname || item.itemname}" is not priced for this branch.`,
                    catalogItems: resolvedItems,
                };
            }

            item.dealsbundlesid = Number(matchedDeal.dealsbundlesid);
            if (item.itemid == null) item.itemid = Number(matchedDeal.dealsbundlesid);
            item.itemname = matchedDeal.dealsbundlesname || item.itemname;
            item.price = priceInfo.price;
            item.pricingMode = "fixed";
            item.weightUnit = "kg";
            item.scaleEmbeddedPrice = null;
        } else {
            const itemIdNum = item.itemid != null ? Number(item.itemid) : NaN;
            if (Number.isFinite(itemIdNum)) {
                matchedItem = itemById.get(itemIdNum) || null;
            }
            if (!matchedItem && (item.itemId || item.id)) {
                matchedItem = itemByMongoId.get(String(item.itemId || item.id)) || null;
            }
            if (!matchedItem && item.itemname) {
                matchedItem = itemByName.get(normalizeNameKey(item.itemname)) || null;
            }
            if (!matchedItem || matchedItem.status === false) {
                return {
                    errorStatus: 400,
                    errorMessage: `Invalid or unavailable menu item: ${item.itemname || item.itemid || "Unknown"}`,
                    catalogItems: resolvedItems,
                };
            }

            const rawQty = item.qty !== undefined ? Number(item.qty) : (item.quantity !== undefined ? Number(item.quantity) : 1);
            if (!Number.isFinite(rawQty) || rawQty <= 0) {
                return {
                    errorStatus: 400,
                    errorMessage: `Invalid quantity for menu item "${matchedItem.itemname || item.itemname}".`,
                    catalogItems: resolvedItems,
                };
            }
            item.qty = rawQty;

            const priceInfo = resolveBranchDocPrice(matchedItem, branchIdNum);
            if (!priceInfo.foundInBranch || priceInfo.price === null || priceInfo.price < 0) {
                return {
                    errorStatus: 400,
                    errorMessage: `Menu item "${matchedItem.itemname || item.itemname}" is not configured for this branch.`,
                    catalogItems: resolvedItems,
                };
            }

            const matchedBranchDoc = (matchedItem.branches || []).find((b) => Number(b.branchid) === Number(branchIdNum)) || (matchedItem.branches || [])[0];
            const catalogItemTaxes = Array.isArray(matchedBranchDoc?.taxes) ? matchedBranchDoc.taxes : (Array.isArray(matchedItem?.taxes) ? matchedItem.taxes : []);

            item.itemid = Number(matchedItem.itemid);
            item.itemname = matchedItem.itemname || item.itemname;
            if (!item.menuid && matchedItem.menuid != null) {
                item.menuid = Number(matchedItem.menuid);
            }
            item.price = computeInclusiveDisplayPrice(priceInfo.price, branchSetting, catalogItemTaxes, ordertype, decimalPlaces);

            const isWeightCatalogItem = matchedItem.pricingMode === "weight";
            item.pricingMode = isWeightCatalogItem ? "weight" : "fixed";
            item.weightUnit = isWeightCatalogItem && ["kg", "g", "lb"].includes(matchedItem.weightUnit)
                ? matchedItem.weightUnit
                : "kg";

            if (isWeightCatalogItem) {
                const rawBarcode = String(item.scannedBarcode || "").trim();
                let verifiedEmbeddedPrice = null;

                if (rawBarcode && branchSetting?.scaleBarcodeConfig?.enabled) {
                    const parsedScale = parseScaleBarcode(rawBarcode, branchSetting.scaleBarcodeConfig);
                    const itemPluNorm = normalizeScalePluCode(matchedItem.scalePluCode);
                    if (
                        parsedScale.isScaleBarcode &&
                        itemPluNorm &&
                        parsedScale.normalizedPlu === itemPluNorm
                    ) {
                        if (parsedScale.mode === "price_embedded" && Number(parsedScale.parsedPrice) > 0) {
                            verifiedEmbeddedPrice = Number(parsedScale.parsedPrice);
                            if (priceInfo.price > 0) {
                                item.qty = parseFloat((verifiedEmbeddedPrice / priceInfo.price).toFixed(3));
                            }
                        } else if (parsedScale.mode === "weight_embedded" && Number(parsedScale.parsedWeight) > 0) {
                            item.qty = Number(parsedScale.parsedWeight);
                        }
                    }
                }
                item.scaleEmbeddedPrice = verifiedEmbeddedPrice;
            } else {
                // Force integer-like/positive qty & block spoofed scaleEmbeddedPrice on fixed-price items
                item.scaleEmbeddedPrice = null;
            }
        }

        if (Array.isArray(item.addons) && item.addons.length > 0) {
            for (const addon of item.addons) {
                let matchedAddon = null;
                const addonIdNum = addon.addonid != null ? Number(addon.addonid) : NaN;
                if (Number.isFinite(addonIdNum)) {
                    matchedAddon = addonById.get(addonIdNum) || null;
                }
                if (!matchedAddon && addon._id) {
                    matchedAddon = addonByMongoId.get(String(addon._id)) || null;
                }
                if (!matchedAddon && addon.addonname) {
                    matchedAddon = addonByName.get(normalizeNameKey(addon.addonname)) || null;
                }
                if (!matchedAddon || matchedAddon.status === false) {
                    return {
                        errorStatus: 400,
                        errorMessage: `Invalid or unavailable add-on: ${addon.addonname || addon.addonid || "Unknown"}`,
                        catalogItems: resolvedItems,
                    };
                }

                const rawAddonQty = addon.addonqty !== undefined
                    ? Number(addon.addonqty)
                    : (addon.qty !== undefined ? Number(addon.qty) : 1);
                if (!Number.isFinite(rawAddonQty) || rawAddonQty <= 0) {
                    return {
                        errorStatus: 400,
                        errorMessage: `Invalid quantity for add-on "${matchedAddon.addonname || addon.addonname}".`,
                        catalogItems: resolvedItems,
                    };
                }

                const addonBranches = Array.isArray(matchedAddon.branches) ? matchedAddon.branches : [];
                const matchedAddonBranch = addonBranches.length > 0
                    ? (addonBranches.find((b) => Number(b.branchid) === Number(branchIdNum)) || null)
                    : null;

                if (addonBranches.length > 0 && !matchedAddonBranch) {
                    return {
                        errorStatus: 400,
                        errorMessage: `Add-on "${matchedAddon.addonname || addon.addonname}" is not configured for this branch.`,
                        catalogItems: resolvedItems,
                    };
                }

                const resolvedAddonPrice =
                    matchedAddonBranch && Number.isFinite(Number(matchedAddonBranch.price))
                        ? Number(matchedAddonBranch.price)
                        : (Number.isFinite(Number(matchedAddon.price)) ? Number(matchedAddon.price) : 0);

                addon.addonid = Number(matchedAddon.addonid);
                addon.addonname = matchedAddon.addonname || addon.addonname;
                addon.addonprice = resolvedAddonPrice;
                if (addon.price !== undefined) {
                    addon.price = resolvedAddonPrice;
                }
            }
        }
    }

    return {
        errorStatus: null,
        errorMessage: null,
        catalogItems: resolvedItems,
    };
};

module.exports = {
    resolveAuthoritativeOrderPricing,
};
