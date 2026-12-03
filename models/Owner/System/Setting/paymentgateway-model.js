const mongoose = require("mongoose");

const ownerPaymentGatewaySchema = new mongoose.Schema({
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
    razorpay: {
        razorpay_key_id: {
            type: String,
            default: "",
        },
        razorpay_key_secret: {
            type: String,
            default: "",
        },
        razorpay_webhook_secret: {
            type: String,
            default: "",
        },
        razorpay_mode: {
            type: String,
            enum: ["sandbox", "live"],
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: false,
        },
    },
    stripe: {
        stripe_publishable_key: {
            type: String,
            default: "",
        },
        stripe_secret_key: {
            type: String,
            default: "",
        },
        stripe_webhook_secret: {
            type: String,
            default: "",
        },
        stripe_mode: {
            type: String,
            enum: ["sandbox", "live"],
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: false,
        },
    },
    paypal: {
        paypal_client_id: {
            type: String,
            default: "",
        },
        paypal_secret_key: {
            type: String,
            default: "",
        },
        paypal_webhook_id: {
            type: String,
            default: "",
        },
        paypal_mode: {
            type: String,
            enum: ["sandbox", "live"],
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: false,
        },
    },
    updatedBy: {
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

ownerPaymentGatewaySchema.index({ ownerid: 1, businessid: 1 }, { unique: true });

module.exports = ownerPaymentGatewaySchema;