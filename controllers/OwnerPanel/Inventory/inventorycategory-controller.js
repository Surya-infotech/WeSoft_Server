const Category = require("../../../models/Owner/Inventory/category-model");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_inventory_categories = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);

        const result = await paginateQuery(CategoryModel, req.query, {
            baseFilter: { ownerid: owner.ownerid },
            searchFields: ["categoryname", "description"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching inventory categories:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_inventory_categories_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);
        const categories = await CategoryModel.find({ ownerid: owner.ownerid, status: true }).sort({ categoryname: 1 });
        return res.status(200).json(categories);
    } catch (error) {
        console.error("Error fetching active inventory categories:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_inventory_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { categoryname } = req.body;
        if (!categoryname || !categoryname.trim()) {
            return res.status(400).json({ message: "Category name is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);

        const existingCategory = await CategoryModel.findOne({
            ownerid: owner.ownerid,
            categoryname: { $regex: new RegExp(`^${categoryname.trim()}$`, "i") }
        });
        if (existingCategory) {
            return res.status(400).json({ message: "Category name already exists" });
        }

        const maxAreaId = await CategoryModel.findOne().sort({ categoryid: -1 });
        const nextAreaId = maxAreaId ? parseInt(maxAreaId.categoryid) + 1 : 1;
        const now = new Date().toISOString();

        const newCategory = new CategoryModel({
            ownerid: owner.ownerid,
            categoryid: nextAreaId,
            categoryname: categoryname.trim(),
            status: true,
            createdAt: now,
            updatedAt: now
        });

        await newCategory.save();
        return res.status(201).json(newCategory);
    } catch (error) {
        console.error("Error adding inventory category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_inventory_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);
        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        return res.status(200).json(category);
    } catch (error) {
        console.error("Error fetching inventory category details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_inventory_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { categoryname, status } = req.body;
        if (!categoryname || !categoryname.trim()) {
            return res.status(400).json({ message: "Category name is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        const duplicate = await CategoryModel.findOne({
            ownerid: owner.ownerid,
            categoryid: { $ne: category.categoryid },
            categoryname: { $regex: new RegExp(`^${categoryname.trim()}$`, "i") }
        });
        if (duplicate) return res.status(400).json({ message: "Category name already exists" });

        const oldCategoryName = category.categoryname;
        const newCategoryName = categoryname.trim();

        category.categoryname = newCategoryName;
        if (status !== undefined) {
            category.status = Boolean(status);
        }
        category.updatedAt = new Date().toISOString();

        await category.save();

        // Update category name in all ingredients belonging to this category
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { categoryid: category.categoryid },
                    { category: oldCategoryName }
                ]
            },
            {
                $set: {
                    category: newCategoryName,
                    categoryid: category.categoryid,
                    updatedAt: new Date().toISOString()
                }
            }
        );

        return res.status(200).json(category);
    } catch (error) {
        console.error("Error updating inventory category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_inventory_category_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);
        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        category.status = req.body.status !== undefined ? req.body.status : !category.status;
        category.updatedAt = new Date().toISOString();
        await category.save();

        return res.status(200).json(category);
    } catch (error) {
        console.error("Error updating inventory category status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_inventory_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("InventoryCategory", Category);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        await CategoryModel.deleteOne({ _id: category._id });

        // Remove category from all ingredients belonging to this category
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        await IngredientModel.updateMany(
            {
                ownerid: owner.ownerid,
                $or: [
                    { categoryid: category.categoryid },
                    { category: category.categoryname }
                ]
            },
            {
                $set: {
                    category: "",
                    categoryid: null,
                    updatedAt: new Date().toISOString()
                }
            }
        );

        return res.status(200).json({ message: "Category deleted successfully" });
    } catch (error) {
        console.error("Error deleting inventory category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_inventory_categories,
    get_inventory_categories_statustrue,
    add_inventory_category,
    edit_inventory_category,
    update_inventory_category,
    update_inventory_category_status,
    delete_inventory_category
};