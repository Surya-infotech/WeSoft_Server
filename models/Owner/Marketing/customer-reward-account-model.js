const mongoose = require("mongoose");

const customerRewardAccountSchema = new mongoose.Schema({
    accountId: {
        type: Number,
        required: true,
        unique: true,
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
    customerid: {
        type: Number,
        default: null,
        index: true,
    },
    customername: {
        type: String,
        default: "",
        trim: true,
    },
    customerphone: {
        type: String,
        required: true,
        trim: true,
    },
    customeremail: {
        type: String,
        default: "",
        trim: true,
    },
    availablePoints: {
        type: Number,
        default: 0,
        min: 0,
    },
    pendingPoints: {
        type: Number,
        default: 0,
        min: 0,
    },
    lifetimeEarned: {
        type: Number,
        default: 0,
        min: 0,
    },
    lifetimeRedeemed: {
        type: Number,
        default: 0,
        min: 0,
    },
    lifetimeExpired: {
        type: Number,
        default: 0,
        min: 0,
    },
    qualifyingOrdersCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    signupBonusAwarded: {
        type: Boolean,
        default: false,
    },
    lastActivityAt: {
        type: String,
        default: "",
    },
    lastBirthdayBonusYear: {
        type: Number,
        default: null,
    },
    lastBirthdayBonusAt: {
        type: String,
        default: "",
    },
    lastInactivityWarningAt: {
        type: String,
        default: "",
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
    updatedAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

customerRewardAccountSchema.index({ businessid: 1, customerphone: 1 }, { unique: true });
customerRewardAccountSchema.index({ ownerid: 1, businessid: 1 });
customerRewardAccountSchema.index({ customerid: 1, businessid: 1 });

module.exports = customerRewardAccountSchema;
