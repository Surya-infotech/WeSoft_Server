const mongoose = require("mongoose");

const kotStationSchema = new mongoose.Schema({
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
    stationid: {
        type: Number,
        required: true,
    },
    stationname: {
        type: String,
        required: true,
        trim: true,
    },
    stationcode: {
        type: String,
        default: "",
        trim: true,
    },
    color: {
        type: String,
        default: "#10b981",
    },
    status: {
        type: Boolean,
        default: true,
    },
    description: {
        type: String,
        default: "",
    },

    // Menu Assignment: Option to assign specific menus
    assignedMenus: [
        {
            menuid: {
                type: Number,
                required: true,
            },
            menuname: {
                type: String,
                required: true,
            },
        }
    ],

    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
    updatedAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

kotStationSchema.index({ ownerid: 1, branchid: 1, stationid: 1 });

module.exports = kotStationSchema;