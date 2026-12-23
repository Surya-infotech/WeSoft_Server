const mongoose = require("mongoose");

const shiftTemplateSchema = new mongoose.Schema({
    templateId: {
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
    name: {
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
    breakMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    color: {
        type: String,
        default: "#0284c7",
        trim: true,
    },
    isActive: {
        type: Boolean,
        default: true,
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

shiftTemplateSchema.index({ branchid: 1, name: 1 });

module.exports = shiftTemplateSchema;