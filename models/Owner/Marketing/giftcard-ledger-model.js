const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const giftCardLedgerSchema = new mongoose.Schema({
    ledgerId: {
        type: Number,
        required: true,
        unique: true,
    },
    giftCardId: {
        type: Number,
        required: true,
        index: true,
    },
    ownerid: {
        type: Number,
        required: true,
        index: true,
    },
    businessid: {
        type: Number,
        required: true,
        index: true,
    },
    // Branch where this transaction occurred (issuedBranchId on issue, redeemingBranchId on redeem)
    branchid: {
        type: Number,
        default: null,
        index: true,
    },
    ...STANDARD_CURRENCY_SCHEMA_FIELDS,
    transactionType: {
        type: String,
        enum: [
            "issue",
            "redeem",
            "refund_credit",
            "release",
            "freeze",
            "unfreeze",
            "cancel",
            "expire",
            "manual_adjust",
        ],
        required: true,
    },
    amount: {
        type: Number,
        required: true,
        min: 0,
    },
    balanceBefore: {
        type: Number,
        required: true,
        min: 0,
    },
    balanceAfter: {
        type: Number,
        required: true,
        min: 0,
    },
    orderId: {
        type: String,
        default: "",
    },
    orderno: {
        type: Number,
        default: null,
    },
    channel: {
        type: String,
        default: "",
        trim: true,
    },
    paymentTransactionId: {
        type: String,
        default: "",
        trim: true,
    },
    employeeId: {
        type: Number,
        default: null,
    },
    employeeName: {
        type: String,
        default: "",
        trim: true,
    },
    reason: {
        type: String,
        default: "",
        trim: true,
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

giftCardLedgerSchema.index({ giftCardId: 1, createdAt: -1 });
giftCardLedgerSchema.index({ businessid: 1, branchid: 1, createdAt: -1 });
giftCardLedgerSchema.index({ orderId: 1 });

module.exports = giftCardLedgerSchema;
