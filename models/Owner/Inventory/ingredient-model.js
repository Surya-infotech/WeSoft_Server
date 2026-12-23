const mongoose = require("mongoose");

const ingredientSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    ingredientid: { type: Number, required: true },
    ingredientname: { type: String, required: true },
    ingredientcode: { type: String, default: "" },
    barcode: { type: String, default: "", trim: true },
    barcodes: [
        {
            code: { type: String, required: true, trim: true },
            unitSymbol: { type: String, default: "", trim: true },
            conversionFactor: { type: Number, default: 1, min: 0.0001 },
            label: { type: String, default: "", trim: true }
        }
    ],
    categoryid: { type: Number, required: false },
    category: { type: String, default: "" },
    unitid: { type: Number, required: false },
    baseunit: { type: String, default: "" },
    branchstocks: [
        {
            branchid: { type: Number, required: true },
            businessid: { type: Number, required: false },
            branchname: { type: String, required: true },
            businessname: { type: String, required: false },
            currency: { type: String, required: false },
            currencysymbol: { type: String, required: false },
            currencyposition: { type: String, required: false },
            decimal: { type: Number, required: false },
            thousandseparator: { type: String, required: false },
            decimalseparator: { type: String, required: false },
            currentstock: { type: Number, default: 0 },
            lowstockthreshold: { type: Number, default: 1000 },
            costperbaseunit: { type: Number, default: 0 }
        }
    ],
    conversions: [
        {
            unitname: { type: String, required: true },
            unitsymbol: { type: String, required: true },
            conversionfactor: { type: Number, required: true, default: 1 },
            baseunit: { type: String, required: true }
        }
    ],
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "ingredients" });

ingredientSchema.index({ ownerid: 1, ingredientid: 1 });
ingredientSchema.index({ ownerid: 1, barcode: 1 });
ingredientSchema.index({ ownerid: 1, "barcodes.code": 1 });

module.exports = ingredientSchema;