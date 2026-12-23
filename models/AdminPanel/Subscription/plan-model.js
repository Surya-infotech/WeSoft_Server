const mongoose = require("mongoose");

const planSchema = new mongoose.Schema({
    planid: {
        type: Number,
        required: true,
    },
    planname: {
        type: String,
        required: false,
    },
    plantype: {
        type: String,
        required: true,
    },
    planaccess: {
        type: String,
        required: true,
    },
    duration: {
        type: String,
        required: true,
    },
    durationvalue: {
        type: Number,
        required: true,
    },
    sortorder: {
        type: Number,
        default: 0,
    },
    price: {
        type: Number,
    },
    isdiscount: {
        type: Boolean,
    },
    ismostpopular: {
        type: Boolean,
    },
    discounttype: {
        type: String,
    },
    discount: {
        type: Number,
    },
    planlimits: [
        {
            page: {
                type: String,
                require: true,
            },
            limit: {
                type: String,
                require: true,
            },
        }
    ],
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
    taxes: [
        {
            taxid: {
                type: Number,
            },
            taxname: {
                type: String,
            },
            taxtype: {
                type: String,
                enum: ["fixed", "percentage"],
            },
            taxcomputation: {
                type: String,
                enum: ["inclusive", "exclusive"],
                default: "exclusive",
            },
            price: {
                type: Number,
            },
        }
    ],
    status: {
        type: Boolean,
        required: true,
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

const Plan = (db) => db.model("Plan", planSchema);

module.exports = Plan;