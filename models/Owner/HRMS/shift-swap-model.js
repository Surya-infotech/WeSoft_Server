const mongoose = require("mongoose");

const shiftSwapSchema = new mongoose.Schema({
    swapRequestId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
    },
    ownerid: {
        type: Number,
        required: true,
        index: true,
    },
    businessid: {
        type: Number,
        default: null,
    },
    branchid: {
        type: Number,
        required: true,
        index: true,
    },
    shiftScheduleId: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    requesterEmployeeId: {
        type: Number,
        required: true,
        index: true,
    },
    targetEmployeeId: {
        type: Number,
        default: null,
    },
    reason: {
        type: String,
        default: "",
        trim: true,
    },
    status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending",
        index: true,
    },
    reviewedBy: {
        type: String,
        default: "",
    },
    reviewedByName: {
        type: String,
        default: "",
    },
    reviewNote: {
        type: String,
        default: "",
        trim: true,
    },
    reviewedAtUtc: {
        type: String,
        default: null,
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

shiftSwapSchema.index({ branchid: 1, status: 1, requesterEmployeeId: 1 });

module.exports = shiftSwapSchema;
