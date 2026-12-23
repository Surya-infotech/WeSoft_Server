"use strict";

const mongoose = require("mongoose");
const Item = require("../models/Owner/Menu/item-model");
const Branch = require("../models/Owner/Main/branch-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const Ingredient = require("../models/Owner/Inventory/ingredient-model");
const Purchase = require("../models/Owner/Inventory/purchase-model");
const { normalizeBarcodeString } = require("./barcodeLookupHelper");
const { verifyEan13CheckDigit } = require("./scaleBarcodeParser");

const parseIngredientBarcodes = (raw, defaultUnitSymbol = "") => {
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
        const unitSymbol = normalizeBarcodeString(entry.unitSymbol || defaultUnitSymbol);
        const factorRaw = Number(entry.conversionFactor ?? entry.conversionfactor);
        const conversionFactor = Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : 1;
        const label = normalizeBarcodeString(entry.label);
        normalized.push({ code, unitSymbol, conversionFactor, label });
    }
    return normalized;
};

const validateOwnerIngredientBarcodeUniqueness = async ({
    IngredientModel,
    ownerId,
    barcode = "",
    barcodes = [],
    excludeIngredientId = null,
}) => {
    const primaryCode = normalizeBarcodeString(barcode);
    const cleanBarcodes = Array.isArray(barcodes) ? barcodes : [];
    const seen = new Set();

    if (primaryCode) {
        seen.add(primaryCode);
    }

    for (const entry of cleanBarcodes) {
        const code = normalizeBarcodeString(entry?.code);
        if (!code) continue;
        if (seen.has(code)) {
            return {
                valid: false,
                statusCode: 400,
                message: `Duplicate barcode "${code}" on the same ingredient.`,
            };
        }
        seen.add(code);
    }

    const codes = Array.from(seen);
    if (codes.length === 0) {
        return { valid: true, barcode: primaryCode, barcodes: cleanBarcodes };
    }

    const query = {
        ownerid: Number(ownerId),
        status: true,
        $or: [
            { barcode: { $in: codes } },
            { "barcodes.code": { $in: codes } },
        ],
    };
    if (excludeIngredientId) {
        query._id = { $ne: excludeIngredientId };
    }

    const conflict = await IngredientModel.findOne(query)
        .select("ingredientid ingredientname barcode barcodes")
        .lean();

    if (conflict) {
        const codeSet = new Set(codes);
        let conflictCode = codes[0];
        if (conflict.barcode && codeSet.has(normalizeBarcodeString(conflict.barcode))) {
            conflictCode = normalizeBarcodeString(conflict.barcode);
        } else if (Array.isArray(conflict.barcodes)) {
            const matched = conflict.barcodes.find((b) =>
                codeSet.has(normalizeBarcodeString(b?.code))
            );
            if (matched?.code) conflictCode = normalizeBarcodeString(matched.code);
        }
        return {
            valid: false,
            statusCode: 409,
            message: `Barcode "${conflictCode}" is already assigned to "${conflict.ingredientname}".`,
            conflictingIngredientId: conflict.ingredientid,
            conflictingIngredientName: conflict.ingredientname,
        };
    }

    return { valid: true, barcode: primaryCode, barcodes: cleanBarcodes };
};

const detectBarcodeSymbology = (rawCode) => {
    const code = normalizeBarcodeString(rawCode);
    if (verifyEan13CheckDigit(code)) return "EAN13";
    if (/^\d{8}$/.test(code)) return "EAN8";
    return "CODE128";
};

const buildDeterministicLabelCode = (prefix, numericId) => {
    const n = Math.max(0, parseInt(numericId, 10) || 0);
    return `${prefix}-${String(n).padStart(5, "0")}`;
};

const clampCopies = (rawCopies, fallback = 1) => {
    const n = Number(rawCopies);
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(500, Math.round(n));
};

