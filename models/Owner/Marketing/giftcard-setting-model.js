const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const currencyConfigSchema = new mongoose.Schema(
    {
        ...STANDARD_CURRENCY_SCHEMA_FIELDS,
        currency: {
            ...STANDARD_CURRENCY_SCHEMA_FIELDS.currency,
            required: true,
        },
        presetAmounts: {
            type: [Number],
            default: [25, 50, 100, 200],
        },
        minCustomAmount: {
            type: Number,
            default: 10,
            min: 1,
        },
        maxCustomAmount: {
            type: Number,
            default: 1000,
            min: 1,
        },
    },
    { _id: false }
);

const giftCardSettingSchema = new mongoose.Schema({
    settingId: {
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
    businessname: {
        type: String,
        default: "",
        trim: true,
    },
    status: {
        type: Boolean,
        default: true,
    },
    presetAmounts: {
        type: [Number],
        default: [25, 50, 100, 200],
    },
    allowCustomAmount: {
        type: Boolean,
        default: true,
    },
    minCustomAmount: {
        type: Number,
        default: 10,
        min: 1,
    },
    maxCustomAmount: {
        type: Number,
        default: 1000,
        min: 1,
    },
    expiryDays: {
        type: Number,
        default: 0, // 0 = No Expiration
        min: 0,
    },
    currencyConfigs: {
        type: [currencyConfigSchema],
        default: [],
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

giftCardSettingSchema.index({ ownerid: 1, businessid: 1 }, { unique: true });
giftCardSettingSchema.index({ businessid: 1, status: 1 });

module.exports = giftCardSettingSchema;
