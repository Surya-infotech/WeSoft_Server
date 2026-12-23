const mongoose = require("mongoose");

const tableSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    areaid: {
        type: Number,
        require: true,
    },
    tableid: {
        type: Number,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    businessname: {
        type: String,
        require: true,
    },
    branchid: {
        type: Number,
        require: true,
    },
    branchname: {
        type: String,
        require: true,
    },
    areaname: {
        type: String,
        require: true,
    },
    tableno: {
        type: String,
        require: true,
    },
    capacity: {
        type: Number,
        require: true,
    },
    availiblity: {
        type: String,
        require: true,
    },
    status: {
        type: Boolean,
        require: true,
    },
    layout: {
        x: {
            type: Number,
            default: null,
        },
        y: {
            type: Number,
            default: null,
        },
        width: {
            type: Number,
            default: 12,
        },
        height: {
            type: Number,
            default: 12,
        },
        shape: {
            type: String,
            enum: ["rect", "round", "square"],
            default: "rect",
        },
        rotation: {
            type: Number,
            default: 0,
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

module.exports = tableSchema;