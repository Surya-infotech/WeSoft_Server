"use strict";

const mongoose = require("mongoose");
const StockCount = require("../models/Owner/Inventory/stockcount-model");
const StockAdjustment = require("../models/Owner/Inventory/stockadjustment-model");
const StockLedger = require("../models/Owner/Inventory/stockledger-model");
const InventoryItem = require("../models/Owner/Inventory/ingredient-model");
const InventoryCategory = require("../models/Owner/Inventory/category-model");
const Branch = require("../models/Owner/Main/branch-model");
const FiscalYear = require("../models/Owner/System/Setting/fiscalyear-model");
const { normalizeBarcodeString } = require("./barcodeLookupHelper");
const {
    notifyOwnerOnInventoryStockAlert,
    notifyOwnerOnStockCountEvent,
} = require("./fcmNotificationService");

const VALID_SCOPE_TYPES = ["FULL_BRANCH", "CATEGORY", "LOW_STOCK", "CUSTOM"];
const VALID_FREEZE_MODES = ["LIVE_DELTA", "SNAPSHOT"];
const EDITABLE_STATUSES = ["DRAFT", "IN_PROGRESS"];

const roundQty = (n) => {
    const val = Number(n);
    if (!Number.isFinite(val)) return 0;
    return Math.round(val * 10000) / 10000;
};

const roundMoney = (n) => {
    const val = Number(n);
    if (!Number.isFinite(val)) return 0;
    return Math.round(val * 100) / 100;
};

const getActorNameFromReq = (req, explicitName = "", ownerFallback = null) => {
    if (explicitName && typeof explicitName === "string" && explicitName.trim()) {
        return explicitName.trim();
    }
    if (req?.user) {
        const ownerName = req.user.ownerfirstname
            ? `${req.user.ownerfirstname} ${req.user.ownerlastname || ""}`.trim()
            : "";
        if (ownerName) return ownerName;

        const employeeName = req.user.employeefirstname
            ? `${req.user.employeefirstname} ${req.user.employeelastname || ""}`.trim()
            : "";
        if (employeeName) return employeeName;

        if (req.user.fullname) return req.user.fullname.trim();
        if (req.user.employeename) return req.user.employeename.trim();
        if (req.user.username) return req.user.username.trim();
        if (req.user.name) return req.user.name.trim();
        if (req.user.email) return req.user.email.trim();
    }
    if (ownerFallback?.ownerfirstname) {
        return `${ownerFallback.ownerfirstname} ${ownerFallback.ownerlastname || ""}`.trim();
    }
    return "Admin";
};

const buildStockCountQuery = (ownerId, rawCountId) => {
    const clean = String(rawCountId || "").trim();
    const conditions = [];
    if (mongoose.Types.ObjectId.isValid(clean)) {
        conditions.push({ _id: clean });
    }
    if (/^\d+$/.test(clean)) {
        conditions.push({ countid: Number(clean) });
    }
    if (clean) {
        conditions.push({ countNo: clean });
    }
    return {
        ownerid: Number(ownerId),
        $or: conditions.length > 0 ? conditions : [{ countNo: "__NONE__" }],
    };
};

const getModels = (ownerDbConnection) => ({
    StockCountModel: ownerDbConnection.models.StockCount || ownerDbConnection.model("StockCount", StockCount, "stockcounts"),
    StockAdjustmentModel: ownerDbConnection.models.StockAdjustment || ownerDbConnection.model("StockAdjustment", StockAdjustment, "stockadjustments"),
    StockLedgerModel: ownerDbConnection.models.StockLedger || ownerDbConnection.model("StockLedger", StockLedger, "stockledgers"),
    InventoryItemModel: ownerDbConnection.models.InventoryItem || ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients"),
    InventoryCategoryModel: ownerDbConnection.models.InventoryCategory || ownerDbConnection.model("InventoryCategory", InventoryCategory, "inventorycategories"),
    BranchModel: ownerDbConnection.models.Branches || ownerDbConnection.model("Branches", Branch),
    FiscalYearModel: ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear, "fiscalyears"),
});

/**
 * Recomputes line variances & session summary totals consistently in place.
 */
