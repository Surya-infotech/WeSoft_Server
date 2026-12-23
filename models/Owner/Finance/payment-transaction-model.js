const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const paymentRefundSchema = new mongoose.Schema(
    {
        refundId: { type: String, required: true },
        providerRefundId: { type: String, default: "" },
        amount: { type: Number, required: true, min: 0 },
        reason: { type: String, default: "" },
        status: {
            type: String,
            enum: ["pending", "succeeded", "failed"],
            default: "succeeded",
        },
        refundedBy: { type: String, default: "" },
        refundedAt: { type: String, default: () => new Date().toISOString() },
    },
    { _id: false }
);

const paymentTransactionSchema = new mongoose.Schema({
    transactionRef: {
        type: String,
        required: true,
        unique: true,
    },
    idempotencyKey: {
        type: String,
        default: undefined,
    },
    purpose: {
        type: String,
        enum: ["order", "membership", "membership_renewal", "gift_card_purchase", "reservation_deposit"],
        required: true,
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
    fiscalyearid: {
        type: Number,
        required: true,
    },
    customerid: {
        type: Number,
        default: null,
    },
    customername: {
        type: String,
        default: "",
    },
    customerphone: {
        type: String,
        default: "",
    },
    channel: {
        type: String,
        enum: ["website", "user_app", "pos", "employee_app", "owner_panel"],
        default: "website",
    },
    provider: {
        type: String,
        enum: ["stripe", "razorpay", "paypal"],
        required: true,
    },
    mode: {
        type: String,
        enum: ["sandbox", "live"],
        default: "sandbox",
    },
    providerOrderId: {
        type: String,
        default: "",
    },
    providerSessionId: {
        type: String,
        default: "",
    },
    providerPaymentId: {
        type: String,
        default: "",
    },
    ...STANDARD_CURRENCY_SCHEMA_FIELDS,
    currency: {
        ...STANDARD_CURRENCY_SCHEMA_FIELDS.currency,
        required: true,
        default: "USD",
    },
    amount: {
        type: Number,
        required: true,
        min: 0,
    },
    refundedTotal: {
        type: Number,
        default: 0,
        min: 0,
    },
    status: {
        type: String,
        enum: ["created", "authorized", "paid", "failed", "expired", "refunded", "partially_refunded"],
        default: "created",
    },
    pendingPayload: {
        type: mongoose.Schema.Types.Mixed,
        default: null,
    },
    targetEntityId: {
        type: String,
        default: "",
    },
    failureReason: {
        type: String,
        default: "",
    },
    refunds: {
        type: [paymentRefundSchema],
        default: [],
    },
    webhookEventsProcessed: {
        type: [String],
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

paymentTransactionSchema.index({ ownerid: 1, businessid: 1, createdAt: -1 });
paymentTransactionSchema.index({ ownerid: 1, branchid: 1, fiscalyearid: 1, createdAt: -1 });
paymentTransactionSchema.index(
    { businessid: 1, idempotencyKey: 1 },
    { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);
paymentTransactionSchema.index({ provider: 1, providerOrderId: 1 });
paymentTransactionSchema.index({ provider: 1, providerSessionId: 1 });

module.exports = paymentTransactionSchema;