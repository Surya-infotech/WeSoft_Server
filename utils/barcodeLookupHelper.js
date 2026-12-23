"use strict";

const Item = require("../models/Owner/Menu/item-model");
const Addon = require("../models/Owner/Menu/addon-model");
const {
    normalizeScalePluCode,
    parseScaleBarcode,
} = require("./scaleBarcodeParser");

/**
 * Normalizes a SKU or barcode code string by trimming surrounding whitespace.
 */
const normalizeBarcodeString = (raw) => String(raw ?? "").trim();

/**
 * Parses secondary/alternate pack barcodes from either an array or JSON-encoded FormData string.
 */
const parseSecondaryBarcodes = (raw) => {
    if (raw == null || raw === "") return [];
    let list = raw;
    if (typeof raw === "string") {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        try {
            list = JSON.parse(trimmed);
        } catch {
            return [];
        }
    }
    if (!Array.isArray(list)) return [];

    const normalized = [];
    for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const code = normalizeBarcodeString(entry.code);
        if (!code) continue;
        const label = normalizeBarcodeString(entry.label);
        const packNum = Number(entry.packQty);
        const packQty = Number.isFinite(packNum) && packNum >= 1 ? Math.round(packNum) : 1;
        normalized.push({ code, label, packQty });
    }
    return normalized;
};

/**
 * Validates barcode uniqueness across an owner's active menu items (both primary and secondary pack barcodes).
 */
const validateOwnerItemBarcodeUniqueness = async ({
    ItemModel,
    ownerId,
    barcode = "",
    secondaryBarcodes = [],
    excludeItemId = null,
}) => {
    const primaryCode = normalizeBarcodeString(barcode);
    const cleanSecondary = Array.isArray(secondaryBarcodes) ? secondaryBarcodes : [];
    const seenOnSameItem = new Set();

    if (primaryCode) {
        seenOnSameItem.add(primaryCode);
    }

    for (const entry of cleanSecondary) {
        const code = normalizeBarcodeString(entry?.code);
        if (!code) continue;
        if (seenOnSameItem.has(code)) {
            return {
                valid: false,
                statusCode: 400,
                message: `Duplicate barcode "${code}" on the same item.`,
            };
        }
        seenOnSameItem.add(code);
    }

    const codes = Array.from(seenOnSameItem);
    if (codes.length === 0) {
        return { valid: true, barcode: primaryCode, secondaryBarcodes: cleanSecondary };
    }

    const query = {
        ownerid: Number(ownerId),
        status: true,
        $or: [
            { barcode: { $in: codes } },
            { "secondaryBarcodes.code": { $in: codes } },
        ],
    };
    if (excludeItemId) {
        query._id = { $ne: excludeItemId };
    }

    const conflict = await ItemModel.findOne(query)
        .select("itemid itemname barcode secondaryBarcodes")
        .lean();

    if (conflict) {
        const codeSet = new Set(codes);
        let conflictCode = codes[0];
        if (conflict.barcode && codeSet.has(normalizeBarcodeString(conflict.barcode))) {
            conflictCode = normalizeBarcodeString(conflict.barcode);
        } else if (Array.isArray(conflict.secondaryBarcodes)) {
            const matchedSec = conflict.secondaryBarcodes.find((s) =>
                codeSet.has(normalizeBarcodeString(s?.code))
            );
            if (matchedSec?.code) conflictCode = normalizeBarcodeString(matchedSec.code);
        }
        return {
            valid: false,
            statusCode: 409,
            message: `Barcode "${conflictCode}" is already assigned to "${conflict.itemname}".`,
            conflictingItemId: conflict.itemid,
            conflictingItemName: conflict.itemname,
        };
    }

    return { valid: true, barcode: primaryCode, secondaryBarcodes: cleanSecondary };
};

/**
 * Validates scale PLU uniqueness across an owner's active menu items ("00142" and "142" collide cleanly).
 */
