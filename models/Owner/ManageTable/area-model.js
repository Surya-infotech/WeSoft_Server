const mongoose = require("mongoose");

const areaSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    areaid: {
        type: Number,
        required: true,
    },
    areaname: {
        type: String,
        required: true,
    },
    floorCanvas: {
        gridEnabled: {
            type: Boolean,
            default: true,
        },
        widthRatio: {
            type: Number,
            default: 16,
        },
        heightRatio: {
            type: Number,
            default: 10,
        },
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true
    }
});

module.exports = areaSchema;