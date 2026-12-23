const mongoose = require("mongoose");

const couponSchema = new mongoose.Schema({
    couponid: {
        type: Number,
        required: true,
    },
    couponcode: {
        type: String,
        required: true,
    },
    couponname: {
        type: String,
        required: true,
    },
    couponamount: {
        type: Number,
        required: true,
    },
    coupontype: {
        type: String,
        required: true,
    },
    description: {
        type: String,
        required: true,
    },
    plans: [
        {
            planid: {
                type: Number,
                required: true,
            },
            planname: {
                type: String,
                required: true,
            },
        }
    ],
    couponlimittype: {
        type: String,
        enum: ["limited", "unlimited"],
        default: "unlimited",
    },
    couponlimit: {
        type: Number,
        default: 0,
    },
    usedcount: {
        type: Number,
        default: 0,
    },
    status: {
        type: Boolean,
        required: true,
    },
    showonfrontend: {
        type: Boolean,
        default: false,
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

const Coupon = (db) => db.model("Coupon", couponSchema);

module.exports = Coupon;