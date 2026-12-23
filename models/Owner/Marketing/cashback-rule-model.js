const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const happyHoursSchema = new mongoose.Schema(
    {
        enabled: {
            type: Boolean,
            default: false,
        },
        days: {
            type: [Number], // 0 (Sunday) - 6 (Saturday)
            default: [],
        },
        startTime: {
            type: String, // HH:mm
            default: "00:00",
            trim: true,
        },
        endTime: {
            type: String, // HH:mm
            default: "23:59",
            trim: true,
        },
    },
    { _id: false }
);

const currencyConfigSchema = new mongoose.Schema(
    {
        ...STANDARD_CURRENCY_SCHEMA_FIELDS,
        currency: {
            ...STANDARD_CURRENCY_SCHEMA_FIELDS.currency,
            required: true,
        },
        rewardValue: {
            type: Number,
            default: 0,
            min: 0,
        },
        maxCashbackPerOrder: {
            type: Number,
            default: 0,
            min: 0,
        },
        minOrderAmount: {
            type: Number,
            default: 0,
            min: 0,
        },
    },
    { _id: false }
);

const cashbackRuleSchema = new mongoose.Schema({
    ruleId: {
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
    title: {
        type: String,
        required: true,
        trim: true,
    },
    status: {
        type: Boolean,
        default: true,
        index: true,
    },
    level: {
        type: String,
        enum: ["business", "branch"],
        default: "business",
    },
    branchids: [
        {
            type: Number,
        },
    ],
    rewardType: {
        type: String,
        enum: ["percentage", "fixed"],
        default: "percentage",
    },
    rewardValue: {
        type: Number,
        required: true,
        min: 0,
    },
    maxCashbackPerOrder: {
        type: Number,
        default: 0, // 0 = no cap
        min: 0,
    },
    minOrderAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    currencyConfigs: {
        type: [currencyConfigSchema],
        default: [],
    },
    firstOrderOnly: {
        type: Boolean,
        default: false,
    },
    maxUsesPerCustomer: {
        type: Number,
        default: 0, // 0 = unlimited
        min: 0,
    },
    validFromUtc: {
        type: String,
        default: null,
    },
    validUntilUtc: {
        type: String,
        default: null,
    },
    happyHours: {
        type: happyHoursSchema,
        default: () => ({ enabled: false, days: [], startTime: "00:00", endTime: "23:59" }),
    },
    cashbackExpiryDays: {
        type: Number,
        default: 90, // 0 = never expires
        min: 0,
    },
    priority: {
        type: Number,
        default: 100,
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

cashbackRuleSchema.index({ businessid: 1, status: 1, priority: -1 });
cashbackRuleSchema.index({ level: 1, branchids: 1 });

module.exports = cashbackRuleSchema;
