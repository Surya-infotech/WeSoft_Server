const mongoose = require("mongoose");

const assetTransferSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    transferid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    assetid: { type: Number, required: true },
    assetname: { type: String, default: "" },
    frombranchid: { type: Number, required: true },
    frombranchname: { type: String, default: "" },
    tobranchid: { type: Number, required: true },
    tobranchname: { type: String, default: "" },
    transferdate: { type: String, required: true },
    receiveddate: { type: String, default: "" },
    reason: { type: String, default: "" },
    status: {
        type: String,
        enum: ["dispatched", "received", "cancelled"],
        default: "dispatched"
    },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "asset_transfers" });

module.exports = assetTransferSchema;
