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
        hrms: { type: Boolean, default: false },
        assetmanagement: { type: Boolean, default: false },
        coupon: { type: Boolean, default: false },
        membership: { type: Boolean, default: false },
        rewards: { type: Boolean, default: false },
        giftcoupon: { type: Boolean, default: false },
        tablereservation: { type: Boolean, default: false },
    },
    duration: {
        type: String,
        require: true,
    },
    durationvalue: {
        type: Number,
        require: true,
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
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    }
});

const Addon = (db) => db.model("Addon", addonSchema);

module.exports = Addon;