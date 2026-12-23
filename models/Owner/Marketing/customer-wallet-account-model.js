const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const customerWalletAccountSchema = new mongoose.Schema({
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
    ...STANDARD_CURRENCY_SCHEMA_FIELDS,
    availableBalance: {
        type: Number,
        default: 0,
        min: 0,
    },
    lifetimeCashbackEarned: {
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
    lastActivityAt: {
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

customerWalletAccountSchema.index({ businessid: 1, customerphone: 1, currency: 1 }, { unique: true });
customerWalletAccountSchema.index({ ownerid: 1, businessid: 1 });
customerWalletAccountSchema.index({ customerid: 1, businessid: 1 });

module.exports = customerWalletAccountSchema;
