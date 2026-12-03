const mongoose = require("mongoose");

const planSchema = new mongoose.Schema({
    planid: {
        type: Number,
        require: true,
    },
    planname: {
        type: String,
        required: false,
    },
    plantype: {
        type: String,
        require: true,
    },
    planaccess: {
        type: String,
        require: true,
    },
    duration: {
        type: String,
        require: true,
    },
    durationvalue: {
        type: Number,
        require: true,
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
        hrms: { type: Boolean, default: false },
        assetmanagement: { type: Boolean, default: false },
        coupon: { type: Boolean, default: false },
        membership: { type: Boolean, default: false },
        rewards: { type: Boolean, default: false },
        giftcoupon: { type: Boolean, default: false },
        tablereservation: { type: Boolean, default: false },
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
        require: true,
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

const Plan = (db) => db.model("Plan", planSchema);

module.exports = Plan;