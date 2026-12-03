const mongoose = require("mongoose");

const waiterRequestSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    branchid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
    },
    tableId: {
        type: String,
    },
    tableno: {
        type: String,
        required: true,
    },
    reason: {
        type: String,
        default: "General Assistance",
    },
    status: {
        type: String,
        enum: ["PENDING", "ATTENDED", "CANCELLED"],
        default: "PENDING",
    },
    attendedBy: {
        employeeId: { type: Number, default: null },
        name: { type: String, default: "" },
        attendedAt: { type: String, default: null },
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

module.exports = waiterRequestSchema;