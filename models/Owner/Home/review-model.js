const mongoose = require("mongoose");

const reviewSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    fiscalyearid: {
        type: Number,
        require: true,
    },
    customerid: {
        type: Number,
        require: true,
    },
    customername: {
        type: String,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    branchid: {
        type: Number,
        require: true,
    },
    businessname: {
        type: String,
        require: true,
    },
    branchname: {
        type: String,
        require: true,
    },
    orderno: {
        type: Number,
        require: true,
    },
    rating: {
        type: Number,
        require: true,
    },
    review: {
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
    }
}, { collection: "ownerreviews" });

reviewSchema.index({ customerid: 1, createdAt: -1 });

module.exports = reviewSchema;