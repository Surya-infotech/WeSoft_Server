const mongoose = require("mongoose");

const ownerCustomerSchema = new mongoose.Schema({
    customerid: {
        type: Number,
        require: true,
    },
    profileurl: {
        type: String,
        require: true,
    },
    customerfirstname: {
        type: String,
        require: true,
    },
    customerlastname: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    gender: {
        type: String,
        default: "Male",
        enum: ["Male", "Female", "Other"],
        require: false,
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
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    },
});

module.exports = ownerCustomerSchema;