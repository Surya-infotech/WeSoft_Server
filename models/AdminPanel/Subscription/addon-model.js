const mongoose = require("mongoose");

const addonSchema = new mongoose.Schema({
    addonid: {
        type: Number,
        required: true
    },
    addonname: {
        type: String,
        required: true
    },
    addontype: {
        type: String,
        enum: ["limit", "module"],
        required: true
    },
    pagename: {
        type: String,
    },
    pagelimit: {
        type: Number,
    },
    modules: {
        inventory: { type: Boolean, default: false },
        finance: { type: Boolean, default: false },
        hrms: { type: Boolean, default: false },
        assetmanagement: { type: Boolean, default: false },
        coupon: { type: Boolean, default: false },
        membership: { type: Boolean, default: false },
        rewards: { type: Boolean, default: false },
        giftcards: { type: Boolean, default: false },
        cashback: { type: Boolean, default: false },
        tablereservation: { type: Boolean, default: false },
        aiassistant: { type: Boolean, default: false },
    },
    duration: {
        type: String,
        required: true,
    },
    durationvalue: {
        type: Number,
        required: true,
    },
    price: {
        type: Number,
    },
    status: {
        type: Boolean,
        default: true
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true
    }
});

const Addon = (db) => db.model("Addon", addonSchema);

module.exports = Addon;