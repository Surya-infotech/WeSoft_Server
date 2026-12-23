const mongoose = require("mongoose");

const membershipPaymentHistorySchema = new mongoose.Schema(
    {
        transactionRef: { type: String, default: "" },
        fiscalyearid: { type: Number, default: null },
        branchid: { type: Number, default: null },
        invoiceNo: { type: String, default: "" },
        amount: { type: Number, default: 0, min: 0 },
        taxAmount: { type: Number, default: 0, min: 0 },
        totalAmount: { type: Number, default: 0, min: 0 },
        paymentMethod: { type: String, default: "Cash" },
        provider: { type: String, default: "" },
        providerPaymentId: { type: String, default: "" },
        paymentStatus: { type: String, default: "Paid" },
        paidAt: { type: String, default: () => new Date().toISOString() },
        collectedByEmployeeName: { type: String, default: "" },
    },
    { _id: false }
);

const membershipAllowanceUsageSchema = new mongoose.Schema(
    {
        itemid: { type: Number, required: true },
        periodKey: { type: String, required: true },
        usedQty: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

const membershipRedemptionLogSchema = new mongoose.Schema(
    {
        orderId: { type: String, default: "" },
        orderno: { type: Number, default: null },
        branchid: { type: Number, default: null },
        channel: { type: String, default: "" },
        discountamount: { type: Number, default: 0, min: 0 },
        allowanceSavings: { type: Number, default: 0, min: 0 },
        ordertotal: { type: Number, default: 0, min: 0 },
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

const membershipEligibleBranchSchema = new mongoose.Schema(
    {
        branchid: { type: Number, required: true },
        branchname: { type: String, default: "", trim: true },
    },
    { _id: false }
);

const membershipItemAllowanceSchema = new mongoose.Schema(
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

const membershipTaxDetailSchema = new mongoose.Schema(
    {
        taxid: { type: Number, required: true },
        taxname: { type: String, default: "", trim: true },
        taxtype: {
            type: String,
            enum: ["fixed", "percentage"],
            default: "percentage",
        },
        taxcomputation: {
            type: String,
            enum: ["inclusive", "exclusive"],
            default: "exclusive",
        },
        price: { type: Number, default: 0, min: 0 },
        calculatedAmount: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

const customerMembershipSchema = new mongoose.Schema({
    membershipid: {
        type: Number,
        required: true,
        unique: true,
    },
    memberCode: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        uppercase: true,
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
    branchid: {
        type: Number,
        default: null,
    },
    branchname: {
        type: String,
        default: "",
        trim: true,
    },
    customerid: {
        type: Number,
        default: null,
        index: true,
    },
    customername: {
        type: String,
        required: true,
        trim: true,
    },
    customerphone: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    customeremail: {
        type: String,
        default: "",
        trim: true,
    },
    planid: {
        type: Number,
        required: true,
        index: true,
    },
    planname: { type: String, default: "", trim: true },
    tagline: { type: String, default: "", trim: true },
    planType: {
        type: String,
        enum: ["paid", "tier_spend", "tier_visits"],
        default: "paid",
    },
    planLevel: {
        type: String,
        enum: ["business", "branch"],
        default: "business",
    },
    branchids: { type: [Number], default: [] },
    eligibleBranches: { type: [membershipEligibleBranchSchema], default: [] },
    ordertypes: { type: [String], default: [] },
    billingCycle: { type: String, default: "monthly" },
    durationDays: { type: Number, default: 0, min: 0 },
    price: { type: Number, default: 0, min: 0 },
    signupFee: { type: Number, default: 0, min: 0 },
    taxes: { type: [membershipTaxDetailSchema], default: [] },
    minSpend: { type: Number, default: 0, min: 0 },
    minOrders: { type: Number, default: 0, min: 0 },
    lookbackDays: { type: Number, default: 0, min: 0 },
    badgeText: { type: String, default: "VIP", trim: true },
    badgeColor: { type: String, default: "#0d9488", trim: true },
    icon: { type: String, default: "crown", trim: true },
    country: { type: String, default: "", trim: true },
    currency: { type: String, default: "", trim: true, uppercase: true },
    currencysymbol: { type: String, default: "", trim: true },
    currencyposition: { type: String, default: "", trim: true },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    benefits: { type: mongoose.Schema.Types.Mixed, default: {} },
    itemAllowances: { type: [membershipItemAllowanceSchema], default: [] },
    termsAndConditions: { type: String, default: "" },
    status: {
        type: String,
        enum: ["active", "scheduled", "pending_payment", "expired"],
        default: "active",
    },
    enrollmentChannel: {
        type: String,
        enum: ["pos", "website", "user_app", "employee_app", "owner_panel", "auto_tier"],
        default: "owner_panel",
    },
    startDate: {
        type: String,
        default: () => new Date().toISOString(),
    },
    endDate: {
        type: String,
        default: null,
    },
    gatewayProvider: {
        type: String,
        enum: ["stripe", "razorpay", "paypal", "cash", "pos_terminal", "free"],
        default: "cash",
    },
    paymentHistory: {
        type: [membershipPaymentHistorySchema],
        default: [],
    },
    allowanceUsage: {
        type: [membershipAllowanceUsageSchema],
        default: [],
    },
    totalSavedAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    memberOrdersCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    redemptionLogs: {
        type: [membershipRedemptionLogSchema],
        default: [],
    },
    renewalRemindersSent: {
        d7: { type: Boolean, default: false },
        d1: { type: Boolean, default: false },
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

customerMembershipSchema.index({ ownerid: 1, businessid: 1, status: 1 });
customerMembershipSchema.index({ businessid: 1, customerid: 1, status: 1 });
customerMembershipSchema.index({ businessid: 1, customerphone: 1, status: 1 });
customerMembershipSchema.index({ customerid: 1, createdAt: -1 });

module.exports = customerMembershipSchema;