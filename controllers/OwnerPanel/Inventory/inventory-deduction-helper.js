const mongoose = require("mongoose");
const Recipe = require("../../../models/Owner/Inventory/recipe-model");
const InventoryItem = require("../../../models/Owner/Inventory/ingredient-model");
const StockLedger = require("../../../models/Owner/Inventory/stockledger-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Order = require("../../../models/Owner/Home/Order-model");
const { parseFiscalBoundaryUtc } = require("../../../utils/parseFiscalBoundaryUtc");
const { notifyOwnerOnInventoryStockAlert } = require("../../../utils/fcmNotificationService");
const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");

const escapeRegex = (str) => String(str || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getAdminConnection = async (passedAdminDb = null) => resolveAdminConnection(passedAdminDb);

const getModel = (conn, name, schema, collection) => {
    if (conn.models && conn.models[name]) {
        return conn.models[name];
    }
    return collection ? conn.model(name, schema, collection) : conn.model(name, schema);
};

/**
 * Checks whether the owner account currently has the "inventory" module enabled in their active subscription.
 * @param {number|string} ownerid - Numeric ownerid or MongoDB _id
 * @param {object|null} passedAdminDb - Optional active admin db connection
 * @returns {Promise<boolean>}
 */
const isInventoryModuleEnabled = async (ownerid, passedAdminDb = null) => {
    try {
        let adminDb = passedAdminDb;
        if (!adminDb || adminDb.readyState !== 1) {
            adminDb = await getAdminConnection();
        }

        const OwnerModel = Owner(adminDb);
        const SubscriptionHistoryModel = SubscriptionHistory(adminDb);

        let numericOwnerId = null;
        if (typeof ownerid === "number") {
            numericOwnerId = ownerid;
        } else if (typeof ownerid === "string") {
            if (/^\d+$/.test(ownerid.trim())) {
                numericOwnerId = Number(ownerid.trim());
            } else if (mongoose.Types.ObjectId.isValid(ownerid)) {
                const ownerDoc = await OwnerModel.findOne({ _id: ownerid }).select("ownerid").lean();
                if (ownerDoc && ownerDoc.ownerid != null) {
                    numericOwnerId = Number(ownerDoc.ownerid);
                }
            }
        }

        if (!numericOwnerId) {
            console.warn(`[Inventory] Could not resolve numeric ownerid for:`, ownerid);
            return false;
        }

        // Query active subscription for this owner
        const activeSub = await SubscriptionHistoryModel.findOne({
            ownerid: numericOwnerId,
            status: /^active$/i
        }).sort({ purchasedAt: -1, createdAt: -1 }).lean();

        if (!activeSub) {
            console.log(`[Inventory] No active subscription found for ownerid ${numericOwnerId}`);
            return false;
        }

        // 1. Direct subscription modules
        if (activeSub.modules && activeSub.modules.inventory === true) {
            return true;
        }

        // 2. Plan modules fallback
        if (activeSub.plan && activeSub.plan.modules && activeSub.plan.modules.inventory === true) {
            return true;
        }

        // 3. Module add-ons attached to subscription
        if (Array.isArray(activeSub.addons)) {
            const hasAddonInventory = activeSub.addons.some(a =>
                (a.addontype === "module" || !a.addontype) &&
                a.modules && a.modules.inventory === true
            );
            if (hasAddonInventory) {
                return true;
            }
        }
        return false;
    } catch (err) {
        console.error("[Inventory] Error checking subscription inventory module:", err);
        return false;
    }
};

/**
 * Finds recipe for a menu item using itemid, MenuItem _id, or item name.
 */
const findRecipeForItem = async (RecipeModel, ItemModel, ownerIdNum, kotItem) => {
    let recipe = null;
    let itemid = kotItem.itemid != null && !isNaN(Number(kotItem.itemid))
        ? Number(kotItem.itemid)
        : (kotItem.itemId != null && !isNaN(Number(kotItem.itemId))
            ? Number(kotItem.itemId)
            : (kotItem.id != null && !isNaN(Number(kotItem.id)) ? Number(kotItem.id) : null));

    if (itemid && !isNaN(itemid)) {
        recipe = await RecipeModel.findOne({ ownerid: ownerIdNum, itemid, status: { $ne: false } }).lean();
    }

    if (!recipe && kotItem._id) {
        try {
            const menuItem = await ItemModel.findOne({ _id: kotItem._id }).select("itemid itemname").lean();
            if (menuItem && menuItem.itemid) {
                itemid = Number(menuItem.itemid);
                recipe = await RecipeModel.findOne({ ownerid: ownerIdNum, itemid, status: { $ne: false } }).lean();
            }
        } catch {
            // ignore invalid ObjectId format
        }
    }

    if (!recipe && (kotItem.itemId || kotItem.id)) {
        try {
            const rawId = kotItem.itemId || kotItem.id;
            if (mongoose.Types.ObjectId.isValid(rawId)) {
                const menuItem = await ItemModel.findOne({ _id: rawId }).select("itemid itemname").lean();
                if (menuItem && menuItem.itemid) {
                    itemid = Number(menuItem.itemid);
                    recipe = await RecipeModel.findOne({ ownerid: ownerIdNum, itemid, status: { $ne: false } }).lean();
                }
            }
        } catch {
            // ignore
        }
    }

    const itemName = kotItem.itemname || kotItem.name || "";
    if (!recipe && itemName) {
        recipe = await RecipeModel.findOne({
            ownerid: ownerIdNum,
            itemname: new RegExp(`^${escapeRegex(itemName.trim())}$`, "i"),
            status: { $ne: false }
        }).lean();
    }

    if (!recipe && itemName) {
        const menuItem = await ItemModel.findOne({
            ownerid: ownerIdNum,
            itemname: new RegExp(`^${escapeRegex(itemName.trim())}$`, "i")
        }).select("itemid").lean();
        if (menuItem && menuItem.itemid) {
            itemid = Number(menuItem.itemid);
            recipe = await RecipeModel.findOne({ ownerid: ownerIdNum, itemid, status: { $ne: false } }).lean();
        }
    }

    return recipe;
};

/**
 * Finds addon recipe in the item's recipe or fallback across any recipe for this owner.
 */
const findAddonRecipe = async (RecipeModel, ownerIdNum, recipe, orderedAddon) => {
    const addonId = orderedAddon.addonid != null && !isNaN(Number(orderedAddon.addonid))
        ? Number(orderedAddon.addonid)
        : (orderedAddon.id != null && !isNaN(Number(orderedAddon.id)) ? Number(orderedAddon.id) : null);
    const addonName = orderedAddon.addonname || orderedAddon.name || "";

    if (recipe && Array.isArray(recipe.addonrecipes) && recipe.addonrecipes.length > 0) {
        const matched = recipe.addonrecipes.find(ar =>
            (addonId && ar.addonid && Number(ar.addonid) === addonId) ||
            (addonName && ar.addonname && ar.addonname.trim().toLowerCase() === addonName.trim().toLowerCase())
        );
        if (matched && Array.isArray(matched.ingredients) && matched.ingredients.length > 0) {
            return matched;
        }
    }

    // Fallback: look across other recipes of this owner
    if (addonId || addonName) {
        const anyRecipe = await RecipeModel.findOne({
            ownerid: ownerIdNum,
            status: { $ne: false },
            $or: [
                ...(addonId ? [{ "addonrecipes.addonid": addonId }] : []),
                ...(addonName ? [{ "addonrecipes.addonname": new RegExp(`^${escapeRegex(addonName.trim())}$`, "i") }] : [])
            ]
        }).lean();

        if (anyRecipe && Array.isArray(anyRecipe.addonrecipes)) {
            const matched = anyRecipe.addonrecipes.find(ar =>
                (addonId && ar.addonid && Number(ar.addonid) === addonId) ||
                (addonName && ar.addonname && ar.addonname.trim().toLowerCase() === addonName.trim().toLowerCase())
            );
            if (matched && Array.isArray(matched.ingredients) && matched.ingredients.length > 0) {
                return matched;
            }
        }
    }

    return null;
};

/**
 * Resolves active fiscal year id for stock ledger entries.
 * Tries explicit ID -> order lookup -> date-matching active fiscal year -> any active fiscal year -> newest fiscal year -> fallback 1.
 */
const resolveFiscalYearId = async (
    ownerDbConnection,
    ownerIdNum,
    explicitFiscalYearId = null,
    branchIdNum = null,
    orderno = null
) => {
    if (explicitFiscalYearId != null && !isNaN(Number(explicitFiscalYearId)) && Number(explicitFiscalYearId) > 0) {
        return Number(explicitFiscalYearId);
    }

    if (orderno != null && !isNaN(Number(orderno))) {
        try {
            const OrderModel = getModel(ownerDbConnection, "Order", Order, "orders");
            const orderQuery = {
                ownerid: ownerIdNum,
                orderno: Number(orderno)
            };
            if (branchIdNum != null && !isNaN(Number(branchIdNum))) {
                orderQuery.branchid = Number(branchIdNum);
            }
            const foundOrder = await OrderModel.findOne(orderQuery).select("fiscalyearid").lean();
            if (foundOrder && foundOrder.fiscalyearid != null && !isNaN(Number(foundOrder.fiscalyearid))) {
                return Number(foundOrder.fiscalyearid);
            }
        } catch {
            // ignore and proceed
        }
    }

    try {
        const FiscalYearModel = getModel(ownerDbConnection, "FiscalYear", FiscalYear, "fiscalyears");
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        const allFiscalYears = await FiscalYearModel.find({ ownerid: ownerIdNum }).lean();
        if (Array.isArray(allFiscalYears) && allFiscalYears.length > 0) {
            for (const fy of allFiscalYears) {
                const isActive = String(fy.status || "").toLowerCase() === "active";
                if (!isActive) continue;

                const start = parseFiscalBoundaryUtc ? parseFiscalBoundaryUtc(fy.startdate) : new Date(fy.startdate);
                const end = parseFiscalBoundaryUtc ? parseFiscalBoundaryUtc(fy.enddate) : new Date(fy.enddate);
                if (start && end) {
                    start.setUTCHours(0, 0, 0, 0);
                    end.setUTCHours(0, 0, 0, 0);
                    if (today >= start && today <= end) {
                        return Number(fy.fiscalyearid);
                    }
                }
            }

            const activeFy = allFiscalYears.find(fy => String(fy.status || "").toLowerCase() === "active");
            if (activeFy && activeFy.fiscalyearid != null) {
                return Number(activeFy.fiscalyearid);
            }

            const sorted = [...allFiscalYears].sort((a, b) => (Number(b.fiscalyearid) || 0) - (Number(a.fiscalyearid) || 0));
            if (sorted[0] && sorted[0].fiscalyearid != null) {
                return Number(sorted[0].fiscalyearid);
            }
        }
    } catch (fyErr) {
        console.error("[Inventory] Error resolving fiscal year id:", fyErr);
    }

    return 1;
};

/**
 * Applies stock increase or decrease to an ingredient and creates a StockLedger entry.
 */
const applyIngredientStockChange = async ({
    InventoryItemModel,
    StockLedgerModel,
    ownerIdNum,
    fiscalYearId,
    branchIdNum,
    branchName,
    invItem,
    ingId,
    ingName,
    baseUnit,
    quantityChange, // negative for deduction, positive for return
    transactionType, // "KOT_DEDUCTION" or "KOT_CANCEL_RETURN"
    referenceNo,
    reason,
    adminDb = null,
}) => {
    const resolvedIngId = Number(invItem.ingredientid) || Number(ingId);
    const branchStocks = Array.isArray(invItem.branchstocks) ? invItem.branchstocks : [];
    const branchIndex = branchStocks.findIndex(
        bs => Number(bs.branchid) === branchIdNum || String(bs.branchid) === String(branchIdNum)
    );

    const previousStock = branchIndex >= 0 ? (Number(branchStocks[branchIndex].currentstock) || 0) : null;
    const lowStockThreshold = branchIndex >= 0 ? (Number(branchStocks[branchIndex].lowstockthreshold) || 0) : 100;
    const resolvedBranchName = (branchIndex >= 0 && branchStocks[branchIndex].branchname) || branchName || "";

    const roundedQuantityChange = parseFloat(Number(quantityChange || 0).toFixed(4));
    let newBalance;
    if (branchIndex >= 0) {
        const branchStock = branchStocks[branchIndex];
        const updatedItem = await InventoryItemModel.findOneAndUpdate(
            { _id: invItem._id, "branchstocks.branchid": branchStock.branchid },
            { $inc: { "branchstocks.$.currentstock": roundedQuantityChange } },
            { new: true }
        );
        const updatedEntry = (updatedItem?.branchstocks || []).find(
            (bs) => Number(bs.branchid) === branchIdNum || String(bs.branchid) === String(branchIdNum)
        );
        const rawUpdatedStock = Number(
            updatedEntry?.currentstock ?? ((Number(branchStock.currentstock) || 0) + roundedQuantityChange)
        );
        newBalance = parseFloat(rawUpdatedStock.toFixed(4));
        branchStock.currentstock = newBalance;
    } else {
        newBalance = parseFloat(roundedQuantityChange.toFixed(4));
        await InventoryItemModel.updateOne(
            { _id: invItem._id, "branchstocks.branchid": { $ne: branchIdNum } },
            {
                $push: {
                    branchstocks: {
                        branchid: branchIdNum,
                        branchname: branchName,
                        currentstock: newBalance,
                        lowstockthreshold: 100,
                        costperbaseunit: 0
                    }
                }
            }
        );
    }

    const resolvedFiscalYearId = Number(fiscalYearId) || 1;

    const ledgerEntry = new StockLedgerModel({
        ownerid: ownerIdNum,
        fiscalyearid: resolvedFiscalYearId,
        branchid: branchIdNum,
        ingredientid: resolvedIngId,
        ingredientname: invItem.ingredientname || ingName,
        transactiontype: transactionType,
        quantitychange: roundedQuantityChange,
        balanceafter: newBalance,
        baseunit: invItem.baseunit || baseUnit || "Unit",
        referenceno: referenceNo,
        reason: reason,
        createdat: new Date().toISOString()
    });
    await ledgerEntry.save();

    if (roundedQuantityChange < 0) {
        try {
            await notifyOwnerOnInventoryStockAlert({
                ownerId: ownerIdNum,
                ingredient: invItem,
                branchId: branchIdNum,
                branchName: resolvedBranchName,
                previousStock,
                currentStock: newBalance,
                lowStockThreshold,
                baseUnit: invItem.baseunit || baseUnit,
                adminDb: adminDb || (await getAdminConnection()),
            });
        } catch (notifyErr) {
            console.error("[Inventory Notification] Error notifying owner on KOT deduction:", notifyErr.message || notifyErr);
        }
    }

    return newBalance;
};

/**
 * Deducts raw material inventory for ordered items & selected addons when an order / KOT is placed.
 * Checks owner subscription inventory module first.
 */
const deductInventoryForKotItems = async (
    ownerDbConnection,
    ownerid,
    branchid,
    kotItems,
    orderno,
    kotNo,
    passedAdminDb = null,
    options = {}
) => {
    if (!ownerDbConnection || !kotItems || !Array.isArray(kotItems) || kotItems.length === 0) {
        return { success: false, reason: "invalid_arguments" };
    }

    try {
        const ownerIdNum = Number(ownerid);
        const branchIdNum = Number(branchid);

        let adminDb = null;
        let explicitFiscalYearId = null;

        if (passedAdminDb && (passedAdminDb.readyState !== undefined || typeof passedAdminDb.model === "function")) {
            adminDb = passedAdminDb;
        } else if (passedAdminDb && typeof passedAdminDb === "object") {
            if (passedAdminDb.adminDb) adminDb = passedAdminDb.adminDb;
            if (passedAdminDb.fiscalyearid != null) explicitFiscalYearId = passedAdminDb.fiscalyearid;
        } else if (typeof passedAdminDb === "number") {
            explicitFiscalYearId = passedAdminDb;
        }

        if (options && typeof options === "object") {
            if (options.fiscalyearid != null) explicitFiscalYearId = options.fiscalyearid;
            if (options.adminDb) adminDb = options.adminDb;
        } else if (typeof options === "number") {
            explicitFiscalYearId = options;
        }

        // 1. Verify owner subscription has inventory module enabled
        const hasInventory = await isInventoryModuleEnabled(ownerid, adminDb);
        if (!hasInventory) {
            return { success: false, reason: "inventory_module_disabled" };
        }

        const fiscalYearId = await resolveFiscalYearId(
            ownerDbConnection,
            ownerIdNum,
            explicitFiscalYearId,
            branchIdNum,
            orderno
        );

        const RecipeModel = getModel(ownerDbConnection, "Recipe", Recipe, "inventoryrecipes");
        const InventoryItemModel = getModel(ownerDbConnection, "InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = getModel(ownerDbConnection, "StockLedger", StockLedger, "stockledgers");
        const ItemModel = getModel(ownerDbConnection, "Item", Item);
        const BranchModel = getModel(ownerDbConnection, "Branch", Branch, "branches");

        const branchInfo = await BranchModel.findOne({ branchid: branchIdNum }).lean();
        const branchName = branchInfo ? branchInfo.branchname : "";

        for (const kotItem of kotItems) {
            if (kotItem.inventoryDeducted === true || kotItem.itemStatus === "Cancelled") {
                continue;
            }

            const rawQty = Number(kotItem.qty ?? kotItem.quantity);
            const qtyOrdered = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
            const isWeightedItem = kotItem.pricingMode === "weight";
            const recipe = await findRecipeForItem(RecipeModel, ItemModel, ownerIdNum, kotItem);

            if (!recipe) {
                continue;
            }

            // 2. Deduct main recipe ingredients
            for (const ing of (recipe.ingredients || [])) {
                const deductionAmount = parseFloat(((Number(ing.quantity) || 0) * qtyOrdered).toFixed(4));
                if (deductionAmount <= 0) continue;

                const ingId = Number(ing.ingredientid);
                const ingName = ing.ingredientname || "";

                const invItem = await InventoryItemModel.findOne({
                    ownerid: ownerIdNum,
                    $or: [
                        ...(ingId ? [{ ingredientid: ingId }] : []),
                        ...(ingName ? [{ ingredientname: new RegExp(`^${escapeRegex(ingName)}$`, "i") }] : [])
                    ]
                });

                if (!invItem) {
                    console.log(`[Inventory Deduction] Ingredient not found in inventory: ${ingName} (id: ${ingId})`);
                    continue;
                }

                await applyIngredientStockChange({
                    InventoryItemModel,
                    StockLedgerModel,
                    ownerIdNum,
                    fiscalYearId,
                    branchIdNum,
                    branchName,
                    invItem,
                    ingId,
                    ingName,
                    baseUnit: ing.baseunit,
                    quantityChange: -deductionAmount,
                    transactionType: "KOT_DEDUCTION",
                    referenceNo: `Order #${orderno || ""}${kotNo ? ` - KOT #${kotNo}` : ""} (${kotItem.itemname || kotItem.name} x${qtyOrdered})`.trim(),
                    reason: "Order item preparation",
                    adminDb,
                });
            }

            // 3. Deduct selected addon recipe ingredients
            const selectedAddons = (kotItem.addons || []).filter(addon => addon.selected !== false);
            if (selectedAddons.length > 0) {
                for (const orderedAddon of selectedAddons) {
                    const matchedAddonRecipe = await findAddonRecipe(RecipeModel, ownerIdNum, recipe, orderedAddon);
                    if (!matchedAddonRecipe || !Array.isArray(matchedAddonRecipe.ingredients)) continue;

                    const addonName = orderedAddon.addonname || orderedAddon.name || matchedAddonRecipe.addonname || "Addon";
                    const addonMultiplier = Number(orderedAddon.qty || orderedAddon.quantity) || 1;
                    const totalAddonQty = addonMultiplier * (isWeightedItem ? 1 : qtyOrdered);

                    for (const addonIng of matchedAddonRecipe.ingredients) {
                        const addonDeduction = parseFloat(((Number(addonIng.quantity) || 0) * totalAddonQty).toFixed(4));
                        if (addonDeduction <= 0) continue;

                        const addonIngId = Number(addonIng.ingredientid);
                        const addonIngName = addonIng.ingredientname || "";

                        const invItem = await InventoryItemModel.findOne({
                            ownerid: ownerIdNum,
                            $or: [
                                ...(addonIngId ? [{ ingredientid: addonIngId }] : []),
                                ...(addonIngName ? [{ ingredientname: new RegExp(`^${escapeRegex(addonIngName)}$`, "i") }] : [])
                            ]
                        });
                        if (!invItem) continue;

                        await applyIngredientStockChange({
                            InventoryItemModel,
                            StockLedgerModel,
                            ownerIdNum,
                            fiscalYearId,
                            branchIdNum,
                            branchName,
                            invItem,
                            ingId: addonIngId,
                            ingName: addonIngName,
                            baseUnit: addonIng.baseunit,
                            quantityChange: -addonDeduction,
                            transactionType: "KOT_DEDUCTION",
                            referenceNo: `Order #${orderno || ""}${kotNo ? ` - KOT #${kotNo}` : ""} (${kotItem.itemname || kotItem.name} Addon: ${addonName} x${totalAddonQty})`.trim(),
                            reason: "Order addon preparation",
                            adminDb,
                        });
                    }
                }
            }

            kotItem.inventoryDeducted = true;
        }

        return { success: true };
    } catch (err) {
        console.error("Error in deductInventoryForKotItems:", err);
        return { success: false, error: err.message };
    }
};

/**
 * Restores raw material inventory for cancelled items & selected addons.
 * Checks owner subscription inventory module first.
 */
const restoreInventoryForKotItems = async (
    ownerDbConnection,
    ownerid,
    branchid,
    kotItems,
    orderno,
    kotNo,
    cancelReason = "",
    passedAdminDb = null,
    options = {}
) => {
    if (!ownerDbConnection || !kotItems || !Array.isArray(kotItems) || kotItems.length === 0) {
        return { success: false, reason: "invalid_arguments" };
    }

    try {
        const ownerIdNum = Number(ownerid);
        const branchIdNum = Number(branchid);

        let adminDb = null;
        let explicitFiscalYearId = null;

        if (passedAdminDb && (passedAdminDb.readyState !== undefined || typeof passedAdminDb.model === "function")) {
            adminDb = passedAdminDb;
        } else if (passedAdminDb && typeof passedAdminDb === "object") {
            if (passedAdminDb.adminDb) adminDb = passedAdminDb.adminDb;
            if (passedAdminDb.fiscalyearid != null) explicitFiscalYearId = passedAdminDb.fiscalyearid;
        } else if (typeof passedAdminDb === "number") {
            explicitFiscalYearId = passedAdminDb;
        }

        if (options && typeof options === "object") {
            if (options.fiscalyearid != null) explicitFiscalYearId = options.fiscalyearid;
            if (options.adminDb) adminDb = options.adminDb;
        } else if (typeof options === "number") {
            explicitFiscalYearId = options;
        }

        // 1. Verify owner subscription has inventory module enabled
        const hasInventory = await isInventoryModuleEnabled(ownerid, adminDb);
        if (!hasInventory) {
            return { success: false, reason: "inventory_module_disabled" };
        }

        const fiscalYearId = await resolveFiscalYearId(
            ownerDbConnection,
            ownerIdNum,
            explicitFiscalYearId,
            branchIdNum,
            orderno
        );

        const RecipeModel = getModel(ownerDbConnection, "Recipe", Recipe, "inventoryrecipes");
        const InventoryItemModel = getModel(ownerDbConnection, "InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = getModel(ownerDbConnection, "StockLedger", StockLedger, "stockledgers");
        const ItemModel = getModel(ownerDbConnection, "Item", Item);
        const BranchModel = getModel(ownerDbConnection, "Branch", Branch, "branches");

        const branchInfo = await BranchModel.findOne({ branchid: branchIdNum }).lean();
        const branchName = branchInfo ? branchInfo.branchname : "";

        for (const kotItem of kotItems) {
            // Prevent double restoration
            if (kotItem.inventoryRestored === true) {
                continue;
            }

            const rawQty = Number(kotItem.qty ?? kotItem.quantity);
            const qtyOrdered = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
            const isWeightedItem = kotItem.pricingMode === "weight";
            const recipe = await findRecipeForItem(RecipeModel, ItemModel, ownerIdNum, kotItem);

            if (!recipe) {
                continue;
            }

            // 2. Restore main recipe ingredients
            for (const ing of (recipe.ingredients || [])) {
                const returnAmount = parseFloat(((Number(ing.quantity) || 0) * qtyOrdered).toFixed(4));
                if (returnAmount <= 0) continue;

                const ingId = Number(ing.ingredientid);
                const ingName = ing.ingredientname || "";

                const invItem = await InventoryItemModel.findOne({
                    ownerid: ownerIdNum,
                    $or: [
                        ...(ingId ? [{ ingredientid: ingId }] : []),
                        ...(ingName ? [{ ingredientname: new RegExp(`^${escapeRegex(ingName)}$`, "i") }] : [])
                    ]
                });

                if (!invItem) continue;

                await applyIngredientStockChange({
                    InventoryItemModel,
                    StockLedgerModel,
                    ownerIdNum,
                    fiscalYearId,
                    branchIdNum,
                    branchName,
                    invItem,
                    ingId,
                    ingName,
                    baseUnit: ing.baseunit,
                    quantityChange: returnAmount,
                    transactionType: "KOT_CANCEL_RETURN",
                    referenceNo: `Order #${orderno || ""}${kotNo ? ` - KOT #${kotNo}` : ""} (${kotItem.itemname || kotItem.name} x${qtyOrdered}) [Cancelled]`.trim(),
                    reason: cancelReason ? `Order cancelled: ${cancelReason}` : "Order cancellation stock return"
                });
            }

            // 3. Restore selected addon recipe ingredients
            const selectedAddons = (kotItem.addons || []).filter(addon => addon.selected !== false);
            if (selectedAddons.length > 0) {
                for (const orderedAddon of selectedAddons) {
                    const matchedAddonRecipe = await findAddonRecipe(RecipeModel, ownerIdNum, recipe, orderedAddon);
                    if (!matchedAddonRecipe || !Array.isArray(matchedAddonRecipe.ingredients)) continue;

                    const addonName = orderedAddon.addonname || orderedAddon.name || matchedAddonRecipe.addonname || "Addon";
                    const addonMultiplier = Number(orderedAddon.qty || orderedAddon.quantity) || 1;
                    const totalAddonQty = addonMultiplier * (isWeightedItem ? 1 : qtyOrdered);

                    for (const addonIng of matchedAddonRecipe.ingredients) {
                        const addonReturn = parseFloat(((Number(addonIng.quantity) || 0) * totalAddonQty).toFixed(4));
                        if (addonReturn <= 0) continue;

                        const addonIngId = Number(addonIng.ingredientid);
                        const addonIngName = addonIng.ingredientname || "";

                        const invItem = await InventoryItemModel.findOne({
                            ownerid: ownerIdNum,
                            $or: [
                                ...(addonIngId ? [{ ingredientid: addonIngId }] : []),
                                ...(addonIngName ? [{ ingredientname: new RegExp(`^${escapeRegex(addonIngName)}$`, "i") }] : [])
                            ]
                        });
                        if (!invItem) continue;

                        await applyIngredientStockChange({
                            InventoryItemModel,
                            StockLedgerModel,
                            ownerIdNum,
                            fiscalYearId,
                            branchIdNum,
                            branchName,
                            invItem,
                            ingId: addonIngId,
                            ingName: addonIngName,
                            baseUnit: addonIng.baseunit,
                            quantityChange: addonReturn,
                            transactionType: "KOT_CANCEL_RETURN",
                            referenceNo: `Order #${orderno || ""}${kotNo ? ` - KOT #${kotNo}` : ""} (${kotItem.itemname || kotItem.name} Addon: ${addonName} x${totalAddonQty}) [Cancelled]`.trim(),
                            reason: cancelReason ? `Order cancelled: ${cancelReason}` : "Order addon cancellation stock return"
                        });
                    }
                }
            }

            kotItem.inventoryRestored = true;
            kotItem.inventoryDeducted = false;
        }

        return { success: true };
    } catch (err) {
        console.error("Error in restoreInventoryForKotItems:", err);
        return { success: false, error: err.message };
    }
};

/**
 * Restores raw material inventory for an entire cancelled order.
 * Iterates through all non-restored KOTs and items.
 */
const restoreInventoryForOrder = async (
    ownerDbConnection,
    ownerid,
    branchid,
    order,
    cancelReason = "",
    passedAdminDb = null,
    options = {}
) => {
    if (!ownerDbConnection || !order) {
        return { success: false, reason: "invalid_arguments" };
    }

    if (order.inventoryRestored === true) {
        console.log(`[Inventory Restoration] Order #${order.orderno} has already been restored; skipping.`);
        return { success: false, reason: "already_restored" };
    }

    try {
        let adminDb = null;
        let explicitFiscalYearId = (options && options.fiscalyearid) || order.fiscalyearid || null;

        if (passedAdminDb && (passedAdminDb.readyState !== undefined || typeof passedAdminDb.model === "function")) {
            adminDb = passedAdminDb;
        } else if (passedAdminDb && typeof passedAdminDb === "object") {
            if (passedAdminDb.adminDb) adminDb = passedAdminDb.adminDb;
            if (passedAdminDb.fiscalyearid != null) explicitFiscalYearId = passedAdminDb.fiscalyearid;
        }

        const hasInventory = await isInventoryModuleEnabled(ownerid, adminDb);
        if (!hasInventory) {
            return { success: false, reason: "inventory_module_disabled" };
        }

        const kots = Array.isArray(order.kotDetails) ? order.kotDetails : [];
        for (const kot of kots) {
            if (kot.inventoryRestored === true) {
                continue;
            }

            const itemsToRestore = (kot.kotItems || []).filter(item => !item.inventoryRestored);
            if (itemsToRestore.length > 0) {
                await restoreInventoryForKotItems(
                    ownerDbConnection,
                    ownerid,
                    branchid || order.branchid,
                    itemsToRestore,
                    order.orderno,
                    kot.kotNo,
                    cancelReason,
                    adminDb,
                    { fiscalyearid: explicitFiscalYearId }
                );
            }

            kot.inventoryRestored = true;
            kot.inventoryDeducted = false;
        }

        order.inventoryRestored = true;
        order.inventoryDeducted = false;

        return { success: true };
    } catch (err) {
        console.error("Error in restoreInventoryForOrder:", err);
        return { success: false, error: err.message };
    }
};

module.exports = {
    deductInventoryForKotItems,
    restoreInventoryForKotItems,
    restoreInventoryForOrder
};