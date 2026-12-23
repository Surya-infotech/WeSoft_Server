const mongoose = require('mongoose');

const referralSchema = new mongoose.Schema({
    referralpoint: {
        type: Number,
        required: true
    },
    conversionrate: {
        type: Number,
        required: true
    },
})

const Referral = (db) => db.model("Referral", referralSchema);

module.exports = Referral;