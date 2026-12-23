const mongoose = require("mongoose");

const subscriptionhistorySchema = new mongoose.Schema({
    planid: {
        type: Number,
        require: true,
    },
    ownerid: {
        type: Number,
        require: true,
    },
    fiscalyearid: {
        type: Number,
        require: true,
    },
    invoicenumber: {
        type: String,
        require: true,
    },
    ownername: {
        type: String,
        required: false,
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
    price: {
        type: Number,
        require: true,
    },
    isdiscount: {
        type: Boolean,
    },
    discounttype: {
        type: String,
    },
    discount: {
        type: Number,
    },
    discountamount: {
        type: Number,
    },
    couponid: {
        type: Number,
        required: false,
    },
    couponcode: {
        type: String,
        required: false,
    },
    coupondiscountamount: {
        type: Number,
    },
    referraldiscountamount: {
        type: Number,
    },
    addonamount: {
        type: Number,
        default: 0,
    },
    addons: [
        {
            addonid: { type: Number },
            addonname: { type: String },
            addontype: { type: String, enum: ["limit", "module"] },
            pagename: { type: String },
            pagelimit: { type: Number },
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
            duration: { type: String },
            durationvalue: { type: Number },
            price: { type: Number },
            quantity: { type: Number, default: 1 },
        }
    ],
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
            usagelimits: {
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
                required: true,
            },
            taxname: {
                type: String,
                required: true,
            },
            taxtype: {
                type: String,
                enum: ["fixed", "percentage"],
                required: true,
            },
            price: {
                type: Number,
                require: true,
            },
        }
    ],
    taxesamount: {
        type: Number,
    },
    totalamount: {
        type: Number,
    },
    status: {
        type: String,
        enum: ["active", "cancelled", "expired"],
        require: true,
    },
    timezone: {
        type: String,
        require: true,
    },
    purchasedAt: {
        type: String,
        require: true,
    },
    expiredAt: {
        type: String,
        require: true,
    },
    paymentmethod: {
        type: String,
        required: false,
        default: "",
    },
    transactionid: {
        type: String,
        required: false,
        default: "",
    },
    createdAt: {
        type: String,
        required: true,
        default: () => new Date().toISOString(),
    }
});

const SubscriptionHistory = (db) => db.model("SubscriptionHistory", subscriptionhistorySchema);

module.exports = SubscriptionHistory;