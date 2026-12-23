const mongoose = require("mongoose");

const shiftScheduleSchema = new mongoose.Schema({
    shiftScheduleId: {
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
    fiscalyearid: {
        type: Number,
        default: null,
    },
    employeeid: {
        type: Number,
        required: true,
        index: true,
    },
    role: {
        type: String,
        default: "",
        trim: true,
    },
    shiftDate: {
        type: String,
        required: true,
        trim: true,
    },
    startTimeLocal: {
        type: String,
        required: true,
        trim: true,
    },
    endTimeLocal: {
        type: String,
        required: true,
        trim: true,
    },
    startUtc: {
        type: String,
        required: true,
    },
    endUtc: {
        type: String,
        required: true,
    },
    breakMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    estimatedWageCost: {
        type: Number,
        default: 0,
        min: 0,
    },
    templateId: {
        type: String,
        default: null,
    },
    templateName: {
        type: String,
        default: "",
    },
    color: {
        type: String,
        default: "#0284c7",
    },
    status: {
        type: String,
        enum: ["draft", "published", "swap_requested", "cancelled"],
        default: "draft",
        index: true,
    },
    publishedAtUtc: {
        type: String,
        default: null,
    },
    notes: {
        type: String,
        default: "",
        trim: true,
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

shiftScheduleSchema.index({ branchid: 1, shiftDate: 1, employeeid: 1 });
shiftScheduleSchema.index({ branchid: 1, status: 1, startUtc: 1 });

module.exports = shiftScheduleSchema;