const validateOwnerItemPluUniqueness = async ({
    ItemModel,
    ownerId,
    scalePluCode = "",
    excludeItemId = null,
}) => {
    const cleanPlu = normalizeBarcodeString(scalePluCode);
    const normalizedPlu = normalizeScalePluCode(cleanPlu);
    if (!normalizedPlu) {
        return { valid: true, scalePluCode: "" };
    }

    const query = {
        ownerid: Number(ownerId),
        status: true,
        scalePluCode: { $exists: true, $ne: "" },
    };
    if (excludeItemId) {
        query._id = { $ne: excludeItemId };
    }

    const candidates = await ItemModel.find(query)
        .select("itemid itemname scalePluCode")
        .lean();

    const conflict = candidates.find(
        (c) => normalizeScalePluCode(c?.scalePluCode) === normalizedPlu
    );
    if (conflict) {
        return {
            valid: false,
            statusCode: 409,
            message: `Scale PLU "${cleanPlu}" is already assigned to "${conflict.itemname}".`,
            conflictingItemId: conflict.itemid,
            conflictingItemName: conflict.itemname,
        };
    }

    return { valid: true, scalePluCode: cleanPlu };
};

/**
 * Formats an item for POS / EmployeeApp branch menu payloads, including barcode fields.
 */
const formatBranchMenuItemPayload = ({
    item,
    branchId,
    addonsInBranch = [],
    branchCurrency = "",
    branchCurrencySymbol = "",
    includeSpecialInstructions = false,
}) => {
    const branchIdNum = Number(branchId);
    const branchDetails = item.branches?.find((b) => Number(b.branchid) === branchIdNum);

    const itemAddons = (item.addons || []).reduce((acc, addon) => {
        const matchedAddon = addonsInBranch.find((a) => Number(a.addonid) === Number(addon.addonid));
        const addonBranch = matchedAddon?.branches?.find((b) => Number(b.branchid) === branchIdNum);
        if (
            addonBranch &&
            addonBranch.price !== undefined &&
            addonBranch.price !== null &&
            addonBranch.price !== "" &&
            !Number.isNaN(Number(addonBranch.price))
        ) {
            acc.push({
                addonid: addon.addonid,
                addonname: addon.addonname,
                price: Number(addonBranch.price),
                currency: addonBranch?.currency || branchCurrency,
                currencysymbol: addonBranch?.currencysymbol || branchCurrencySymbol,
            });
        }
        return acc;
    }, []);

    return {
        itemid: item.itemid,
        itemname: item.itemname,
        sku: item.sku || "",
        barcode: item.barcode || "",
        secondaryBarcodes: Array.isArray(item.secondaryBarcodes) ? item.secondaryBarcodes : [],
        pricingMode: item.pricingMode === "weight" ? "weight" : "fixed",
        weightUnit: ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg",
        scalePluCode: item.scalePluCode || "",
        allowManualWeightEntry: item.allowManualWeightEntry !== false,
        imageUrl: item.imageUrl,
        price: branchDetails?.price || null,
        taxes: branchDetails?.taxes || [],
        currency: branchDetails?.currency || null,
        currencysymbol: branchDetails?.currencysymbol || null,
        menuid: item.menuid || null,
        itemtype: item.itemtype,
        preparationtime: item.preparationtime,
        description: item.description,
        addons: itemAddons,
        ...(includeSpecialInstructions ? { specialInstructions: item.specialInstructions || "" } : {}),
    };
};

/**
 * Resolves an active branch menu item by primary barcode -> secondary pack barcode -> SKU fallback.
 */
