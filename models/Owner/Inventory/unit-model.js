const mongoose = require("mongoose");

const unitSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    unitid: { type: Number, required: true },
    unitname: { type: String, required: true },
    unitsymbol: { type: String, required: true },
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "inventoryunits" });

module.exports = unitSchema;