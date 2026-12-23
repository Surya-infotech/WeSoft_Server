const mongoose = require("mongoose");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Recipe = require("../../../models/Owner/Inventory/recipe-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getManagerActiveBranchIds } = require("../Main/branch-controller");
const { notifyOwnerOnInventoryStockAlert } = require("../../../utils/fcmNotificationService");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { normalizeBarcodeString } = require("../../../utils/barcodeLookupHelper");
const {
    parseIngredientBarcodes,
    validateOwnerIngredientBarcodeUniqueness,
    buildBarcodeLabelsData,
} = require("../../../utils/ingredientBarcodeHelper");

const normalizeIngredient = (item) => {
    const obj = item.toObject ? item.toObject() : { ...item };
    const id = obj.ingredientid;
    const name = obj.ingredientname || "";
    const code = obj.ingredientcode || "";

    obj.ingredientid = id;
    obj.ingredientname = name;
    obj.ingredientcode = code;
    obj.barcode = obj.barcode || "";
    obj.barcodes = Array.isArray(obj.barcodes) ? obj.barcodes : [];
    obj.conversions = Array.isArray(obj.conversions) ? obj.conversions : [];
    obj.branchcount = Array.isArray(obj.branchstocks) ? obj.branchstocks.filter(b => b.branchid != null && b.branchid !== "").length : 0;
    return obj;
};

const buildIngredientQuery = (ownerId, idParam) => {
    const isObjectId = mongoose.Types.ObjectId.isValid(idParam);
    const numId = Number(idParam);
    const conditions = [];
    if (isObjectId) conditions.push({ _id: idParam });
    if (!isNaN(numId)) conditions.push({ ingredientid: numId });
    if (conditions.length === 0) conditions.push({ _id: idParam });
    return { ownerid: ownerId, $or: conditions };
};

const get_ingredients = async (req, res) => {
    try {
        const { selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        let query = { ownerid: owner.ownerid };
        const bId = parseInt(selectedBranch);
        if (!isNaN(bId)) {
            if (managerBranchIds !== null && !managerBranchIds.includes(bId)) {
                return res.status(200).json([]);
            }
            query.$or = [
                { branchid: bId },
                { branchid: String(selectedBranch) },
                { "branchstocks.branchid": bId },
                { "branchstocks.branchid": String(selectedBranch) }
            ];
        } else if (managerBranchIds !== null) {
            query["branchstocks.branchid"] = { $in: managerBranchIds };
        }

        const transformFn = item => {
            const obj = normalizeIngredient(item);
            if (managerBranchIds !== null) {
                obj.branchstocks = (obj.branchstocks || []).filter(b => managerBranchIds.includes(Number(b.branchid)));
                obj.branchcount = obj.branchstocks.length;
            } else {
                obj.branchcount = (obj.branchstocks || []).filter(b => b.branchid != null && b.branchid !== "").length;
            }
            if (!isNaN(bId)) {
                const bStock = (obj.branchstocks || []).find(b => Number(b.branchid) === bId || String(b.branchid) === String(selectedBranch));
                obj.currentBranchStock = bStock ? Number(bStock.currentstock) || 0 : 0;
                obj.lowstockthreshold = bStock ? Number(bStock.lowstockthreshold) || 0 : 0;
                obj.isLowStock = obj.currentBranchStock <= obj.lowstockthreshold;
                obj.costperbaseunit = bStock ? Number(bStock.costperbaseunit) || 0 : 0;
            }
            return obj;
        };

        const result = await paginateQuery(IngredientModel, req.query, {
            baseFilter: query,
            searchFields: ["ingredientname", "itemname", "ingredientcode", "itemcode", "barcode", "barcodes.code", "categoryname", "baseunit"],
            defaultSort: { updatedAt: -1 },
            transform: transformFn
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching ingredients:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_ingredients_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { branchId } = req.query;
        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        let query = { ownerid: owner.ownerid, status: true };
        const bId = parseInt(branchId);
        if (!isNaN(bId)) {
            if (managerBranchIds !== null && !managerBranchIds.includes(bId)) {
                return res.status(200).json([]);
            }
            query.$or = [
                { branchid: bId },
                { branchid: String(branchId) },
                { "branchstocks.branchid": bId },
                { "branchstocks.branchid": String(branchId) }
            ];
        } else if (managerBranchIds !== null) {
            query["branchstocks.branchid"] = { $in: managerBranchIds };
        }

        const items = await IngredientModel.find(query).sort({ ingredientname: 1 });

        const normalized = items.map(item => {
            const obj = normalizeIngredient(item);
            if (managerBranchIds !== null) {
                obj.branchstocks = (obj.branchstocks || []).filter(b => managerBranchIds.includes(Number(b.branchid)));
                obj.branchcount = obj.branchstocks.length;
            } else {
                obj.branchcount = (obj.branchstocks || []).filter(b => b.branchid != null && b.branchid !== "").length;
            }
            if (!isNaN(bId)) {
                const bStock = (obj.branchstocks || []).find(b => Number(b.branchid) === bId || String(b.branchid) === String(branchId));
                obj.currentBranchStock = bStock ? Number(bStock.currentstock) || 0 : 0;
                obj.lowstockthreshold = bStock ? Number(bStock.lowstockthreshold) || 0 : 0;
                obj.isLowStock = obj.currentBranchStock <= obj.lowstockthreshold;
            }
            return obj;
        });

        return res.status(200).json(normalized);
    } catch (error) {
        console.error("Error fetching active ingredients:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_ingredient = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const { categoryid, category, unitid, ingredientname, ingredientcode, barcode, barcodes, baseunit, branchstocks, conversions } = req.body;

        if (!ingredientname || !category || !baseunit) {
            return res.status(400).json({ message: "Ingredient name, category, and base unit are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");

        const parsedBarcodes = parseIngredientBarcodes(barcodes, baseunit);
        const barcodeValidation = await validateOwnerIngredientBarcodeUniqueness({
            IngredientModel,
            ownerId: owner.ownerid,
            barcode: normalizeBarcodeString(barcode),
            barcodes: parsedBarcodes,
        });
        if (!barcodeValidation.valid) {
            return res.status(barcodeValidation.statusCode).json({
                message: barcodeValidation.message,
                conflictingIngredientId: barcodeValidation.conflictingIngredientId,
                conflictingIngredientName: barcodeValidation.conflictingIngredientName,
            });
        }

        const branchList = await BranchModel.find({ ownerid: owner.ownerid });
        const branchMap = new Map((branchList || []).map(b => [Number(b.branchid), b]));

        let configuredStocks = [];
        if (Array.isArray(branchstocks) && branchstocks.length > 0) {
            configuredStocks = branchstocks.map(b => {
                const bInfo = branchMap.get(Number(b.branchid)) || {};
                return {
                    branchid: Number(b.branchid),
                    businessid: b.businessid ? Number(b.businessid) : (bInfo.businessid ? Number(bInfo.businessid) : undefined),
                    branchname: b.branchname || bInfo.branchname || "",
                    businessname: b.businessname || bInfo.businessname || "",
                    currency: b.currency || bInfo.currency || "",
                    currencysymbol: b.currencysymbol || bInfo.currencysymbol || "",
                    currencyposition: b.currencyposition || bInfo.currencyposition || "",
                    decimal: b.decimal !== undefined && b.decimal !== null && b.decimal !== "" ? Number(b.decimal) : (bInfo.decimal !== undefined ? Number(bInfo.decimal) : undefined),
                    thousandseparator: b.thousandseparator || bInfo.thousandseparator || "",
                    decimalseparator: b.decimalseparator || bInfo.decimalseparator || "",
                    currentstock: Number(b.currentstock) || 0,
                    lowstockthreshold: b.lowstockthreshold !== undefined && b.lowstockthreshold !== null && b.lowstockthreshold !== "" ? Number(b.lowstockthreshold) : 100,
                    costperbaseunit: Number(b.costperbaseunit) || 0
                };
            });
        }

        let configuredConversions = [];
        if (Array.isArray(conversions) && conversions.length > 0) {
            configuredConversions = conversions
                .filter(c => c && c.unitname && c.unitsymbol && Number(c.conversionfactor) > 0)
                .map(c => ({
                    unitname: String(c.unitname).trim(),
                    unitsymbol: String(c.unitsymbol).trim(),
                    conversionfactor: Number(c.conversionfactor),
                    baseunit: String(c.baseunit || baseunit).trim()
                }));
        }

        if (configuredConversions.length === 0) {
            return res.status(400).json({ message: "At least one unit conversion detail is required" });
        }

        const maxIngredientId = await IngredientModel.findOne().sort({ ingredientid: -1 });
        const ingredientId = maxIngredientId ? parseInt(maxIngredientId.ingredientid) + 1 : 1;
        const now = new Date().toISOString();

        const newItem = new IngredientModel({
            ownerid: owner.ownerid,
            ingredientid: ingredientId,
            ingredientname,
            ingredientcode,
            barcode: barcodeValidation.barcode,
            barcodes: barcodeValidation.barcodes,
            categoryid,
            category,
            unitid,
            baseunit,
            branchstocks: configuredStocks,
            conversions: configuredConversions,
            status: true,
            createdAt: now,
            updatedAt: now
        });

        await newItem.save();
        return res.status(201).json({ message: "Ingredient added successfully", item: normalizeIngredient(newItem) });
    } catch (error) {
        console.error("Error adding ingredient:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_ingredient = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        const item = await IngredientModel.findOne(buildIngredientQuery(owner.ownerid, req.params.ingredientId));
        if (!item) return res.status(404).json({ message: "Ingredient not found" });

        return res.status(200).json(normalizeIngredient(item));
    } catch (error) {
        console.error("Error fetching ingredient:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_ingredient = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { categoryid, category, unitid, baseunit, branchstocks, conversions, status, ingredientname, ingredientcode, barcode, barcodes } = req.body;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        const item = await IngredientModel.findOne(buildIngredientQuery(owner.ownerid, req.params.ingredientId));
        if (!item) return res.status(404).json({ message: "Ingredient not found" });

        const hasBarcodeUpdate = barcode !== undefined || barcodes !== undefined;
        if (hasBarcodeUpdate) {
            const nextPrimary = barcode !== undefined ? normalizeBarcodeString(barcode) : normalizeBarcodeString(item.barcode);
            const nextPackBarcodes = barcodes !== undefined
                ? parseIngredientBarcodes(barcodes, baseunit || item.baseunit)
                : (Array.isArray(item.barcodes) ? item.barcodes : []);
            const barcodeValidation = await validateOwnerIngredientBarcodeUniqueness({
                IngredientModel,
                ownerId: owner.ownerid,
                barcode: nextPrimary,
                barcodes: nextPackBarcodes,
                excludeIngredientId: item._id,
            });
            if (!barcodeValidation.valid) {
                return res.status(barcodeValidation.statusCode).json({
                    message: barcodeValidation.message,
                    conflictingIngredientId: barcodeValidation.conflictingIngredientId,
                    conflictingIngredientName: barcodeValidation.conflictingIngredientName,
                });
            }
            item.barcode = barcodeValidation.barcode;
            item.barcodes = barcodeValidation.barcodes;
        }

        const previousBranchStocks = new Map(
            (Array.isArray(item.branchstocks) ? item.branchstocks : []).map(bs => [
                Number(bs.branchid),
                {
                    currentstock: Number(bs.currentstock) || 0,
                    lowstockthreshold: Number(bs.lowstockthreshold) || 0,
                }
            ])
        );

        if (ingredientname && ingredientname.trim()) {
            const duplicate = await IngredientModel.findOne({
                ownerid: owner.ownerid,
                _id: { $ne: item._id },
                ingredientname: { $regex: new RegExp(`^${ingredientname.trim()}$`, "i") }
            });
            if (duplicate) return res.status(400).json({ message: "Ingredient name already exists" });
            item.ingredientname = ingredientname.trim();
        }

        if (ingredientcode !== undefined) item.ingredientcode = ingredientcode.trim();
        if (categoryid !== undefined) item.categoryid = categoryid;
        if (category !== undefined) item.category = category;
        if (unitid !== undefined) item.unitid = unitid;
        if (baseunit !== undefined) item.baseunit = baseunit;
        if (status !== undefined) item.status = Boolean(status);

        if (Array.isArray(branchstocks)) {
            const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
            const branchList = await BranchModel.find({ ownerid: owner.ownerid });
            const branchMap = new Map((branchList || []).map(b => [Number(b.branchid), b]));

            item.branchstocks = branchstocks.map(bs => {
                const bInfo = branchMap.get(Number(bs.branchid)) || {};
                return {
                    branchid: Number(bs.branchid),
                    businessid: bs.businessid ? Number(bs.businessid) : (bInfo.businessid ? Number(bInfo.businessid) : undefined),
                    branchname: bs.branchname || bInfo.branchname || "",
                    businessname: bs.businessname || bInfo.businessname || "",
                    currency: bs.currency || bInfo.currency || "",
                    currencysymbol: bs.currencysymbol || bInfo.currencysymbol || "",
                    currencyposition: bs.currencyposition || bInfo.currencyposition || "",
                    decimal: bs.decimal !== undefined && bs.decimal !== null && bs.decimal !== "" ? Number(bs.decimal) : (bInfo.decimal !== undefined ? Number(bInfo.decimal) : undefined),
                    thousandseparator: bs.thousandseparator || bInfo.thousandseparator || "",
                    decimalseparator: bs.decimalseparator || bInfo.decimalseparator || "",
                    currentstock: Number(bs.currentstock) || 0,
                    lowstockthreshold: bs.lowstockthreshold !== undefined && bs.lowstockthreshold !== null && bs.lowstockthreshold !== "" ? Number(bs.lowstockthreshold) : 100,
                    costperbaseunit: Number(bs.costperbaseunit) || 0
                };
            });
        }

        if (conversions !== undefined && Array.isArray(conversions)) {
            const configuredConversions = conversions
                .filter(c => c && c.unitname && c.unitsymbol && Number(c.conversionfactor) > 0)
                .map(c => ({
                    unitname: String(c.unitname).trim(),
                    unitsymbol: String(c.unitsymbol).trim(),
                    conversionfactor: Number(c.conversionfactor),
                    baseunit: String(c.baseunit || item.baseunit || baseunit).trim()
                }));

            if (configuredConversions.length === 0) {
                return res.status(400).json({ message: "At least one unit conversion detail is required" });
            }
            item.conversions = configuredConversions;
        }

        item.updatedAt = new Date().toISOString();
        await item.save();

        if (Array.isArray(branchstocks) && item.status !== false) {
            for (const bs of item.branchstocks) {
                const prev = previousBranchStocks.get(Number(bs.branchid));
                try {
                    await notifyOwnerOnInventoryStockAlert({
                        owner,
                        ingredient: item,
                        branchId: Number(bs.branchid),
                        branchName: bs.branchname || "",
                        previousStock: prev ? prev.currentstock : null,
                        currentStock: Number(bs.currentstock) || 0,
                        previousLowStockThreshold: prev ? prev.lowstockthreshold : null,
                        lowStockThreshold: Number(bs.lowstockthreshold) || 0,
                        baseUnit: item.baseunit || "",
                        adminDb: req.db,
                    });
                } catch (notifyErr) {
                    console.error("[Inventory Notification] Error notifying owner on ingredient update:", notifyErr.message || notifyErr);
                }
            }
        }

        // Cascade updated ingredient details to RecipeModel
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const ingredientIdNum = Number(item.ingredientid);

        if (ingredientIdNum) {
            await RecipeModel.updateMany(
                {
                    ownerid: owner.ownerid,
                    "ingredients.ingredientid": ingredientIdNum
                },
                {
                    $set: {
                        "ingredients.$[elem].ingredientname": item.ingredientname,
                        "ingredients.$[elem].baseunit": item.baseunit,
                        updatedAt: new Date().toISOString()
                    }
                },
                {
                    arrayFilters: [{ "elem.ingredientid": ingredientIdNum }]
                }
            );

            await RecipeModel.updateMany(
                {
                    ownerid: owner.ownerid,
                    "addonrecipes.ingredients.ingredientid": ingredientIdNum
                },
                {
                    $set: {
                        "addonrecipes.$[ar].ingredients.$[elem].ingredientname": item.ingredientname,
                        "addonrecipes.$[ar].ingredients.$[elem].baseunit": item.baseunit,
                        updatedAt: new Date().toISOString()
                    }
                },
                {
                    arrayFilters: [
                        { "ar.ingredients": { $exists: true } },
                        { "elem.ingredientid": ingredientIdNum }
                    ]
                }
            );
        }

        return res.status(200).json({ message: "Ingredient updated successfully", item: normalizeIngredient(item) });
    } catch (error) {
        console.error("Error updating ingredient:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_ingredient_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        const item = await IngredientModel.findOne(buildIngredientQuery(owner.ownerid, req.params.ingredientId));
        if (!item) return res.status(404).json({ message: "Ingredient not found" });

        const nextStatus = Boolean(req.body.status);
        if (nextStatus) {
            const barcodeValidation = await validateOwnerIngredientBarcodeUniqueness({
                IngredientModel,
                ownerId: owner.ownerid,
                barcode: normalizeBarcodeString(item.barcode),
                barcodes: Array.isArray(item.barcodes) ? item.barcodes : [],
                excludeIngredientId: item._id,
            });
            if (!barcodeValidation.valid) {
                return res.status(barcodeValidation.statusCode).json({
                    message: barcodeValidation.message,
                    conflictingIngredientId: barcodeValidation.conflictingIngredientId,
                    conflictingIngredientName: barcodeValidation.conflictingIngredientName,
                });
            }
        }

        item.status = nextStatus;
        item.updatedAt = new Date().toISOString();
        await item.save();

        return res.status(200).json({ message: "Ingredient status updated", item: normalizeIngredient(item) });
    } catch (error) {
        console.error("Error updating ingredient status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_ingredient = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");

        const item = await IngredientModel.findOne(buildIngredientQuery(owner.ownerid, req.params.ingredientId));
        if (!item) return res.status(404).json({ message: "Ingredient not found" });

        const ingredientIdNum = Number(item.ingredientid);

        await IngredientModel.deleteOne({ _id: item._id });

        // Clean up deleted ingredient from RecipeModel
        const RecipeModel = ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        if (ingredientIdNum) {
            await RecipeModel.updateMany(
                {
                    ownerid: owner.ownerid,
                    "ingredients.ingredientid": ingredientIdNum
                },
                {
                    $pull: {
                        ingredients: { ingredientid: ingredientIdNum }
                    },
                    $set: {
                        updatedAt: new Date().toISOString()
                    }
                }
            );

            await RecipeModel.updateMany(
                {
                    ownerid: owner.ownerid,
                    "addonrecipes.ingredients.ingredientid": ingredientIdNum
                },
                {
                    $pull: {
                        "addonrecipes.$[].ingredients": { ingredientid: ingredientIdNum }
                    },
                    $set: {
                        updatedAt: new Date().toISOString()
                    }
                }
            );
        }

        return res.status(200).json({ message: "Ingredient deleted successfully" });
    } catch (error) {
        console.error("Error deleting ingredient:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const build_barcode_labels = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await buildBarcodeLabelsData({
            ownerDbConnection,
            ownerId: owner.ownerid,
            owner,
            ...(req.body || {}),
        });

        if (result.error) {
            return res.status(result.statusCode || 400).json({ message: result.message });
        }

        return res.status(200).json({
            sourceType: result.sourceType,
            totalLabels: result.totalLabels,
            labels: result.labels,
        });
    } catch (error) {
        console.error("Error building barcode labels:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_ingredients,
    get_ingredients_statustrue,
    add_ingredient,
    edit_ingredient,
    update_ingredient,
    update_ingredient_status,
    delete_ingredient,
    build_barcode_labels
};