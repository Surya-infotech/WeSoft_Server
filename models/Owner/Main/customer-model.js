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
    // Customer 360 CRM, dietary & future wallet/loyalty fields (backwards-compatible)
    internalNotes: {
        type: String,
        default: "",
        trim: true,
    },
    tags: {
        type: [String],
        default: [],
    },
    dietaryPreferences: {
        type: [String],
        default: [],
    },
    birthday: {
        type: String,
        default: "",
        trim: true,
    },
    anniversary: {
        type: String,
        default: "",
        trim: true,
    },
    loyaltyPointsBalance: {
        type: Number,
        default: 0,
        min: 0,
    },
    walletBalance: {
        type: Number,
        default: 0,
        min: 0,
    },
    lastUpdatedByName: {
        type: String,
        default: "",
        trim: true,
    },
}, { collection: "ownercustomers" });

ownerCustomerSchema.index({ customerid: 1 });
ownerCustomerSchema.index({ phone: 1 });

module.exports = ownerCustomerSchema;