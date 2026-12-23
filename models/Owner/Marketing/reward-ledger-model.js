const mongoose = require("mongoose");

const rewardLedgerSchema = new mongoose.Schema({
    ledgerId: {
        type: Number,
        required: true,
        unique: true,
    },
    accountId: {
        type: Number,
        default: null,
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
            "earn",
            "redeem",
            "expire",
            "release",
            "signup_bonus",
            "first_order_bonus",
            "birthday_bonus",
            "visit_bonus",
        ],
        required: true,
    },
    pointsDelta: {
        type: Number,
        required: true,
    },
    balanceAfter: {
        type: Number,
        required: true,
        min: 0,
    },
    // Tracks remaining unspent earn points on credit entries for FIFO deduction & expiry
    remainingBatchPoints: {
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
    rewardId: {
        type: String,
        default: "",
        trim: true,
    },
    rewardTitle: {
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

rewardLedgerSchema.index({ businessid: 1, customerphone: 1, createdAt: -1 });
rewardLedgerSchema.index({ businessid: 1, remainingBatchPoints: 1, expiresAt: 1 });
rewardLedgerSchema.index({ orderId: 1 });

module.exports = rewardLedgerSchema;
