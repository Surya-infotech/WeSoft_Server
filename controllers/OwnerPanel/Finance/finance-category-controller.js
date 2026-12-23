const CategorySchema = require("../../../models/Owner/Finance/income-expense-category-model");
const TransactionSchema = require("../../../models/Owner/Finance/income-expense-transaction-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_finance_categories = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const result = await paginateQuery(CategoryModel, req.query, {
            baseFilter: { ownerid: owner.ownerid },
            searchFields: ["categoryname", "type", "description"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching finance categories:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_finance_categories_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const categories = await CategoryModel.find({ ownerid: owner.ownerid, status: true }).sort({ categoryname: 1 });
        return res.status(200).json(categories);
    } catch (error) {
        console.error("Error fetching active finance categories:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_finance_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { categoryname, type } = req.body;
        if (!categoryname || !categoryname.trim()) {
            return res.status(400).json({ message: "Category name is required" });
        }
        const categoryType = type && ["expense", "income"].includes(type) ? type : "expense";

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const existingCategory = await CategoryModel.findOne({
            ownerid: owner.ownerid,
            categoryname: { $regex: new RegExp(`^${categoryname.trim()}$`, "i") },
            type: categoryType
        });

        if (existingCategory) {
            return res.status(400).json({ message: "Category name already exists" });
        }

        const maxCategoryId = await CategoryModel.findOne({ ownerid: owner.ownerid }).sort({ categoryid: -1 });
        const categoryId = maxCategoryId ? parseInt(maxCategoryId.categoryid) + 1 : 1;
        const now = new Date().toISOString();

        const newCategory = new CategoryModel({
            ownerid: owner.ownerid,
            categoryid: categoryId,
            categoryname: categoryname.trim(),
            type: categoryType,
            status: true,
            createdAt: now,
            updatedAt: now
        });

        await newCategory.save();
        return res.status(201).json(newCategory);
    } catch (error) {
        console.error("Error adding finance category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_finance_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });
        return res.status(200).json(category);
    } catch (error) {
        console.error("Error fetching finance category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_finance_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { categoryname, type, status } = req.body;
        if (!categoryname || !categoryname.trim()) {
            return res.status(400).json({ message: "Category name is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        const targetType = type && ["expense", "income"].includes(type) ? type : category.type;

        const duplicate = await CategoryModel.findOne({
            ownerid: owner.ownerid,
            _id: { $ne: category._id },
            categoryname: { $regex: new RegExp(`^${categoryname.trim()}$`, "i") },
            type: targetType
        });

        if (duplicate) {
            return res.status(400).json({ message: "Category name already exists" });
        }

        category.categoryname = categoryname.trim();
        if (type && ["expense", "income"].includes(type)) {
            category.type = type;
        }
        if (status !== undefined) {
            category.status = Boolean(status);
        }
        category.updatedAt = new Date().toISOString();

        await category.save();

        // Update categoryname in transactions
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);
        await TransactionModel.updateMany(
            { ownerid: owner.ownerid, categoryid: category.categoryid },
            { $set: { categoryname: category.categoryname } }
        );

        return res.status(200).json(category);
    } catch (error) {
        console.error("Error updating finance category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_finance_category_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        category.status = req.body.status !== undefined ? req.body.status : !category.status;
        category.updatedAt = new Date().toISOString();
        await category.save();

        return res.status(200).json(category);
    } catch (error) {
        console.error("Error updating finance category status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_finance_category = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const CategoryModel = ownerDbConnection.model("IncomeExpenseCategory", CategorySchema);
        const TransactionModel = ownerDbConnection.model("IncomeExpenseTransaction", TransactionSchema);

        const category = await CategoryModel.findOne({ ownerid: owner.ownerid, _id: req.params.categoryId });
        if (!category) return res.status(404).json({ message: "Category not found" });

        const transactionCount = await TransactionModel.countDocuments({ ownerid: owner.ownerid, categoryid: category.categoryid });

        if (transactionCount > 0) {
            return res.status(400).json({
                message: `Cannot delete category because it is used in ${transactionCount} transaction(s). You can deactivate it instead.`
            });
        }

        await CategoryModel.deleteOne({ _id: category._id });
        return res.status(200).json({ message: "Category deleted successfully" });
    } catch (error) {
        console.error("Error deleting finance category:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_finance_categories,
    get_finance_categories_statustrue,
    add_finance_category,
    edit_finance_category,
    update_finance_category,
    update_finance_category_status,
    delete_finance_category
};