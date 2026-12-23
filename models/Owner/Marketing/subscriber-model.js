const mongoose = require("mongoose");

const subscriberSchema = new mongoose.Schema({
    subscriberid: {
        type: Number,
        required: true,
    },
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        required: true,
    },
    businessname: {
        type: String,
        default: "",
    },
    email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
    },
    status: {
        type: String,
        default: "Subscribed",
        enum: ["Subscribed", "Unsubscribed"],
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true,
    },
});

module.exports = subscriberSchema;
