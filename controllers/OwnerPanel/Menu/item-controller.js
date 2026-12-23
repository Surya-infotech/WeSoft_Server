const Menu = require("../../../models/Owner/Menu/menu-model");
const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Owner = require("../../../models/UserType/owner-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const { getManagerActiveBranchIds } = require("../Main/branch-controller");
const { paginateQuery } = require("../../../utils/paginationHelper");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");
const {
    normalizeBarcodeString,
    parseSecondaryBarcodes,
    validateOwnerItemBarcodeUniqueness,
    validateOwnerItemPluUniqueness,
    resolveBranchItemByBarcode,
} = require("../../../utils/barcodeLookupHelper");

const get_items = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        let query = {};
        if (managerBranchIds !== null) {
            query = { "branches.branchid": { $in: managerBranchIds } };
        }

        const transformFn = managerBranchIds !== null ? (item) => {
            const itemObj = item && item.toObject ? item.toObject() : { ...item };
            itemObj.branches = (itemObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            itemObj.branchcount = itemObj.branches.length;
            return itemObj;
        } : null;

        const result = await paginateQuery(ItemModel, req.query, {
            baseFilter: query,
            searchFields: ["itemname", "itemcode", "sku", "barcode", "secondaryBarcodes.code", "scalePluCode", "categoryname", "description"],
            defaultSort: { updatedAt: -1 },
            transform: transformFn
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching Items:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_item_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        let query = { status: true };
        if (managerBranchIds !== null) {
            query["branches.branchid"] = { $in: managerBranchIds };
        }

        const items = await ItemModel.find(query);

        if (managerBranchIds !== null) {
            const filteredItems = items.map(item => {
                const itemObj = item.toObject();
                itemObj.branches = (itemObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
                itemObj.branchcount = itemObj.branches.length;
                return itemObj;
            });
            return res.status(200).json(filteredItems);
        }

        return res.status(200).json(items);
    } catch (error) {
        console.log("Error fetching Items:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_item = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("item")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { itemname, description, itemcategoryid, menuid, preparationtime, addonids, itemtype } = req.body;
            const sku = normalizeBarcodeString(req.body?.sku);
            const barcode = normalizeBarcodeString(req.body?.barcode);
            const secondaryBarcodes = parseSecondaryBarcodes(req.body?.secondaryBarcodes);
            const pricingMode = req.body?.pricingMode === "weight" ? "weight" : "fixed";
            const weightUnit = ["kg", "g", "lb"].includes(req.body?.weightUnit) ? req.body.weightUnit : "kg";
            const scalePluCode = normalizeBarcodeString(req.body?.scalePluCode);
            const allowManualWeightEntry = req.body?.allowManualWeightEntry !== undefined
                ? (req.body.allowManualWeightEntry === true || req.body.allowManualWeightEntry === "true")
                : true;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const ItemModel = ownerDbConnection.model("Item", Item);
            const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
            const MenuModel = ownerDbConnection.model("Menu", Menu);
            const AddonModel = ownerDbConnection.model("Addon", Addon);

            if (!itemname || !itemtype) return res.status(400).json({ message: "All fields are required" });
            const itemcategory = await ItemCategoryModel.findOne({ itemcategoryid });
            if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

            const existingItem = await ItemModel.findOne({ itemname });
            if (existingItem) return res.status(400).json({ message: "Item name already exists" });

            const barcodeCheck = await validateOwnerItemBarcodeUniqueness({
                ItemModel,
                ownerId: owner.ownerid,
                barcode,
                secondaryBarcodes,
            });
            if (!barcodeCheck.valid) {
                return res.status(barcodeCheck.statusCode).json({
                    message: barcodeCheck.message,
                    ...(barcodeCheck.conflictingItemId != null ? { conflictingItemId: barcodeCheck.conflictingItemId } : {}),
                });
            }

            if (scalePluCode) {
                const pluCheck = await validateOwnerItemPluUniqueness({
                    ItemModel,
                    ownerId: owner.ownerid,
                    scalePluCode,
                });
                if (!pluCheck.valid) {
                    return res.status(pluCheck.statusCode).json({
                        message: pluCheck.message,
                        ...(pluCheck.conflictingItemId != null ? { conflictingItemId: pluCheck.conflictingItemId } : {}),
                    });
                }
            }

            const menu = await MenuModel.findOne({ menuid });
            if (!menu) return res.status(404).json({ message: "Menu not found" });

            let addonsArray = [];
            if (addonids && addonids.length > 0) {
                const addons = await AddonModel.find({ addonid: { $in: addonids } });
                if (addons.length !== addonids.length) return res.status(400).json({ message: "Some Addon IDs are invalid" });
                addonsArray = addons.map(addon => ({
                    addonid: addon.addonid,
                    addonname: addon.addonname
                }));
            }

            const maxItemId = await ItemModel.findOne().sort({ itemid: -1 });
            const nextItemId = maxItemId ? parseInt(maxItemId.itemid) + 1 : 1;
            const imageUrl = req.file ? req.file.location : "";

            const newItem = new ItemModel({
                itemid: nextItemId,
                ownerid: owner.ownerid,
                itemname,
                sku,
                barcode: barcodeCheck.barcode,
                secondaryBarcodes: barcodeCheck.secondaryBarcodes,
                pricingMode,
                weightUnit,
                scalePluCode,
                allowManualWeightEntry,
                description,
                preparationtime,
                imageUrl,
                itemcategoryid,
                addons: addonsArray,
                itemcategoryname: itemcategory.itemcategoryname,
                menuid,
                menuname: menu.menuname,
                itemtype,
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newItem.save();

            return res.status(201).json({ message: "Item added successfully", newItem });
        });
    } catch (error) {
        console.log("Error adding item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateitem_branches = async (req, res) => {
    const { itemId } = req.params;
    const { branches } = req.body;

    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        let finalBranches = branches;

        if (managerBranchIds !== null) {
            const existingItem = await ItemModel.findOne({ _id: itemId });
            if (!existingItem) return res.status(404).json({ message: "Item not found" });

            const otherBranches = (existingItem.branches || []).filter(
                b => !managerBranchIds.includes(b.branchid)
            );
            finalBranches = [...otherBranches, ...(branches || [])];
        }

        const updatedItem = await ItemModel.findOneAndUpdate(
            { _id: itemId },
            { $set: { branches: finalBranches, branchcount: finalBranches.length } },
            { new: true }
        );

        if (!updatedItem) return res.status(404).json({ message: "Item not found" });

        if (managerBranchIds !== null) {
            const itemObj = updatedItem.toObject();
            itemObj.branches = (itemObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            itemObj.branchcount = itemObj.branches.length;
            return res.status(200).json({ message: "Branches updated successfully", item: itemObj });
        }

        return res.status(200).json({ message: "Branches updated successfully", item: updatedItem });
    } catch (error) {
        console.error("Error updating item branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_item = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        const item = await ItemModel.findOne({ _id: req.params.itemid });
        if (!item) return res.status(404).json({ message: "Item not found" });

        if (managerBranchIds !== null) {
            const itemObj = item.toObject();
            itemObj.branches = (itemObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            itemObj.branchcount = itemObj.branches.length;
            return res.status(200).json(itemObj);
        }

        return res.status(200).json(item);
    } catch (error) {
        console.log("Error fetching item by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_item_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        const item = await ItemModel.findOne({ _id: req.params.itemid });
        if (!item) return res.status(404).json({ message: "Item not found" });

        const nextStatus = req.body.status === true || req.body.status === "true";
        if (nextStatus) {
            const barcodeCheck = await validateOwnerItemBarcodeUniqueness({
                ItemModel,
                ownerId: owner.ownerid,
                barcode: item.barcode || "",
                secondaryBarcodes: item.secondaryBarcodes || [],
                excludeItemId: item._id,
            });
            if (!barcodeCheck.valid) {
                return res.status(barcodeCheck.statusCode).json({
                    message: barcodeCheck.message,
                    ...(barcodeCheck.conflictingItemId != null ? { conflictingItemId: barcodeCheck.conflictingItemId } : {}),
                });
            }
            if (item.scalePluCode) {
                const pluCheck = await validateOwnerItemPluUniqueness({
                    ItemModel,
                    ownerId: owner.ownerid,
                    scalePluCode: item.scalePluCode,
                    excludeItemId: item._id,
                });
                if (!pluCheck.valid) {
                    return res.status(pluCheck.statusCode).json({
                        message: pluCheck.message,
                        ...(pluCheck.conflictingItemId != null ? { conflictingItemId: pluCheck.conflictingItemId } : {}),
                    });
                }
            }
        }

        const updatedItem = await ItemModel.findByIdAndUpdate(req.params.itemid, { status: req.body.status }, { new: true });

        if (updatedItem.status === false || updatedItem.status === "false") {
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            await DealsBundlesModel.updateMany(
                { "items.itemid": updatedItem.itemid },
                { $pull: { items: { itemid: updatedItem.itemid } } }
            );
        }

        return res.status(200).json(updatedItem);
    } catch (error) {
        console.log("Error updating item status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_item = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("item")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { itemname, description, price, status, itemcategoryid, menuid, preparationtime, addonids, itemtype } = req.body;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const ItemModel = ownerDbConnection.model("Item", Item);
            const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
            const MenuModel = ownerDbConnection.model("Menu", Menu);
            const AddonModel = ownerDbConnection.model("Addon", Addon);

            const existingItem = await ItemModel.findOne({ itemname, _id: { $ne: req.params.itemid } });
            if (existingItem) return res.status(400).json({ message: "Item name already exists" });

            const itemcategory = await ItemCategoryModel.findOne({ itemcategoryid });
            if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

            const menu = await MenuModel.findOne({ menuid });
            if (!menu) return res.status(404).json({ message: "Menu not found" });

            let addonsArray = [];
            if (addonids && addonids.length > 0) {
                const addons = await AddonModel.find({ addonid: { $in: addonids } });
                if (addons.length !== addonids.length) return res.status(400).json({ message: "Some Addon IDs are invalid" });
                addonsArray = addons.map(addon => ({
                    addonid: addon.addonid,
                    addonname: addon.addonname
                }));
            }

            const item = await ItemModel.findById(req.params.itemid);
            if (!item) return res.status(404).json({ message: "Item not found" });

            const nextSku = req.body?.sku !== undefined ? normalizeBarcodeString(req.body.sku) : (item.sku || "");
            const nextBarcode = req.body?.barcode !== undefined ? normalizeBarcodeString(req.body.barcode) : (item.barcode || "");
            const nextSecondaryBarcodes = req.body?.secondaryBarcodes !== undefined
                ? parseSecondaryBarcodes(req.body.secondaryBarcodes)
                : (Array.isArray(item.secondaryBarcodes) ? item.secondaryBarcodes : []);
            const nextPricingMode = req.body?.pricingMode !== undefined
                ? (req.body.pricingMode === "weight" ? "weight" : "fixed")
                : (item.pricingMode || "fixed");
            const nextWeightUnit = req.body?.weightUnit !== undefined
                ? (["kg", "g", "lb"].includes(req.body.weightUnit) ? req.body.weightUnit : "kg")
                : (item.weightUnit || "kg");
            const nextScalePluCode = req.body?.scalePluCode !== undefined
                ? normalizeBarcodeString(req.body.scalePluCode)
                : (item.scalePluCode || "");
            const nextAllowManualWeightEntry = req.body?.allowManualWeightEntry !== undefined
                ? (req.body.allowManualWeightEntry === true || req.body.allowManualWeightEntry === "true")
                : (item.allowManualWeightEntry !== false);
            const willBeActive = status !== undefined ? (status === true || status === "true") : Boolean(item.status);

            if (willBeActive) {
                const barcodeCheck = await validateOwnerItemBarcodeUniqueness({
                    ItemModel,
                    ownerId: owner.ownerid,
                    barcode: nextBarcode,
                    secondaryBarcodes: nextSecondaryBarcodes,
                    excludeItemId: item._id,
                });
                if (!barcodeCheck.valid) {
                    return res.status(barcodeCheck.statusCode).json({
                        message: barcodeCheck.message,
                        ...(barcodeCheck.conflictingItemId != null ? { conflictingItemId: barcodeCheck.conflictingItemId } : {}),
                    });
                }
                if (nextScalePluCode) {
                    const pluCheck = await validateOwnerItemPluUniqueness({
                        ItemModel,
                        ownerId: owner.ownerid,
                        scalePluCode: nextScalePluCode,
                        excludeItemId: item._id,
                    });
                    if (!pluCheck.valid) {
                        return res.status(pluCheck.statusCode).json({
                            message: pluCheck.message,
                            ...(pluCheck.conflictingItemId != null ? { conflictingItemId: pluCheck.conflictingItemId } : {}),
                        });
                    }
                }
            }

            if (req.file && item.imageUrl) {
                await deleteImageFromS3(item.imageUrl, owner.dbName, "item");
                item.imageUrl = req.file.location;
            }

            const updatedItem = await ItemModel.findByIdAndUpdate(
                req.params.itemid,
                {
                    itemname,
                    sku: nextSku,
                    barcode: nextBarcode,
                    secondaryBarcodes: nextSecondaryBarcodes,
                    pricingMode: nextPricingMode,
                    weightUnit: nextWeightUnit,
                    scalePluCode: nextScalePluCode,
                    allowManualWeightEntry: nextAllowManualWeightEntry,
                    description,
                    price,
                    status,
                    itemcategoryid,
                    itemcategoryname: itemcategory.itemcategoryname,
                    menuid,
                    menuname: menu.menuname,
                    preparationtime,
                    addons: addonsArray,
                    itemtype,
                    imageUrl: req.file ? req.file.location : item.imageUrl,
                    updatedAt: new Date().toISOString()
                },
                { new: true }
            );

            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            if (updatedItem.status === false || updatedItem.status === "false") {
                await DealsBundlesModel.updateMany(
                    { "items.itemid": updatedItem.itemid },
                    { $pull: { items: { itemid: updatedItem.itemid } } }
                );
            } else {
                await DealsBundlesModel.updateMany(
                    { "items.itemid": updatedItem.itemid },
                    {
                        $set: {
                            "items.$[elem].itemname": updatedItem.itemname
                        }
                    },
                    {
                        arrayFilters: [{ "elem.itemid": updatedItem.itemid }]
                    }
                );
            }

            return res.status(200).json({ message: "Item updated successfully", updatedItem });
        });
    } catch (error) {
        console.log("Error updating item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_item = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);

        const item = await ItemModel.findOne({ _id: req.params.itemId });
        if (!item) return res.status(404).json({ message: "Item not found" });

        if (item.imageUrl) await deleteImageFromS3(item.imageUrl, owner.dbName, "item");

        await ItemModel.deleteOne({ _id: req.params.itemId });

        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        await DealsBundlesModel.updateMany(
            { "items.itemid": item.itemid },
            { $pull: { items: { itemid: item.itemid } } }
        );

        return res.status(200).json({ message: "Item deleted successfully" });
    } catch (error) {
        console.log("Error deleting item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const import_items = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
        const MenuModel = ownerDbConnection.model("Menu", Menu);

        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "No items provided for import" });
        }

        const menus = await MenuModel.find({});
        const categories = await ItemCategoryModel.find({});

        const maxItem = await ItemModel.findOne().sort({ itemid: -1 });
        let currentItemId = maxItem && !isNaN(maxItem.itemid) ? parseInt(maxItem.itemid, 10) : 0;

        const importedItems = [];
        const skippedItems = [];

        for (const itemData of items) {
            const rawName = String(itemData.itemname || itemData.itemName || itemData["Item Name"] || itemData.name || "").trim();
            if (!rawName) {
                skippedItems.push({ name: "(empty)", reason: "Item Name is required" });
                continue;
            }

            // Check duplicate item name
            const escapedName = rawName.split('').map(c => /[.*+?^${}()|[\]\\]/.test(c) ? '\\' + c : c).join('');
            const existing = await ItemModel.findOne({
                itemname: { $regex: new RegExp('^' + escapedName + '$', 'i') }
            });
            if (existing) {
                skippedItems.push({ name: rawName, reason: "Item name already exists" });
                continue;
            }

            // Match Menu
            let menuId = itemData.menuid || itemData.menuId;
            let menuName = String(itemData.menuname || itemData.menuName || itemData["Menu Name"] || itemData["Menu"] || "").trim();
            let matchedMenu = null;
            if (menuId) {
                matchedMenu = menus.find(m => String(m.menuid) === String(menuId));
            }
            if (!matchedMenu && menuName) {
                matchedMenu = menus.find(m => m.menuname && m.menuname.trim().toLowerCase() === menuName.toLowerCase());
            }

            if (!matchedMenu) {
                skippedItems.push({
                    name: rawName,
                    reason: menuName ? `Menu "${menuName}" not found in database` : "Menu Name is required"
                });
                continue;
            }

            // Match Category
            let categoryId = itemData.itemcategoryid || itemData.itemCategoryId;
            let categoryName = String(itemData.itemcategoryname || itemData.itemCategoryName || itemData["Item Category Name"] || itemData["Category Name"] || itemData["Category"] || "").trim();
            let matchedCategory = null;
            if (categoryId) {
                matchedCategory = categories.find(c => String(c.itemcategoryid) === String(categoryId));
            }
            if (!matchedCategory && categoryName) {
                matchedCategory = categories.find(c => c.itemcategoryname && c.itemcategoryname.trim().toLowerCase() === categoryName.toLowerCase());
            }

            if (!matchedCategory) {
                skippedItems.push({
                    name: rawName,
                    reason: categoryName ? `Item Category "${categoryName}" not found in database` : "Item Category Name is required"
                });
                continue;
            }

            let rawType = String(itemData.itemtype || itemData.itemType || itemData["Item Type"] || itemData["Type"] || "").trim().toLowerCase();
            let finalType = (rawType === "non-veg" || rawType === "nonveg" || rawType === "non vegetarian") ? "Non-Veg" : "Veg";

            let prepTimeRaw = itemData.preparationtime || itemData.preparationTime || itemData["Preparation Time"] || itemData["Prep Time"] || 15;
            let prepTime = parseInt(String(prepTimeRaw).replace(/\D+/g, ''), 10);
            if (isNaN(prepTime) || prepTime <= 0) prepTime = 15;

            let description = String(itemData.description || itemData.itemdescription || itemData["Description"] || itemData["Item Description"] || "").trim();
            let importSku = normalizeBarcodeString(itemData.sku || itemData.SKU || itemData["SKU"]);
            let importBarcode = normalizeBarcodeString(itemData.barcode || itemData.Barcode || itemData["Barcode"]);
            if (importBarcode) {
                const barcodeCheck = await validateOwnerItemBarcodeUniqueness({
                    ItemModel,
                    ownerId: owner.ownerid,
                    barcode: importBarcode,
                    secondaryBarcodes: [],
                });
                if (!barcodeCheck.valid) {
                    skippedItems.push({ name: rawName, reason: barcodeCheck.message });
                    continue;
                }
            }

            currentItemId += 1;
            const newItem = new ItemModel({
                itemid: currentItemId,
                ownerid: owner.ownerid,
                itemname: rawName,
                sku: importSku,
                barcode: importBarcode,
                secondaryBarcodes: [],
                description: description || "-",
                preparationtime: prepTime,
                imageUrl: "",
                itemcategoryid: matchedCategory.itemcategoryid,
                itemcategoryname: matchedCategory.itemcategoryname,
                menuid: matchedMenu.menuid,
                menuname: matchedMenu.menuname,
                itemtype: finalType,
                branchcount: 0,
                branches: [],
                addons: [],
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newItem.save();
            importedItems.push({ itemid: newItem.itemid, itemname: newItem.itemname });
        }

        if (importedItems.length === 0 && skippedItems.length > 0) {
            const sampleReasons = skippedItems.slice(0, 3).map(s => `"${s.name}": ${s.reason}`).join("; ");
            return res.status(400).json({
                message: `Import failed. ${skippedItems.length} item(s) skipped (${sampleReasons})`,
                importedCount: 0,
                skippedCount: skippedItems.length,
                skippedItems
            });
        }

        return res.status(200).json({
            message: "Import completed successfully",
            importedCount: importedItems.length,
            skippedCount: skippedItems.length,
            importedItems,
            skippedItems
        });
    } catch (error) {
        console.error("Error importing items:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Server error"));
    }
};

const lookup_barcode = async (req, res) => {
    try {
        const { ownerId, branchId, code } = req.params;
        const owner = await findOwnerSafely(Owner(req.db), ownerId);
        if (!owner) return res.status(404).json({ found: false, message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ found: false, message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branch = await findBranchSafely(BranchModel, branchId);
        if (!branch) return res.status(404).json({ found: false, message: "Branch not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();

        const result = await resolveBranchItemByBarcode({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branch,
            branchSetting,
            code,
        });

        return res.status(result.statusCode || (result.found ? 200 : 404)).json(result);
    } catch (error) {
        console.error("Error in Owner lookup_barcode:", error);
        return res.status(500).json({ found: false, message: "Server error" });
    }
};

module.exports = { get_items, get_item_statustrue, add_item, updateitem_branches, edit_item, update_item_status, update_item, delete_item, import_items, lookup_barcode };