const mongoose = require("mongoose");

const branchRateOverrideSchema = new mongoose.Schema(
    {
        branchid: {
            type: Number,
            required: true,
        },
        enabled: {
            type: Boolean,
            default: true,
        },
        pointsPerCurrencyUnit: {
            type: Number,
            min: 0,
            default: null,
        },
        currencyUnitAmount: {
            type: Number,
            min: 0.01,
            default: null,
        },
        minOrderAmountToEarn: {
            type: Number,
            min: 0,
            default: null,
        },
        pointsPerDiscountUnit: {
            type: Number,
            min: 1,
            default: null,
        },
        discountValuePerUnit: {
            type: Number,
            min: 0,
            default: null,
        },
    },
    { _id: false }
);

const rewardProgramSchema = new mongoose.Schema({
    programId: {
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

    // Earn Rules
    pointsPerCurrencyUnit: {
        type: Number,
        default: 1,
        min: 0,
    },
    currencyUnitAmount: {
        type: Number,
        default: 1,
        min: 0.01,
    },
    earnRounding: {
        type: String,
        enum: ["floor", "round", "ceil"],
        default: "floor",
    },
    earnBasis: {
        type: String,
        enum: ["subtotal_after_discount", "subtotal", "grand_total"],
        default: "subtotal_after_discount",
    },
    minOrderAmountToEarn: {
        type: Number,
        default: 0,
        min: 0,
    },
    signupBonusPoints: {
        type: Number,
        default: 0,
        min: 0,
    },
    firstOrderBonusPoints: {
        type: Number,
        default: 0,
        min: 0,
    },
    birthdayBonusPoints: {
        type: Number,
        default: 0,
        min: 0,
    },
    visitMilestoneEveryNOrders: {
        type: Number,
        default: 0,
        min: 0,
    },
    visitMilestoneBonusPoints: {
        type: Number,
        default: 0,
        min: 0,
    },

    // Burn / Redemption Rules
    pointsPerDiscountUnit: {
        type: Number,
        default: 100,
        min: 1,
    },
    discountValuePerUnit: {
        type: Number,
        default: 5,
        min: 0,
    },
    minPointsToRedeem: {
        type: Number,
        default: 0,
        min: 0,
    },
    maxPointsPerOrder: {
        type: Number,
        default: 0,
        min: 0,
    },
    maxDiscountPercentOfSubtotal: {
        type: Number,
        default: 50,
        min: 0,
        max: 100,
    },
    allowStackWithCoupon: {
        type: Boolean,
        default: false,
    },
    allowStackWithMembership: {
        type: Boolean,
        default: true,
    },
    branchRateOverrides: {
        type: [branchRateOverrideSchema],
        default: [],
    },

    // Expiry Rules
    expiryEnabled: {
        type: Boolean,
        default: false,
    },
    expiryMode: {
        type: String,
        enum: ["per_earn_batch", "inactivity"],
        default: "per_earn_batch",
    },
    expiryDaysFromEarnOrActivity: {
        type: Number,
        default: 365,
        min: 1,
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

rewardProgramSchema.index({ ownerid: 1, businessid: 1 });
rewardProgramSchema.index({ businessid: 1, status: 1 });

module.exports = rewardProgramSchema;
