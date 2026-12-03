const mongoose = require("mongoose");

const paymentgatewaySchema = new mongoose.Schema({
    razorpay: {
        razorpay_key_id: {
            type: String,
            default: "",
        },
        razorpay_key_secret: {
            type: String,
            default: "",
        },
        razorpay_mode: {
            type: String,
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: true,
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
        paypal_mode: {
            type: String,
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: true,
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
        stripe_mode: {
            type: String,
            default: "sandbox",
        },
        status: {
            type: Boolean,
            default: true,
        },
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

const PaymentGateway = (db) => db.model("PaymentGateway", paymentgatewaySchema);

module.exports = PaymentGateway;