const recomputeStockCountSummary = (countDoc) => {
    const items = Array.isArray(countDoc.items) ? countDoc.items : [];
    let countedItems = 0;
    let uncountedItems = 0;
    let skippedItems = 0;
    let matchedItems = 0;
    let surplusItems = 0;
    let shortageItems = 0;
    let netVarianceValue = 0;

    for (const item of items) {
        if (item.lineStatus === "SKIPPED") {
            skippedItems += 1;
            item.countedStock = null;
            item.varianceQty = 0;
            item.varianceValue = 0;
            continue;
        }

        if (item.lineStatus === "COUNTED" && item.countedStock !== null && item.countedStock !== undefined) {
            countedItems += 1;
            const counted = roundQty(Number(item.countedStock) || 0);
            const expected = roundQty(Number(item.expectedStock) || 0);
            const rawDiff = roundQty(counted - expected);
            if (Math.abs(rawDiff) < 0.0001) {
                item.varianceQty = 0;
                item.varianceValue = 0;
                matchedItems += 1;
            } else {
                item.varianceQty = rawDiff;
                item.varianceValue = roundMoney(rawDiff * (Number(item.costPerBaseUnit) || 0));
                if (rawDiff > 0) surplusItems += 1;
                else shortageItems += 1;
                netVarianceValue = roundMoney(netVarianceValue + item.varianceValue);
            }
        } else {
            item.lineStatus = "PENDING";
            item.countedStock = null;
            item.varianceQty = 0;
            item.varianceValue = 0;
            uncountedItems += 1;
        }
    }

    countDoc.summary = {
        totalItems: items.length,
        countedItems,
        uncountedItems,
        skippedItems,
        matchedItems,
        surplusItems,
        shortageItems,
        netVarianceValue,
    };
    return countDoc.summary;
};

/**
 * Strips expectedStock / variance columns when Blind Count is enabled and viewer lacks permission.
 */
const sanitizeStockCountForViewer = (countDoc, { canViewExpected = true, includeItems = true } = {}) => {
    const obj = typeof countDoc?.toObject === "function" ? countDoc.toObject() : { ...(countDoc || {}) };
    const shouldHideExpected = Boolean(obj.blindCount) && !canViewExpected && obj.status !== "COMPLETED";
    obj.expectedHidden = shouldHideExpected;

    if (!includeItems) {
        delete obj.items;
        delete obj.scanLogs;
    } else if (shouldHideExpected && Array.isArray(obj.items)) {
        obj.items = obj.items.map((item) => ({
            ...item,
            expectedStock: null,
            varianceQty: null,
            varianceValue: null,
        }));
    }

    if (shouldHideExpected && obj.summary) {
        obj.summary = {
            totalItems: Number(obj.summary.totalItems) || 0,
            countedItems: Number(obj.summary.countedItems) || 0,
            uncountedItems: Number(obj.summary.uncountedItems) || 0,
            skippedItems: Number(obj.summary.skippedItems) || 0,
            matchedItems: null,
            surplusItems: null,
            shortageItems: null,
            netVarianceValue: null,
        };
    }

    return obj;
};

const matchBarcodeOnItem = (item, cleanBarcode) => {
    if (!item || !cleanBarcode) return { matched: false, matchedPack: null };
    if (normalizeBarcodeString(item.barcode) === cleanBarcode) {
        return { matched: true, matchedPack: null };
    }
    const packList = Array.isArray(item.barcodes) ? item.barcodes : [];
    const matchedPack = packList.find((b) => normalizeBarcodeString(b?.code) === cleanBarcode);
    if (matchedPack) {
        return { matched: true, matchedPack };
    }
    const ingCode = normalizeBarcodeString(item.ingredientcode);
    if (ingCode && ingCode.toLowerCase() === cleanBarcode.toLowerCase()) {
        return { matched: true, matchedPack: null };
    }
    return { matched: false, matchedPack: null };
};

