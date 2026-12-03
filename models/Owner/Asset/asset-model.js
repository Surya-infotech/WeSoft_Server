const mongoose = require("mongoose");

const assetSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    assetid: { type: Number, required: true },
    assetname: { type: String, required: true },
    assetcode: { type: String, default: "" },
    serialnumber: { type: String, default: "" },
    categoryid: { type: Number, required: false },
    category: { type: String, default: "" },
    branchid: { type: Number, required: true },
    branchname: { type: String, default: "" },
    originalbranchid: { type: Number },
    originalbranchname: { type: String, default: "" },
    originalcurrency: { type: String, default: "" },
    originalcurrencysymbol: { type: String, default: "" },
    originalcurrencyposition: { type: String, default: "left" },
    originaldecimal: { type: Number, default: 2 },
    originalthousandseparator: { type: String, default: "," },
    originaldecimalseparator: { type: String, default: "." },
    location: { type: String, default: "" },
    purchasecost: { type: Number, default: 0 },
    purchasedate: { type: String, default: "" },
    currency: { type: String, default: "" },
    currencysymbol: { type: String, default: "" },
    currencyposition: { type: String, default: "left" },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    warrantyexpiry: { type: String, default: "" },
    status: { 
        type: String, 
        enum: ["in_use", "in_storage", "under_maintenance", "under_repair", "in_transit", "damaged", "disposed"], 
        default: "in_use" 
    },
    notes: { type: String, default: "" },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "assets" });

module.exports = assetSchema;
