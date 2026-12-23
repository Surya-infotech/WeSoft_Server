const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const giftCardSchema = new mongoose.Schema({
    giftCardId: {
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
    issuedBranchId: {
        type: Number,
        default: null,
        index: true,
    },
    cardNumberLast4: {
        type: String,
        required: true,
        trim: true,
    },
    cardCodeHash: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    maskedCode: {
        type: String,
        required: true,
        trim: true,
    },
    qrToken: {
        type: String,
        required: true,
        index: true,
    },
    encryptedCardCode: {
        type: String,
        default: "",
        trim: true,
    },
    ...STANDARD_CURRENCY_SCHEMA_FIELDS,
    initialAmount: {
        type: Number,
        required: true,
        min: 0,
    },
    currentBalance: {
        type: Number,
        required: true,
        min: 0,
    },
    totalRedeemed: {
        type: Number,
        default: 0,
        min: 0,
    },
    purchaserCustomerId: {
        type: Number,
        default: null,
        index: true,
    },
    purchaserName: {
        type: String,
        default: "",
        trim: true,
    },
    purchaserEmail: {
        type: String,
        default: "",
        trim: true,
    },
    purchaserPhone: {
        type: String,
        default: "",
        trim: true,
        index: true,
    },
    deliveryStatus: {
        type: String,
        enum: ["pending", "sent", "claimed"],
        default: "pending",
    },
    claimedByCustomerId: {
        type: Number,
        default: null,
        index: true,
    },
    status: {
        type: String,
        enum: ["pending_payment", "active", "depleted", "frozen", "expired", "cancelled"],
        default: "pending_payment",
        index: true,
    },
    paymentMethod: {
        type: String,
        enum: ["Online", "Cash", "POS_Card"],
        default: "Online",
    },
    paymentTransactionId: {
        type: String,
        default: "",
        trim: true,
    },
    expiresAt: {
        type: String,
        default: null,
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

giftCardSchema.index({ businessid: 1, status: 1, createdAt: -1 });
giftCardSchema.index({ claimedByCustomerId: 1, businessid: 1 });

module.exports = giftCardSchema;