const resolveConversionForScan = (item, matchedPack, requestedUnitSymbol = "") => {
    const cleanUnit = normalizeBarcodeString(requestedUnitSymbol);
    const baseUnit = normalizeBarcodeString(item?.baseunit);

    if (cleanUnit) {
        if (!baseUnit || cleanUnit.toLowerCase() === baseUnit.toLowerCase()) {
            return { scannedUnit: cleanUnit || baseUnit, conversionFactor: 1 };
        }
        const packByUnit = (Array.isArray(item?.barcodes) ? item.barcodes : []).find(
            (b) => normalizeBarcodeString(b?.unitSymbol).toLowerCase() === cleanUnit.toLowerCase()
        );
        if (packByUnit && Number(packByUnit.conversionFactor) > 0) {
            return {
                scannedUnit: normalizeBarcodeString(packByUnit.unitSymbol) || cleanUnit,
                conversionFactor: Number(packByUnit.conversionFactor),
            };
        }
        const conv = (Array.isArray(item?.conversions) ? item.conversions : []).find(
            (c) => normalizeBarcodeString(c?.unitsymbol).toLowerCase() === cleanUnit.toLowerCase()
        );
        if (conv && Number(conv.conversionfactor) > 0) {
            return {
                scannedUnit: normalizeBarcodeString(conv.unitsymbol) || cleanUnit,
                conversionFactor: Number(conv.conversionfactor),
            };
        }
    }

    if (matchedPack && Number(matchedPack.conversionFactor) > 0) {
        return {
            scannedUnit: normalizeBarcodeString(matchedPack.unitSymbol) || normalizeBarcodeString(matchedPack.label) || baseUnit,
            conversionFactor: Number(matchedPack.conversionFactor),
        };
    }

    return { scannedUnit: baseUnit, conversionFactor: 1 };
};

/**
 * Snapshots branch ingredients and creates a StockCount session document.
 */
