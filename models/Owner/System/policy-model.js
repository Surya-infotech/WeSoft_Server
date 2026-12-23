const mongoose = require("mongoose");

const policySchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
        index: true
    },
    policyid: {
        type: Number,
        required: true,
        index: true
    },
    businessid: {
        type: Number,
        required: true,
        index: true
    },
    businessname: {
        type: String,
        default: ""
    },
    policyType: {
        type: String,
        required: true,
        enum: ["order", "table_reservation", "general"],
        index: true
    },
    title: {
        type: String,
        required: true
    },
    content: {
        type: String,
        default: ""
    },
    status: {
        type: Boolean,
        default: true
    },
    createdAt: {
        type: String,
        required: true
    },
    updatedAt: {
        type: String,
        required: true
    }
});

module.exports = policySchema;