const resolveBranchMeta = (branchDoc, branchFallback = null) => ({
    branchId: branchDoc?.branchid ?? branchFallback?.branchid ?? null,
    branchName: branchDoc?.branchname || branchFallback?.branchname || "",
    businessName: branchDoc?.businessname || branchFallback?.businessname || "",
    currency: branchDoc?.currency || branchFallback?.currency || "",
    currencysymbol: branchDoc?.currencysymbol || branchFallback?.currencysymbol || "",
    currencyposition: branchDoc?.currencyposition || branchFallback?.currencyposition || "left",
    decimal:
        branchDoc?.decimal !== undefined && branchDoc?.decimal !== null
            ? Number(branchDoc.decimal)
            : (branchFallback?.decimal !== undefined ? Number(branchFallback.decimal) : 2),
    thousandseparator: branchDoc?.thousandseparator || branchFallback?.thousandseparator || ",",
    decimalseparator: branchDoc?.decimalseparator || branchFallback?.decimalseparator || ".",
});

const buildBarcodeLabelsData = async ({
    ownerDbConnection,
    ownerId,
    owner = {},
    sourceType,
    items = [],
    itemIds = [],
    branchId = null,
    purchaseId = null,
    batchNo = "",
    packedDate = "",
    expiryDate = "",
    storageNote = "",
}) => {
    const cleanSourceType = String(sourceType || "").trim().toLowerCase();
    if (!["menu", "ingredient", "purchase"].includes(cleanSourceType)) {
        return { error: true, statusCode: 400, message: "Invalid sourceType. Must be 'menu', 'ingredient', or 'purchase'." };
    }

    const ownerIdNum = Number(ownerId);
    const branchIdNum = branchId !== null && branchId !== undefined && branchId !== "" && !isNaN(Number(branchId))
        ? Number(branchId)
        : null;

    const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
    const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting, "branchsettings");

    let targetBranch = null;
    let targetBranchSetting = null;
    if (branchIdNum !== null) {
        [targetBranch, targetBranchSetting] = await Promise.all([
            BranchModel.findOne({ ownerid: ownerIdNum, branchid: branchIdNum }).lean(),
            BranchSettingModel.findOne({ ownerid: ownerIdNum, branchid: branchIdNum }).lean(),
        ]);
    } else {
        targetBranch = await BranchModel.findOne({ ownerid: ownerIdNum }).lean();
        if (targetBranch?.branchid) {
            targetBranchSetting = await BranchSettingModel.findOne({
                ownerid: ownerIdNum,
                branchid: Number(targetBranch.branchid),
            }).lean();
        }
    }

    const requestMap = new Map();
    const normalizedReqItems = Array.isArray(items) ? items : [];
    const requestedIds = [];
    for (const reqEntry of normalizedReqItems) {
        if (reqEntry && typeof reqEntry === "object") {
            const rawKey = reqEntry.id ?? reqEntry._id ?? reqEntry.itemid ?? reqEntry.ingredientid;
            if (rawKey !== undefined && rawKey !== null && rawKey !== "") {
                const k = String(rawKey);
                requestedIds.push(k);
                requestMap.set(k, reqEntry);
            }
        } else if (reqEntry !== undefined && reqEntry !== null && reqEntry !== "") {
            requestedIds.push(String(reqEntry));
        }
    }
    if (Array.isArray(itemIds)) {
        for (const idVal of itemIds) {
            if (idVal !== undefined && idVal !== null && idVal !== "") {
                const k = String(idVal);
                if (!requestedIds.includes(k)) requestedIds.push(k);
            }
        }
    }

    const todayYmd = new Date().toISOString().slice(0, 10);

    // ==================== SOURCE TYPE: MENU ====================
    if (cleanSourceType === "menu") {
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item, "items");
        const orConds = [];
        const objIds = requestedIds.filter((v) => mongoose.Types.ObjectId.isValid(v));
        const numIds = requestedIds.map((v) => Number(v)).filter((n) => Number.isFinite(n));
        if (objIds.length > 0) orConds.push({ _id: { $in: objIds } });
        if (numIds.length > 0) orConds.push({ itemid: { $in: numIds } });
        if (orConds.length === 0) {
            return { error: true, statusCode: 400, message: "At least one item ID is required." };
        }

        const dbItems = await ItemModel.find({ ownerid: ownerIdNum, $or: orConds }).lean();
        const inclusiveGlobal = Boolean(targetBranchSetting?.inclusiveTaxIncreasesPrice);
        const branchMeta = resolveBranchMeta(targetBranch);

        const labels = dbItems.map((it) => {
            const override = requestMap.get(String(it._id)) || requestMap.get(String(it.itemid)) || {};
            const branchObj = branchIdNum !== null
                ? (it.branches || []).find((b) => Number(b.branchid) === branchIdNum) || (it.branches || [])[0]
                : (it.branches || [])[0];
            const itemMeta = resolveBranchMeta(targetBranch, branchObj);
            const resolvedMeta = itemMeta.branchName ? itemMeta : branchMeta;

            const requestedPackCode = normalizeBarcodeString(override.barcodeCode || override.packCode);
            const matchedSecondary = requestedPackCode && Array.isArray(it.secondaryBarcodes)
                ? it.secondaryBarcodes.find((s) => normalizeBarcodeString(s?.code) === requestedPackCode)
                : null;

            let barcodeValue = matchedSecondary?.code || normalizeBarcodeString(it.barcode);
            let labelSource = matchedSecondary?.code ? "secondary_barcode" : (barcodeValue ? "barcode" : "");
            if (!barcodeValue && normalizeBarcodeString(it.sku)) {
                barcodeValue = normalizeBarcodeString(it.sku);
                labelSource = "sku";
            }
            if (!barcodeValue) {
                barcodeValue = buildDeterministicLabelCode("ITM", it.itemid);
                labelSource = "generated";
            }

            const hasInclusiveTax =
                inclusiveGlobal ||
                (Array.isArray(branchObj?.taxes) && branchObj.taxes.some((t) => String(t?.taxcomputation || "").toLowerCase() === "inclusive"));

            const packQty = matchedSecondary ? Math.max(1, Number(matchedSecondary.packQty) || 1) : 1;
            const unitPrice = branchObj && branchObj.price !== undefined && branchObj.price !== null
                ? Number(branchObj.price) || 0
                : 0;

            return {
                sourceType: "menu",
                sourceId: it.itemid,
                _id: it._id,
                title: it.itemname || "",
                subtitle: matchedSecondary?.label || it.itemcategoryname || "",
                barcodeValue,
                barcodeSymbology: detectBarcodeSymbology(barcodeValue),
                labelSource,
                skuOrCode: it.sku || "",
                pricingMode: it.pricingMode === "weight" ? "weight" : "fixed",
                weightUnit: it.weightUnit || "kg",
                scalePluCode: it.scalePluCode || "",
                rawPrice: unitPrice * packQty,
                packQty,
                ...resolvedMeta,
                taxIncludedLabel: hasInclusiveTax ? "Incl. Tax" : "",
                baseUnit: it.pricingMode === "weight" ? (it.weightUnit || "kg") : "",
                batchNo: normalizeBarcodeString(override.batchNo ?? batchNo),
                packedDate: normalizeBarcodeString(override.packedDate ?? packedDate),
                expiryDate: normalizeBarcodeString(override.expiryDate ?? expiryDate),
                storageNote: normalizeBarcodeString(override.storageNote ?? storageNote),
                copies: clampCopies(override.copies, 1),
            };
        });

        const totalLabels = labels.reduce((sum, l) => sum + l.copies, 0);
        return { error: false, sourceType: "menu", labels, totalLabels };
    }

    // ==================== SOURCE TYPE: INGREDIENT ====================
    const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
    if (cleanSourceType === "ingredient") {
        const orConds = [];
        const objIds = requestedIds.filter((v) => mongoose.Types.ObjectId.isValid(v));
        const numIds = requestedIds.map((v) => Number(v)).filter((n) => Number.isFinite(n));
        if (objIds.length > 0) orConds.push({ _id: { $in: objIds } });
        if (numIds.length > 0) orConds.push({ ingredientid: { $in: numIds } });
        if (orConds.length === 0) {
            return { error: true, statusCode: 400, message: "At least one ingredient ID is required." };
        }

        const dbIngredients = await IngredientModel.find({ ownerid: ownerIdNum, $or: orConds }).lean();
        const defaultBranchMeta = resolveBranchMeta(targetBranch);

        const labels = dbIngredients.map((ing) => {
            const override = requestMap.get(String(ing._id)) || requestMap.get(String(ing.ingredientid)) || {};
            const stockObj = branchIdNum !== null
                ? (ing.branchstocks || []).find((b) => Number(b.branchid) === branchIdNum) || (ing.branchstocks || [])[0]
                : (ing.branchstocks || [])[0];
            const branchMeta = resolveBranchMeta(targetBranch, stockObj);
            const resolvedMeta = branchMeta.branchName ? branchMeta : defaultBranchMeta;
            if (!resolvedMeta.businessName && owner?.businessname) {
                resolvedMeta.businessName = owner.businessname;
            }

            const requestedPackCode = normalizeBarcodeString(override.barcodeCode || override.packCode);
            const matchedPack = requestedPackCode && Array.isArray(ing.barcodes)
                ? ing.barcodes.find((b) => normalizeBarcodeString(b?.code) === requestedPackCode)
                : null;

            let barcodeValue = matchedPack?.code || normalizeBarcodeString(ing.barcode);
            let labelSource = matchedPack?.code ? "pack_barcode" : (barcodeValue ? "barcode" : "");
            if (!barcodeValue && normalizeBarcodeString(ing.ingredientcode)) {
                barcodeValue = normalizeBarcodeString(ing.ingredientcode);
                labelSource = "ingredientcode";
            }
            if (!barcodeValue) {
                barcodeValue = buildDeterministicLabelCode("ING", ing.ingredientid);
                labelSource = "generated";
            }

            const conversionFactor = matchedPack ? (Number(matchedPack.conversionFactor) || 1) : 1;
            const unitCost = stockObj ? Number(stockObj.costperbaseunit) || 0 : 0;

            return {
                sourceType: "ingredient",
                sourceId: ing.ingredientid,
                _id: ing._id,
                title: ing.ingredientname || "",
                subtitle: matchedPack?.label || matchedPack?.unitSymbol || ing.category || "",
                barcodeValue,
                barcodeSymbology: detectBarcodeSymbology(barcodeValue),
                labelSource,
                skuOrCode: ing.ingredientcode || "",
                baseUnit: matchedPack?.unitSymbol || ing.baseunit || "",
                conversionFactor,
                rawPrice: unitCost * conversionFactor,
                ...resolvedMeta,
                taxIncludedLabel: "",
                batchNo: normalizeBarcodeString(override.batchNo ?? batchNo),
                packedDate: normalizeBarcodeString(override.packedDate ?? packedDate) || todayYmd,
                expiryDate: normalizeBarcodeString(override.expiryDate ?? expiryDate),
                storageNote: normalizeBarcodeString(override.storageNote ?? storageNote),
                copies: clampCopies(override.copies, 1),
            };
        });

        const totalLabels = labels.reduce((sum, l) => sum + l.copies, 0);
        return { error: false, sourceType: "ingredient", labels, totalLabels };
    }

    // ==================== SOURCE TYPE: PURCHASE (GRN) ====================
    const PurchaseModel = ownerDbConnection.models.Purchase || ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
    const purchaseConds = [];
    if (purchaseId !== null && purchaseId !== undefined && purchaseId !== "") {
        if (mongoose.Types.ObjectId.isValid(purchaseId)) purchaseConds.push({ _id: purchaseId });
        if (!isNaN(Number(purchaseId))) purchaseConds.push({ purchaseid: Number(purchaseId) });
    }
    if (purchaseConds.length === 0) {
        return { error: true, statusCode: 400, message: "purchaseId is required for purchase label generation." };
    }

    const purchase = await PurchaseModel.findOne({ ownerid: ownerIdNum, $or: purchaseConds }).lean();
    if (!purchase) {
        return { error: true, statusCode: 404, message: "Purchase record not found." };
    }

    const purchaseBranch = await BranchModel.findOne({ ownerid: ownerIdNum, branchid: Number(purchase.branchid) }).lean();
    const branchMeta = resolveBranchMeta(purchaseBranch, purchase);

    const ingIds = (purchase.items || []).map((pi) => Number(pi.ingredientid)).filter((n) => Number.isFinite(n));
    const ingDocs = ingIds.length > 0
        ? await IngredientModel.find({ ownerid: ownerIdNum, ingredientid: { $in: ingIds } }).lean()
        : [];
    const ingMap = new Map(ingDocs.map((d) => [Number(d.ingredientid), d]));

    const labels = (purchase.items || []).map((pItem) => {
        const ing = ingMap.get(Number(pItem.ingredientid));
        const override = requestMap.get(String(pItem.ingredientid)) || requestMap.get(String(pItem._id)) || {};

        const matchingPack = ing && Array.isArray(ing.barcodes)
            ? ing.barcodes.find((b) => String(b?.unitSymbol || "").trim().toLowerCase() === String(pItem.purchaseunit || "").trim().toLowerCase())
            : null;

        let barcodeValue = matchingPack?.code || normalizeBarcodeString(ing?.barcode);
        let labelSource = matchingPack?.code ? "pack_barcode" : (barcodeValue ? "barcode" : "");
        if (!barcodeValue && normalizeBarcodeString(ing?.ingredientcode)) {
            barcodeValue = normalizeBarcodeString(ing.ingredientcode);
            labelSource = "ingredientcode";
        }
        if (!barcodeValue) {
            barcodeValue = buildDeterministicLabelCode("ING", pItem.ingredientid);
            labelSource = "generated";
        }

        const defaultBatch = purchase.invoicenumber ? `GRN-${purchase.invoicenumber}` : "";
        const defaultPackedDate = purchase.purchasedate ? String(purchase.purchasedate).slice(0, 10) : todayYmd;

        return {
            sourceType: "purchase",
            sourceId: pItem.ingredientid,
            purchaseId: purchase.purchaseid,
            _id: pItem._id,
            title: pItem.ingredientname || ing?.ingredientname || "",
            subtitle: `${pItem.purchaseqty} ${pItem.purchaseunit}${purchase.suppliername ? ` • ${purchase.suppliername}` : ""}`,
            barcodeValue,
            barcodeSymbology: detectBarcodeSymbology(barcodeValue),
            labelSource,
            skuOrCode: ing?.ingredientcode || "",
            baseUnit: pItem.purchaseunit || ing?.baseunit || "",
            conversionFactor: Number(pItem.conversionfactor) || 1,
            rawPrice: Number(pItem.unitcost) || 0,
            ...branchMeta,
            taxIncludedLabel: "",
            batchNo: normalizeBarcodeString(override.batchNo ?? batchNo) || defaultBatch,
            packedDate: normalizeBarcodeString(override.packedDate ?? packedDate) || defaultPackedDate,
            expiryDate: normalizeBarcodeString(override.expiryDate ?? expiryDate),
            storageNote: normalizeBarcodeString(override.storageNote ?? storageNote),
            copies: clampCopies(override.copies, Math.max(1, Math.round(Number(pItem.purchaseqty) || 1))),
        };
    });

    const totalLabels = labels.reduce((sum, l) => sum + l.copies, 0);
    return { error: false, sourceType: "purchase", labels, totalLabels };
};

module.exports = {
    parseIngredientBarcodes,
    validateOwnerIngredientBarcodeUniqueness,
    buildBarcodeLabelsData,
};