const createStockCountSession = async ({
    owner,
    ownerDbConnection,
    branchId,
    scopeType = "FULL_BRANCH",
    categoryId = null,
    ingredientIds = [],
    blindCount = false,
    freezeMode = "LIVE_DELTA",
    status = "IN_PROGRESS",
    notes = "",
    actorName = "Admin",
    actorEmployeeId = null,
}) => {
    const {
        StockCountModel,
        InventoryItemModel,
        InventoryCategoryModel,
        BranchModel,
        FiscalYearModel,
    } = getModels(ownerDbConnection);

    const bId = Number(branchId);
    if (!Number.isFinite(bId) || bId <= 0) {
        return { statusCode: 400, message: "Valid branchid is required" };
    }

    const cleanScope = VALID_SCOPE_TYPES.includes(String(scopeType || "").toUpperCase())
        ? String(scopeType).toUpperCase()
        : "FULL_BRANCH";
    const cleanFreeze = VALID_FREEZE_MODES.includes(String(freezeMode || "").toUpperCase())
        ? String(freezeMode).toUpperCase()
        : "LIVE_DELTA";
    const initialStatus = String(status || "").toUpperCase() === "DRAFT" ? "DRAFT" : "IN_PROGRESS";

    const [branch, activeFy] = await Promise.all([
        BranchModel.findOne({ branchid: bId }).lean(),
        FiscalYearModel.findOne({ ownerid: owner.ownerid, status: { $regex: /^active$/i } }).lean(),
    ]);

    if (!branch) return { statusCode: 404, message: "Branch not found" };
    if (!activeFy) return { statusCode: 400, message: "Active fiscal year not found" };

    const ingQuery = {
        ownerid: owner.ownerid,
        status: true,
        "branchstocks.branchid": bId,
    };

    let catIdNum = null;
    let catName = "";
    if (cleanScope === "CATEGORY") {
        catIdNum = Number(categoryId);
        if (!Number.isFinite(catIdNum) || catIdNum <= 0) {
            return { statusCode: 400, message: "Category is required for CATEGORY scope" };
        }
        ingQuery.categoryid = catIdNum;
        const catDoc = await InventoryCategoryModel.findOne({ ownerid: owner.ownerid, categoryid: catIdNum }).lean();
        catName = catDoc?.categoryname || "";
    } else if (cleanScope === "CUSTOM") {
        const cleanIds = Array.isArray(ingredientIds)
            ? ingredientIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
            : [];
        if (cleanIds.length === 0) {
            return { statusCode: 400, message: "At least one ingredient must be selected for CUSTOM scope" };
        }
        ingQuery.ingredientid = { $in: cleanIds };
    }

    const rawIngredients = await InventoryItemModel.find(ingQuery).sort({ ingredientname: 1 }).lean();

    const items = [];
    for (const ing of rawIngredients) {
        const bStock = (Array.isArray(ing.branchstocks) ? ing.branchstocks : []).find(
            (bs) => Number(bs.branchid) === bId
        );
        if (!bStock) continue;

        const currentStock = roundQty(Number(bStock.currentstock) || 0);
        const lowThreshold = Number(bStock.lowstockthreshold) || 0;
        if (cleanScope === "LOW_STOCK" && currentStock > lowThreshold) {
            continue;
        }

        items.push({
            ingredientid: ing.ingredientid,
            ingredientname: ing.ingredientname || "",
            ingredientcode: ing.ingredientcode || "",
            barcode: normalizeBarcodeString(ing.barcode),
            barcodes: Array.isArray(ing.barcodes) ? ing.barcodes.map((b) => ({
                code: normalizeBarcodeString(b?.code),
                unitSymbol: normalizeBarcodeString(b?.unitSymbol || ing.baseunit),
                conversionFactor: Number(b?.conversionFactor) > 0 ? Number(b.conversionFactor) : 1,
                label: normalizeBarcodeString(b?.label),
            })) : [],
            conversions: Array.isArray(ing.conversions) ? ing.conversions.map((c) => ({
                unitname: c?.unitname || "",
                unitsymbol: c?.unitsymbol || "",
                conversionfactor: Number(c?.conversionfactor) > 0 ? Number(c.conversionfactor) : 1,
                baseunit: c?.baseunit || ing.baseunit || "",
            })) : [],
            categoryid: ing.categoryid ?? null,
            category: ing.category || "",
            baseunit: ing.baseunit || "",
            expectedStock: currentStock,
            countedStock: null,
            varianceQty: 0,
            costPerBaseUnit: roundQty(Number(bStock.costperbaseunit) || 0),
            varianceValue: 0,
            scanCount: 0,
            lastScannedAt: "",
            lastScannedBy: "",
            notes: "",
            lineStatus: "PENDING",
        });
    }

    if (items.length === 0) {
        return {
            statusCode: 400,
            message: cleanScope === "LOW_STOCK"
                ? "No low-stock ingredients found in this branch"
                : "No active ingredients found for the selected scope in this branch",
        };
    }

    const latest = await StockCountModel.findOne({ ownerid: owner.ownerid }).sort({ countid: -1 }).select("countid").lean();
    const countid = latest?.countid ? Number(latest.countid) + 1 : 1;
    const year = new Date().getFullYear();
    const countNo = `SC-${year}-${String(countid).padStart(4, "0")}`;
    const now = new Date().toISOString();

    const doc = new StockCountModel({
        ownerid: owner.ownerid,
        fiscalyearid: activeFy.fiscalyearid,
        countid,
        countNo,
        branchid: bId,
        branchname: branch.branchname || "",
        currency: branch.currency || "",
        currencysymbol: branch.currencysymbol || "",
        currencyposition: branch.currencyposition || "left",
        decimal: branch.decimal !== undefined ? Number(branch.decimal) : 2,
        thousandseparator: branch.thousandseparator || ",",
        decimalseparator: branch.decimalseparator || ".",
        scopeType: cleanScope,
        categoryid: catIdNum,
        categoryname: catName || items[0]?.category || "",
        status: initialStatus,
        postedToLedger: false,
        startedByEmployeeId: actorEmployeeId ?? null,
        startedByName: actorName,
        startedAt: now,
        notes: typeof notes === "string" ? notes.trim() : "",
        blindCount: Boolean(blindCount),
        freezeMode: cleanFreeze,
        items,
        scanLogs: [],
        createdAt: now,
        updatedAt: now,
    });

    recomputeStockCountSummary(doc);
    await doc.save();

    return { statusCode: 201, stockCount: doc };
};

/**
 * Applies one or more scan/count operations to an editable StockCount session.
 */
