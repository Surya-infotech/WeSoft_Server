const mongoose = require("mongoose");

const couponSchema = new mongoose.Schema({
    couponid: {
        type: Number,
        require: true,
    },
    couponcode: {
        type: String,
        require: true,
    },
    couponname: {
        type: String,
        require: true,
    },
    couponamount: {
        type: Number,
        require: true,
    },
    coupontype: {
        type: String,
        require: true,
    },
    description: {
        type: String,
        require: true,
    },
    plans: [
        {
            planid: {
                type: Number,
                require: true,
            },
            planname: {
                type: String,
                require: true,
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
        require: true,
    },
    showonfrontend: {
        type: Boolean,
        default: false,
    },
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true,
    },
});

const Coupon = (db) => db.model("Coupon", couponSchema);

module.exports = Coupon;