const resolveBranchItemByBarcode = async ({
    ownerDbConnection,
    ownerId,
    branch,
    branchSetting = null,
    code,
}) => {
    const cleanCode = normalizeBarcodeString(code);
    if (!cleanCode) {
        return { found: false, statusCode: 400, message: "Barcode code is required." };
    }

    const branchIdNum = Number(branch.branchid);
    const ItemModel = ownerDbConnection.model("Item", Item);
    const AddonModel = ownerDbConnection.model("Addon", Addon);

    const [itemsInBranch, addonsInBranch] = await Promise.all([
        ItemModel.find({
            ownerid: Number(ownerId),
            "branches.branchid": branchIdNum,
            status: true,
        }).lean(),
        AddonModel.find({
            "branches.branchid": branchIdNum,
            status: true,
        }).lean(),
    ]);

    let matchedItem = null;
    let matchedBy = null;
    let matchedCode = "";
    let packQty = 1;
    let label = "";
    let scaleData = null;

    // 1) Primary barcode match
    for (const item of itemsInBranch) {
        const primary = normalizeBarcodeString(item.barcode);
        if (primary && primary === cleanCode) {
            matchedItem = item;
            matchedBy = "barcode";
            matchedCode = primary;
            packQty = 1;
            break;
        }
    }

    // 2) Secondary / multi-pack barcode match
    if (!matchedItem) {
        for (const item of itemsInBranch) {
            const sec = Array.isArray(item.secondaryBarcodes)
                ? item.secondaryBarcodes.find((s) => normalizeBarcodeString(s?.code) === cleanCode)
                : null;
            if (sec) {
                matchedItem = item;
                matchedBy = "secondary_barcode";
                matchedCode = normalizeBarcodeString(sec.code);
                packQty = Math.max(1, Number(sec.packQty || 1));
                label = normalizeBarcodeString(sec.label);
                break;
            }
        }
    }

    // 3) Scale barcode PLU + embedded weight/price parse (when enabled in branchSetting)
    if (!matchedItem && branchSetting?.scaleBarcodeConfig?.enabled) {
        const parsed = parseScaleBarcode(cleanCode, branchSetting.scaleBarcodeConfig);
        if (parsed.isScaleBarcode && parsed.normalizedPlu) {
            const weightItem = itemsInBranch.find((item) => {
                const itemPlu = normalizeScalePluCode(item.scalePluCode);
                return itemPlu && itemPlu === parsed.normalizedPlu;
            });
            if (weightItem) {
                matchedItem = weightItem;
                matchedBy = "scale_barcode";
                matchedCode = parsed.pluCode;
                packQty = 1;
                scaleData = parsed;
            }
        }
    }

    // 4) Exact SKU match (case-sensitive first, then case-insensitive fallback)
    if (!matchedItem) {
        const exactSku = itemsInBranch.find((item) => {
            const sku = normalizeBarcodeString(item.sku);
            return sku && sku === cleanCode;
        });
        const ciSku = exactSku || itemsInBranch.find((item) => {
            const sku = normalizeBarcodeString(item.sku);
            return sku && sku.toLowerCase() === cleanCode.toLowerCase();
        });
        if (ciSku) {
            matchedItem = ciSku;
            matchedBy = "sku";
            matchedCode = normalizeBarcodeString(ciSku.sku);
            packQty = 1;
        }
    }

    if (!matchedItem) {
        return {
            found: false,
            statusCode: 404,
            code: cleanCode,
            message: `Barcode "${cleanCode}" is not mapped to any active item in this branch.`,
        };
    }

    const formattedItem = formatBranchMenuItemPayload({
        item: matchedItem,
        branchId: branchIdNum,
        addonsInBranch,
        branchCurrency: branch.currency || "",
        branchCurrencySymbol: branch.currencysymbol || "",
    });

    return {
        found: true,
        statusCode: 200,
        code: cleanCode,
        matchedBy,
        matchedCode,
        packQty,
        label,
        ...(scaleData ? { scaleData } : {}),
        item: formattedItem,
    };
};

module.exports = {
    normalizeBarcodeString,
    parseSecondaryBarcodes,
    validateOwnerItemBarcodeUniqueness,
    validateOwnerItemPluUniqueness,
    formatBranchMenuItemPayload,
    resolveBranchItemByBarcode,
};
