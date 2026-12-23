const mongoose = require("mongoose");

const employeePermissionSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        required: false,
    },
    branchid: {
        type: Number,
        required: false,
    },
    employeeid: {
        type: Number,
        required: true,
    },
    permissions: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true,
    }
});

module.exports = employeePermissionSchema;