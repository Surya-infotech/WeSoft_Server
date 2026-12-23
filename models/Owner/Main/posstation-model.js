const mongoose = require("mongoose");

const posStationSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        required: true,
    },
    branchid: {
        type: Number,
        required: true,
    },
    posstationid: {
        type: Number,
        required: true,
    },
    posstationname: {
        type: String,
        required: true,
        trim: true,
    },
    stationcode: {
        type: String,
        default: "",
        trim: true,
    },
    status: {
        type: Boolean,
        default: true,
    },
    description: {
        type: String,
        default: "",
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
    updatedAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

posStationSchema.index({ ownerid: 1, branchid: 1, posstationid: 1 });

module.exports = posStationSchema;