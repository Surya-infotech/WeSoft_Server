const mongoose = require("mongoose");

const stockAdjustmentSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    adjustmentid: { type: Number, required: true },
    branchid: { type: Number, required: true },
    branchname: { type: String, required: true },
    ingredientid: { type: Number, required: true },
    ingredientname: { type: String, required: true },
    adjustmenttype: { 
        type: String, 
        enum: ["WASTAGE", "EXPIRED", "DAMAGE", "COUNT_CORRECTION_ADD", "COUNT_CORRECTION_SUB"], 
        required: true 
    },
    quantity: { type: Number, required: true },
    baseunit: { type: String, required: true },
    reason: { type: String, required: true },
    adjustedby: { type: String, default: "" },
    createdAt: { type: String, required: true }
}, { collection: "stockadjustments" });

module.exports = stockAdjustmentSchema;