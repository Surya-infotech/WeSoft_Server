const mongoose = require("mongoose");

const areaSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    areaid: {
        type: Number,
        require: true,
    },
    areaname: {
        type: String,
        require: true,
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
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    }
});

module.exports = areaSchema;