const applyScanOperationsToStockCount = async ({
    ownerDbConnection,
    ownerId,
    countDoc,
    operations = [],
    actorName = "Admin",
    actorEmployeeId = null,
    defaultSource = "WEB_HID",
}) => {
    if (!countDoc) return { statusCode: 404, message: "Stock count session not found" };
    if (!EDITABLE_STATUSES.includes(countDoc.status)) {
        return {
            statusCode: 400,
            message: `Stock count "${countDoc.countNo}" is ${countDoc.status} and cannot be edited`,
        };
    }
    if (!Array.isArray(operations) || operations.length === 0) {
        return { statusCode: 400, message: "At least one scan or count operation is required" };
    }

    const { InventoryItemModel } = getModels(ownerDbConnection);
    const existingClientIds = new Set(
        (Array.isArray(countDoc.scanLogs) ? countDoc.scanLogs : [])
            .map((l) => String(l?.clientScanId || "").trim())
            .filter(Boolean)
    );

    const results = [];
    const errors = [];
    const nowDefault = new Date().toISOString();

    for (let idx = 0; idx < operations.length; idx += 1) {
        const op = operations[idx] || {};
        const clientScanId = String(op.clientScanId || "").trim();
        if (clientScanId && existingClientIds.has(clientScanId)) {
            results.push({ index: idx, clientScanId, duplicate: true, skipped: true });
            continue;
        }

        const cleanBarcode = normalizeBarcodeString(op.barcode);
        const ingIdNum = op.ingredientid !== undefined && op.ingredientid !== null && op.ingredientid !== ""
            ? Number(op.ingredientid)
            : null;
        const mode = ["ADD", "SET", "SKIP", "RESET"].includes(String(op.mode || "ADD").toUpperCase())
            ? String(op.mode || "ADD").toUpperCase()
            : "ADD";

        let targetItem = null;
        let matchedPack = null;

        if (ingIdNum && Number.isFinite(ingIdNum)) {
            targetItem = (countDoc.items || []).find((it) => Number(it.ingredientid) === ingIdNum) || null;
            if (targetItem && cleanBarcode) {
                const barCheck = matchBarcodeOnItem(targetItem, cleanBarcode);
                matchedPack = barCheck.matchedPack;
            }
        }

        if (!targetItem && cleanBarcode) {
            for (const item of countDoc.items || []) {
                const barCheck = matchBarcodeOnItem(item, cleanBarcode);
                if (barCheck.matched) {
                    targetItem = item;
                    matchedPack = barCheck.matchedPack;
                    break;
                }
            }
        }

        if (!targetItem) {
            let errMessage = cleanBarcode
                ? `No ingredient found matching barcode "${cleanBarcode}" in this stock count`
                : "Ingredient is not part of this stock count session";

            if (cleanBarcode) {
                const escaped = cleanBarcode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const catalogMatch = await InventoryItemModel.findOne({
                    ownerid: Number(ownerId),
                    status: true,
                    $or: [
                        { barcode: cleanBarcode },
                        { "barcodes.code": cleanBarcode },
                        { ingredientcode: new RegExp(`^${escaped}$`, "i") },
                    ],
                }).select("ingredientid ingredientname branchstocks.branchid").lean();

                if (catalogMatch) {
                    const inBranch = (catalogMatch.branchstocks || []).some(
                        (bs) => Number(bs.branchid) === Number(countDoc.branchid)
                    );
                    errMessage = inBranch
                        ? `Barcode "${cleanBarcode}" belongs to "${catalogMatch.ingredientname}", which is not included in this stock count session.`
                        : `"${catalogMatch.ingredientname}" (${cleanBarcode}) is not assigned to ${countDoc.branchname}.`;
                }
            }

            if (operations.length === 1) {
                return { statusCode: 404, message: errMessage };
            }
            errors.push({ index: idx, clientScanId, barcode: cleanBarcode, message: errMessage });
            continue;
        }

        const scannedAt = String(op.scannedAt || nowDefault);
        const opActor = String(op.employeeName || actorName || "Admin").trim();
        const opSource = ["WEB_HID", "MOBILE_CAMERA", "MANUAL"].includes(String(op.source || "").toUpperCase())
            ? String(op.source).toUpperCase()
            : defaultSource;

        if (op.notes !== undefined && typeof op.notes === "string") {
            targetItem.notes = op.notes.trim();
        }

        if (mode === "SKIP") {
            targetItem.lineStatus = "SKIPPED";
            targetItem.countedStock = null;
            targetItem.lastScannedAt = scannedAt;
            targetItem.lastScannedBy = opActor;
            countDoc.scanLogs.push({
                clientScanId,
                barcode: cleanBarcode,
                ingredientid: targetItem.ingredientid,
                ingredientname: targetItem.ingredientname,
                scannedQtyInUnit: 0,
                scannedUnit: targetItem.baseunit,
                conversionFactor: 1,
                baseQtyAdded: 0,
                mode: "SKIP",
                employeeName: opActor,
                employeeId: actorEmployeeId ?? null,
                source: opSource,
                scannedAt,
            });
            if (clientScanId) existingClientIds.add(clientScanId);
            results.push({
                index: idx,
                clientScanId,
                ingredientid: targetItem.ingredientid,
                ingredientname: targetItem.ingredientname,
                lineStatus: targetItem.lineStatus,
                countedStock: targetItem.countedStock,
            });
            continue;
        }

        if (mode === "RESET") {
            targetItem.lineStatus = "PENDING";
            targetItem.countedStock = null;
            targetItem.scanCount = 0;
            targetItem.lastScannedAt = "";
            targetItem.lastScannedBy = "";
            countDoc.scanLogs.push({
                clientScanId,
                barcode: cleanBarcode,
                ingredientid: targetItem.ingredientid,
                ingredientname: targetItem.ingredientname,
                scannedQtyInUnit: 0,
                scannedUnit: targetItem.baseunit,
                conversionFactor: 1,
                baseQtyAdded: 0,
                mode: "RESET",
                employeeName: opActor,
                employeeId: actorEmployeeId ?? null,
                source: opSource,
                scannedAt,
            });
            if (clientScanId) existingClientIds.add(clientScanId);
            results.push({
                index: idx,
                clientScanId,
                ingredientid: targetItem.ingredientid,
                ingredientname: targetItem.ingredientname,
                lineStatus: targetItem.lineStatus,
                countedStock: targetItem.countedStock,
            });
            continue;
        }

        const rawQty = op.qty !== undefined && op.qty !== null && op.qty !== "" ? Number(op.qty) : 1;
        if (!Number.isFinite(rawQty) || rawQty < 0) {
            const msg = "Quantity must be a valid non-negative number";
            if (operations.length === 1) return { statusCode: 400, message: msg };
            errors.push({ index: idx, clientScanId, barcode: cleanBarcode, message: msg });
            continue;
        }

        const { scannedUnit, conversionFactor } = resolveConversionForScan(targetItem, matchedPack, op.unitSymbol);
        const baseDelta = roundQty(rawQty * conversionFactor);

        if (mode === "SET") {
            targetItem.countedStock = baseDelta;
        } else {
            const existing = targetItem.countedStock !== null && targetItem.countedStock !== undefined
                ? Number(targetItem.countedStock)
                : 0;
            targetItem.countedStock = roundQty(Math.max(0, existing + baseDelta));
        }

        targetItem.lineStatus = "COUNTED";
        targetItem.scanCount = (Number(targetItem.scanCount) || 0) + 1;
        targetItem.lastScannedAt = scannedAt;
        targetItem.lastScannedBy = opActor;

        countDoc.scanLogs.push({
            clientScanId,
            barcode: cleanBarcode,
            ingredientid: targetItem.ingredientid,
            ingredientname: targetItem.ingredientname,
            scannedQtyInUnit: roundQty(rawQty),
            scannedUnit,
            conversionFactor,
            baseQtyAdded: baseDelta,
            mode,
            employeeName: opActor,
            employeeId: actorEmployeeId ?? null,
            source: opSource,
            scannedAt,
        });
        if (clientScanId) existingClientIds.add(clientScanId);

        results.push({
            index: idx,
            clientScanId,
            ingredientid: targetItem.ingredientid,
            ingredientname: targetItem.ingredientname,
            baseunit: targetItem.baseunit,
            scannedUnit,
            conversionFactor,
            matchedPackLabel: matchedPack?.label || "",
            baseQtyAdded: baseDelta,
            countedStock: targetItem.countedStock,
            lineStatus: targetItem.lineStatus,
        });
    }

    recomputeStockCountSummary(countDoc);
    if (countDoc.status === "DRAFT") {
        countDoc.status = "IN_PROGRESS";
    }
    countDoc.updatedAt = new Date().toISOString();
    await countDoc.save();

    return {
        statusCode: 200,
        stockCount: countDoc,
        results,
        errors,
    };
};

