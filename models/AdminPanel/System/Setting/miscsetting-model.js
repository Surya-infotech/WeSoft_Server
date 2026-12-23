const mongoose = require("mongoose");

const miscsettingSchema = new mongoose.Schema({
    currencyid: {
        type: Number,
        required: true
    },
    timeZone: {
        type: String,
        required: true
    },
    dateFormat: {
        type: String,
        required: true
    },
    timeFormat: {
        type: String,
        required: true
    },
    defaultlanguage: {
        type: String,
        required: true
    },
    yearlydiscount: {
        type: String,
        default: ""
    },
    yearlydiscounttype: {
        type: String,
        default: "percentage"
    }
});

const MiscSetting = (db) => db.model("MiscSetting", miscsettingSchema);

module.exports = MiscSetting;