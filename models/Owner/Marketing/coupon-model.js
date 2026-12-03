const mongoose = require("mongoose");

const redemptionLogSchema = new mongoose.Schema(
    {
        orderId: { type: String, default: "" },
        orderno: { type: Number, default: null },
        branchid: { type: Number, default: null },
        customerid: { type: Number, default: null },
        customername: { type: String, default: "" },
        customerphone: { type: String, default: "" },
        channel: { type: String, default: "" },
        discountamount: { type: Number, default: 0 },
        ordersubtotal: { type: Number, default: 0 },
        ordertotal: { type: Number, default: 0 },
        status: {
            type: String,
            enum: ["redeemed", "released"],
            default: "redeemed",
        },
        redeemedAt: { type: String, default: "" },
        releasedAt: { type: String, default: "" },
    },
    { _id: false }
);

const orderCouponSchema = new mongoose.Schema({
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
    couponid: {
        type: Number,
        required: true,
        unique: true,
    },
    couponcode: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        uppercase: true,
    },
    couponname: {
        type: String,
        required: true,
        trim: true,
    },
    description: {
        type: String,
        default: "",
        trim: true,
    },
    couponLevel: {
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
    channels: [
        {
            type: String,
            enum: ["website", "user_app", "pos", "employee_app"],
        },
    ],
    discounttype: {
        type: String,
        enum: ["percentage", "fixed"],
        required: true,
        default: "percentage",
    },
    discountvalue: {
        type: Number,
        required: true,
        min: 0,
    },
    maxdiscountamount: {
        type: Number,
        default: 0,
        min: 0,
    },
    minorderamount: {
        type: Number,
        default: 0,
        min: 0,
    },
    startDate: {
        type: String,
        required: true,
    },
    endDate: {
        type: String,
        required: true,
    },
    usageLimitType: {
        type: String,
        enum: ["unlimited", "limited"],
        default: "unlimited",
    },
    usageLimit: {
        type: Number,
        default: 0,
        min: 0,
    },
    usedCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    perCustomerLimit: {
        type: Number,
        default: 1,
        min: 0,
    },
    showOnFrontend: {
        type: Boolean,
        default: true,
    },
    eligibility: {
        type: String,
        enum: ["all", "members_only"],
        default: "all",
    },
    allowedMembershipPlanIds: [
        {
            type: Number,
        },
    ],
    status: {
        type: Boolean,
        default: true,
    },
    redemptionLogs: {
        type: [redemptionLogSchema],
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

orderCouponSchema.index({ businessid: 1, status: 1 });
orderCouponSchema.index({ couponLevel: 1, branchids: 1 });

module.exports = orderCouponSchema;