/**
 * Transitions an active StockCount session to PENDING_APPROVAL and notifies Owner.
 */
const submitStockCountSession = async ({
    owner,
    adminDb,
    countDoc,
    actorName = "Admin",
    actorEmployeeId = null,
    notes,
}) => {
    if (!countDoc) return { statusCode: 404, message: "Stock count session not found" };
    if (!EDITABLE_STATUSES.includes(countDoc.status)) {
        return {
            statusCode: 400,
            message: `Stock count "${countDoc.countNo}" cannot be submitted from status ${countDoc.status}`,
        };
    }

    recomputeStockCountSummary(countDoc);
    if ((countDoc.summary?.countedItems || 0) < 1) {
        return {
            statusCode: 400,
            message: "Count at least one item before submitting for approval",
        };
    }

    const now = new Date().toISOString();
    if (typeof notes === "string" && notes.trim()) {
        countDoc.notes = notes.trim();
    }
    countDoc.status = "PENDING_APPROVAL";
    countDoc.submittedByEmployeeId = actorEmployeeId ?? null;
    countDoc.submittedByName = actorName;
    countDoc.submittedAt = now;
    countDoc.updatedAt = now;
    await countDoc.save();

    try {
        await notifyOwnerOnStockCountEvent({
            owner,
            stockCount: countDoc,
            eventType: "SUBMITTED",
            actorName,
            adminDb,
            waitForPush: false,
        });
    } catch (err) {
        console.warn("[StockCount] Notification error on submit:", err?.message || err);
    }

    return { statusCode: 200, stockCount: countDoc };
};

