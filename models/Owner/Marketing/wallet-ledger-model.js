const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const walletLedgerSchema = new mongoose.Schema({
    ledgerId: {
        type: Number,
        required: true,
        unique: true,
    },
    accountId: {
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
    branchid: {
        type: Number,
        default: null,
    },
    ...STANDARD_CURRENCY_SCHEMA_FIELDS,
    customerid: {
        type: Number,
        default: null,
        index: true,
    },
    customerphone: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    type: {
        type: String,
        enum: [
            "cashback_earn",
            "redeem",
            "refund_credit",
            "order_refund",
            "deposit_refund",
            "clawback",
            "release",
            "expire",
        ],
        required: true,
    },
    amountDelta: {
        type: Number,
        required: true,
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
    // Tracks remaining unspent earn/credit currency on FIFO batches for redemption drain & expiry
    remainingBatchAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    expiresAt: {
        type: String,
        default: null,
    },
    expiryWarningSent: {
        type: Boolean,
        default: false,
    },
    ruleId: {
        type: Number,
        default: null,
    },
    ruleTitle: {
        type: String,
        default: "",
        trim: true,
    },
    orderId: {
        type: String,
        default: "",
    },
    orderno: {
        type: Number,
        default: null,
    },
    reservationId: {
        type: String,
        default: "",
    },
    reservationno: {
        type: Number,
        default: null,
    },
    channel: {
        type: String,
        default: "",
        trim: true,
    },
    reason: {
        type: String,
        default: "",
        trim: true,
    },
    performedByEmployeeId: {
        type: Number,
        default: null,
    },
    performedByEmployeeName: {
        type: String,
        default: "",
        trim: true,
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

walletLedgerSchema.index({ businessid: 1, customerphone: 1, createdAt: -1 });
walletLedgerSchema.index({ businessid: 1, remainingBatchAmount: 1, expiresAt: 1 });
walletLedgerSchema.index({ accountId: 1, remainingBatchAmount: 1, expiresAt: 1 });
walletLedgerSchema.index({ orderId: 1 });
walletLedgerSchema.index({ ruleId: 1, customerphone: 1 });

module.exports = walletLedgerSchema;
