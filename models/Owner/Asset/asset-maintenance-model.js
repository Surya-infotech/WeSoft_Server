const mongoose = require("mongoose");

const assetMaintenanceSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    maintenanceid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    assetid: { type: Number, required: true },
    assetname: { type: String, default: "" },
    branchid: { type: Number, required: true },
    branchname: { type: String, default: "" },
    servicetype: {
        type: String,
        enum: ["preventive", "repair", "inspection", "upgrade"],
        default: "preventive"
    },
    servicedate: { type: String, required: true },
    servicecost: { type: Number, default: 0 },
    currency: { type: String, default: "" },
    currencysymbol: { type: String, default: "" },
    currencyposition: { type: String, default: "left" },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    vendorname: { type: String, default: "" },
    technicianname: { type: String, default: "" },
    description: { type: String, default: "" },
    nextduedate: { type: String, default: "" },
    statusafterservice: {
        type: String,
        enum: ["in_use", "in_storage", "under_maintenance", "in_transit", "damaged", "disposed"],
        default: "in_use"
    },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "asset_maintenances" });

module.exports = assetMaintenanceSchema;
