const mongoose = require("mongoose");

const incomeExpenseCategorySchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    categoryid: { type: Number, required: true },
    categoryname: { type: String, required: true },
    type: {
        type: String,
        required: true,
        enum: ["expense", "income"]
    },
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "income_expense_categories" });

module.exports = incomeExpenseCategorySchema;