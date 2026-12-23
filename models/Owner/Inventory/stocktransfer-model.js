const mongoose = require("mongoose");

const stockTransferSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    transferid: { type: Number, required: true },
    transferno: { type: String, required: true },
    frombranchid: { type: Number, required: true },
    frombranchname: { type: String, required: true },
    tobranchid: { type: Number, required: true },
    tobranchname: { type: String, required: true },
    items: [
        {
            ingredientid: { type: Number, required: true },
            ingredientname: { type: String, required: true },
            quantity: { type: Number, required: true },
            baseunit: { type: String, required: true },
            receivedquantity: { type: Number, default: 0 },
            rejectedquantity: { type: Number, default: 0 },
            rejectreason: { type: String, default: "" },
            itemstatus: { type: String, default: "" }
        }
    ],
    status: {
        type: String,
        enum: ["Pending", "Dispatched", "Received", "Cancelled", "Rejected"],
        default: "Pending"
    },
    createdby: { type: String, default: "" },
    statushistory: [
        {
            status: { type: String, required: true },
            createdat: { type: String, required: true },
            createdby: { type: String, default: "" }
        }
    ],
    notes: { type: String, default: "" },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "stocktransfers" });

module.exports = stockTransferSchema;