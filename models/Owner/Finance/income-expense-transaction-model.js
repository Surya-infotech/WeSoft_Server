const mongoose = require("mongoose");

const incomeExpenseTransactionSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    transactionid: { type: Number, required: true },
    branchid: { type: Number, required: true },
    branchname: { type: String, required: true },
    fiscalyearid: { type: Number },
    type: {
        type: String,
        required: true,
        enum: ["expense", "income"]
    },
    categoryid: { type: Number, required: true },
    categoryname: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "" },
    currencysymbol: { type: String, default: "" },
    currencyposition: { type: String, default: "before" },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    paymentmethod: {
        type: String,
        default: "Cash",
        enum: ["Cash", "UPI", "Cheque", "Bank Transfer", "Card"]
    },
    transactiondate: { type: String, required: true },
    paidtoorreceivedfrom: { type: String, default: "" },
    referenceno: { type: String, default: "" },
    notes: { type: String, default: "" },
    createdby: { type: String, default: "" },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "income_expense_transactions" });

module.exports = incomeExpenseTransactionSchema;