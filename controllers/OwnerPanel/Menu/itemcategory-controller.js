const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const get_itemcategory = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

        const result = await paginateQuery(ItemCategoryModel, req.query, {
            searchFields: ["categoryname", "description"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching Item Category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_itemcategory_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
        const itemcategories = await ItemCategoryModel.find({ status: true });
        return res.status(200).json(itemcategories);
    } catch (error) {
        console.log("Error fetching Menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const additemcategory = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("itemcategory")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { itemcategoryname } = req.body;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

            const existingItemCategory = await ItemCategoryModel.findOne({ itemcategoryname });
            if (existingItemCategory) return res.status(400).json({ message: "Item Category name Already Exists" });

            const maxItemCategoryId = await ItemCategoryModel.findOne().sort({ itemcategoryid: -1 });
            const nextItemCategoryId = maxItemCategoryId ? parseInt(maxItemCategoryId.itemcategoryid) + 1 : 1;

            const imageUrl = req.file.location;

            const newItemCategory = new ItemCategoryModel({
                itemcategoryid: nextItemCategoryId,
                ownerid: owner.ownerid,
                itemcategoryname,
                status: true,
                imageUrl,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newItemCategory.save();
            return res.status(201).json(newItemCategory);
        });
    } catch (error) {
        console.log("Error adding Item Category", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_itemcategory = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

        const itemcategory = await ItemCategoryModel.findOne({ _id: req.params.itemcategoryid });
        if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

        return res.status(200).json(itemcategory);
    } catch (error) {
        console.log("Error fetching Item Category by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateitemcategory_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

        const itemcategory = await ItemCategoryModel.findByIdAndUpdate(req.params.itemcategoryid, { status: req.body.status }, { new: true });
        if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

        return res.status(200).json(itemcategory);
    } catch (error) {
        console.log("Error updating Item Category status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateitemCategory = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("itemcategory")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { itemcategoryname, status } = req.body;
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

            const existingItemCategory = await ItemCategoryModel.findOne({ itemcategoryname, _id: { $ne: req.params.itemcategoryid } });
            if (existingItemCategory) return res.status(400).json({ message: "Item Category name Already Exists" });

            const itemcategory = await ItemCategoryModel.findById(req.params.itemcategoryid);
            if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

            if (req.file && itemcategory.imageUrl) {
                await deleteImageFromS3(itemcategory.imageUrl, owner.dbName, "itemcategory");
                itemcategory.imageUrl = req.file.location;
            }

            const updatedItemCategory = await ItemCategoryModel.findByIdAndUpdate(
                req.params.itemcategoryid,
                {
                    itemcategoryname,
                    status,
                    imageUrl: req.file ? req.file.location : itemcategory.imageUrl,
                    updatedAt: new Date().toISOString()
                },
                { new: true }
            );

            const ItemModel = ownerDbConnection.model("Item", Item);
            await ItemModel.updateMany(
                { itemcategoryid: itemcategory.itemcategoryid },
                { itemcategoryname: updatedItemCategory.itemcategoryname }
            );

            return res.status(200).json(updatedItemCategory);
        });
    } catch (error) {
        console.log("Error updating Item Category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deleteitemcategory = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);

        const itemcategory = await ItemCategoryModel.findOne({ _id: req.params.itemcategoryId });
        if (!itemcategory) return res.status(404).json({ message: "Item Category not found" });

        if (itemcategory.imageUrl) await deleteImageFromS3(itemcategory.imageUrl, owner.dbName, "itemcategory");

        await ItemCategoryModel.deleteOne({ _id: req.params.itemcategoryId });
        return res.status(200).json({ message: "Item Category deleted successfully" });
    } catch (error) {
        console.log("Error deleting Item Category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_itemcategory, get_itemcategory_statustrue, additemcategory, edit_itemcategory, updateitemcategory_status, updateitemCategory, deleteitemcategory };