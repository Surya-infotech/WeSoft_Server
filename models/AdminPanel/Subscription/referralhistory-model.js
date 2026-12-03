const mongoose = require('mongoose');

const referralhistorySchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    totalreferralpoint: {
        type: Number,
        require: true,
    },
    redeemedpoint: {
        type: Number,
        require: true,
    },
    referralpoint: {
        type: Number,
        require: true,
    },
    referralcount: {
        type: Number,
        require: true,
    },
    referraldetails: [  
        {
            referralownerid: {
                type: Number,
                require: true,
            },
            referralpoint: {
                type: Number,
                require: true,
            },
            createdAt: {
                type: String,
                require: true,
            },
            status: {
                type: String,
                enum: ['Pending', 'Credit', 'Redeemed'],
                require: true,
            },
        }
    ]
});

const ReferralHistory = (db) => db.model("ReferralHistory", referralhistorySchema);

module.exports = ReferralHistory;