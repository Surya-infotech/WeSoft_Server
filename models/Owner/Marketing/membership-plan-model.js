const mongoose = require("mongoose");

const itemAllowanceSchema = new mongoose.Schema(
    {
        itemid: { type: Number, required: true },
        itemname: { type: String, default: "", trim: true },
        maxQtyPerPeriod: { type: Number, default: 1, min: 1 },
        period: {
            type: String,
            enum: ["daily", "weekly", "monthly", "per_visit"],
            default: "monthly",
        },
    },
    { _id: false }
);

const membershipPlanSchema = new mongoose.Schema({
    planid: {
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
    country: {
        type: String,
        default: "",
        trim: true,
    },
    currencyid: {
        type: Number,
        default: null,
    },
    currency: {
        type: String,
        default: "",
        trim: true,
        uppercase: true,
    },
    currencysymbol: {
        type: String,
        default: "",
        trim: true,
    },
    currencyposition: {
        type: String,
        default: "",
        trim: true,
    },
    decimal: {
        type: Number,
        default: 2,
    },
    thousandseparator: {
        type: String,
        default: ",",
    },
    decimalseparator: {
        type: String,
        default: ".",
    },
    planname: {
        type: String,
        required: true,
        trim: true,
    },
    tagline: {
        type: String,
        default: "",
        trim: true,
    },
    badgeText: {
        type: String,
        default: "VIP",
        trim: true,
    },
    badgeColor: {
        type: String,
        default: "#0d9488",
        trim: true,
    },
    icon: {
        type: String,
        default: "crown",
        trim: true,
    },
    sortOrder: {
        type: Number,
        default: 0,
    },
    planLevel: {
        type: String,
        enum: ["business", "branch"],
        default: "business",
    },
    branchids: [
        {
            type: Number,
        },
    ],
    ordertypes: [
        {
            type: String,
            trim: true,
        },
    ],
    planType: {
        type: String,
        enum: ["paid", "tier_spend", "tier_visits"],
        default: "paid",
    },
    billingCycle: {
        type: String,
        enum: ["monthly", "quarterly", "yearly", "lifetime", "none"],
        default: "monthly",
    },
    durationDays: {
        type: Number,
        default: 30,
        min: 0,
    },
    price: {
        type: Number,
        default: 0,
        min: 0,
    },
    signupFee: {
        type: Number,
        default: 0,
        min: 0,
    },
    taxIds: [
        {
            type: Number,
        },
    ],
    minSpend: {
        type: Number,
        default: 0,
        min: 0,
    },
    minOrders: {
        type: Number,
        default: 0,
        min: 0,
    },
    lookbackDays: {
        type: Number,
        default: 365,
        min: 0,
    },
    tierRank: {
        type: Number,
        default: 0,
    },
    benefits: {
        discountType: {
            type: String,
            enum: ["percentage", "fixed"],
            default: "percentage",
        },
        discountValue: {
            type: Number,
            default: 0,
            min: 0,
        },
        maxDiscountAmount: {
            type: Number,
            default: 0,
            min: 0,
        },
        minOrderAmount: {
            type: Number,
            default: 0,
            min: 0,
        },
        freeDelivery: {
            type: Boolean,
            default: false,
        },
        freeDeliveryMinOrder: {
            type: Number,
            default: 0,
            min: 0,
        },
        priorityReservation: {
            type: Boolean,
            default: false,
        },
        allowCouponStacking: {
            type: Boolean,
            default: false,
        },
        monthlyDiscountLimit: {
            type: Number,
            default: 0,
            min: 0,
        },
    },
    itemAllowances: {
        type: [itemAllowanceSchema],
        default: [],
    },
    status: {
        type: Boolean,
        default: true,
    },
    termsAndConditions: {
        type: String,
        default: "",
        trim: true,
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

membershipPlanSchema.index({ ownerid: 1, businessid: 1, status: 1 });
membershipPlanSchema.index({ planLevel: 1, branchids: 1 });

module.exports = membershipPlanSchema;
