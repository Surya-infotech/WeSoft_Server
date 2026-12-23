const mongoose = require("mongoose");

const generalsettingSchema = new mongoose.Schema({
    softwarename: {
        type: String,
        require: true,
    },
    copyright: {
        type: String,
        require: true,
    },
    maintainedby: {
        type: String,
        require: true,
    },
    version: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        require: true,
    },
    address: {
        type: String,
        require: true,
    },
    cityname: {
        type: String,
        require: true,
    },
    statename: {
        type: String,
        require: true,
    },
    countryname: {
        type: String,
        require: true,
    },
    postalcode: {
        type: String,
        require: true,
    },
    description: {
        type: String,
        require: true,
    },
});

const GeneralSetting = (db) => db.model("GeneralSetting", generalsettingSchema);

module.exports = GeneralSetting;