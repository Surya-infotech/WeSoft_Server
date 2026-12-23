const mongoose = require("mongoose");

const leaveRequestSchema = new mongoose.Schema({
    leaveRequestId: {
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
    employeeid: {
        type: Number,
        required: true,
        index: true,
    },
    leaveType: {
        type: String,
        enum: ["paid_leave", "unpaid_leave", "sick_leave"],
        required: true,
    },
    startDate: {
        type: String,
        required: true,
        trim: true,
    },
    endDate: {
        type: String,
        required: true,
        trim: true,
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

leaveRequestSchema.index({ branchid: 1, employeeid: 1, status: 1 });
leaveRequestSchema.index({ branchid: 1, startDate: 1, endDate: 1 });

module.exports = leaveRequestSchema;
