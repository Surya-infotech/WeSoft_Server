const mongoose = require("mongoose");

const stockLedgerSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    fiscalyearid:{type:Number,required:true},
    branchid: { type: Number, required: true },
    ingredientid: { type: Number, required: true },
    ingredientname: { type: String, required: true },
    transactiontype: { 
        type: String, 
        enum: [
            "PURCHASE", 
            "PURCHASE_UPDATE",
            "PURCHASE_CANCELLED",
            "KOT_DEDUCTION", 
            "KOT_CANCEL_RETURN", 
            "TRANSFER_OUT", 
            "TRANSFER_IN", 
            "WASTAGE", 
            "ADJUSTMENT"
        ], 
        required: true 
    },
    quantitychange: { type: Number, required: true },
    balanceafter: { type: Number, required: true },
    baseunit: { type: String, required: true },
    referenceno: { type: String, default: "" },
    reason: { type: String, default: "" },
    createdat: { type: String, required: true }
}, { collection: "stockledgers" });

stockLedgerSchema.index({ ownerid: 1, branchid: 1, ingredientid: 1, createdat: -1 });

module.exports = stockLedgerSchema;