/**
 * Atomically approves & posts variances for a StockCount session to StockAdjustment & StockLedger.
 */
const approveAndPostStockCountSession = async ({
    owner,
    adminDb,
    ownerDbConnection,
    countQuery,
    actorName = "Admin",
    notes,
}) => {
    const {
        StockCountModel,
        StockAdjustmentModel,
        StockLedgerModel,
        InventoryItemModel,
        FiscalYearModel,
    } = getModels(ownerDbConnection);

    const lockedDoc = await StockCountModel.findOneAndUpdate(
        {
            ...countQuery,
            postedToLedger: { $ne: true },
            status: { $in: ["DRAFT", "IN_PROGRESS", "PENDING_APPROVAL"] },
        },
        { $set: { postedToLedger: true } },
        { new: true }
    );

    if (!lockedDoc) {
        const existing = await StockCountModel.findOne(countQuery).select("status countNo postedToLedger").lean();
        if (!existing) {
            return { statusCode: 404, message: "Stock count session not found" };
        }
        return {
            statusCode: 409,
            message: `Stock count "${existing.countNo}" is already ${existing.status === "COMPLETED" ? "posted and completed" : existing.status}`,
        };
    }

    const releaseLock = async () => {
        await StockCountModel.updateOne(
            { _id: lockedDoc._id, status: { $ne: "COMPLETED" } },
            { $set: { postedToLedger: false } }
        ).catch(() => {});
    };

    try {
        const activeFy = await FiscalYearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i },
        }).lean();

        if (!activeFy) {
            await releaseLock();
            return { statusCode: 400, message: "Active fiscal year not found" };
        }

        const now = new Date().toISOString();
        const maxAdj = await StockAdjustmentModel.findOne({ ownerid: owner.ownerid })
            .sort({ adjustmentid: -1 })
            .select("adjustmentid")
            .lean();
        let nextAdjustmentId = maxAdj?.adjustmentid ? Number(maxAdj.adjustmentid) + 1 : 1;

        let postedAdjustmentsCount = 0;

        for (const line of lockedDoc.items || []) {
            if (line.lineStatus !== "COUNTED" || line.countedStock === null || line.countedStock === undefined) {
                continue;
            }

            const invItem = await InventoryItemModel.findOne({
                ownerid: owner.ownerid,
                ingredientid: Number(line.ingredientid),
                "branchstocks.branchid": Number(lockedDoc.branchid),
            });
            if (!invItem) continue;

            const bStock = (invItem.branchstocks || []).find(
                (bs) => Number(bs.branchid) === Number(lockedDoc.branchid)
            );
            const liveStock = roundQty(Number(bStock?.currentstock) || 0);
            const countedQty = roundQty(Number(line.countedStock) || 0);
            const expectedSnapshot = roundQty(Number(line.expectedStock) || 0);

            let qtyChange = 0;
            let newBalance = liveStock;
            if (lockedDoc.freezeMode === "SNAPSHOT") {
                newBalance = countedQty;
                qtyChange = roundQty(newBalance - liveStock);
            } else {
                qtyChange = roundQty(countedQty - expectedSnapshot);
                newBalance = roundQty(liveStock + qtyChange);
            }

            line.varianceQty = Math.abs(qtyChange) < 0.0001 ? 0 : qtyChange;
            line.varianceValue = roundMoney(line.varianceQty * (Number(line.costPerBaseUnit) || 0));

            if (Math.abs(qtyChange) < 0.0001) {
                continue;
            }

            await InventoryItemModel.updateOne(
                {
                    ownerid: owner.ownerid,
                    ingredientid: Number(line.ingredientid),
                    "branchstocks.branchid": Number(lockedDoc.branchid),
                },
                {
                    $set: {
                        "branchstocks.$.currentstock": newBalance,
                        updatedAt: now,
                    },
                }
            );

            const isAddition = qtyChange > 0;
            const adjustmenttype = isAddition ? "COUNT_CORRECTION_ADD" : "COUNT_CORRECTION_SUB";
            const reasonText = `Stock Count ${lockedDoc.countNo}${line.notes ? ` - ${line.notes}` : ""}`;

            await StockAdjustmentModel.create({
                ownerid: owner.ownerid,
                fiscalyearid: activeFy.fiscalyearid,
                adjustmentid: nextAdjustmentId++,
                branchid: Number(lockedDoc.branchid),
                branchname: lockedDoc.branchname,
                ingredientid: Number(line.ingredientid),
                ingredientname: line.ingredientname || invItem.ingredientname,
                adjustmenttype,
                quantity: Math.abs(qtyChange),
                baseunit: line.baseunit || invItem.baseunit,
                reason: reasonText,
                adjustedby: actorName,
                createdAt: now,
            });

            await StockLedgerModel.create({
                ownerid: owner.ownerid,
                fiscalyearid: activeFy.fiscalyearid,
                branchid: Number(lockedDoc.branchid),
                ingredientid: Number(line.ingredientid),
                ingredientname: line.ingredientname || invItem.ingredientname,
                transactiontype: "ADJUSTMENT",
                quantitychange: qtyChange,
                balanceafter: newBalance,
                baseunit: line.baseunit || invItem.baseunit,
                referenceno: lockedDoc.countNo,
                reason: reasonText,
                createdat: now,
            });

            postedAdjustmentsCount += 1;

            if (qtyChange < 0) {
                try {
                    await notifyOwnerOnInventoryStockAlert({
                        owner,
                        ingredient: invItem,
                        branchId: Number(lockedDoc.branchid),
                        branchName: lockedDoc.branchname,
                        previousStock: liveStock,
                        currentStock: newBalance,
                        lowStockThreshold: bStock?.lowstockthreshold ?? 0,
                        baseUnit: line.baseunit || invItem.baseunit,
                        adminDb,
                    });
                } catch (alertErr) {
                    console.warn("[StockCount] Low-stock alert error:", alertErr?.message || alertErr);
                }
            }
        }

        if (typeof notes === "string" && notes.trim()) {
            lockedDoc.notes = notes.trim();
        }
        recomputeStockCountSummary(lockedDoc);
        lockedDoc.status = "COMPLETED";
        lockedDoc.approvedByName = actorName;
        lockedDoc.approvedAt = now;
        lockedDoc.updatedAt = now;
        await lockedDoc.save();

        try {
            await notifyOwnerOnStockCountEvent({
                owner,
                stockCount: lockedDoc,
                eventType: "COMPLETED",
                actorName,
                adminDb,
                waitForPush: false,
            });
        } catch (err) {
            console.warn("[StockCount] Completion notification error:", err?.message || err);
        }

        return {
            statusCode: 200,
            stockCount: lockedDoc,
            postedAdjustmentsCount,
        };
    } catch (error) {
        await releaseLock();
        throw error;
    }
};

module.exports = {
    EDITABLE_STATUSES,
    roundQty,
    roundMoney,
    getActorNameFromReq,
    buildStockCountQuery,
    getModels,
    recomputeStockCountSummary,
    sanitizeStockCountForViewer,
    createStockCountSession,
    applyScanOperationsToStockCount,
    submitStockCountSession,
    approveAndPostStockCountSession,
};
