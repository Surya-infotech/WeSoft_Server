const mongoose = require("mongoose");

const employeePayProfileSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
        index: true,
    },
    businessid: {
        type: Number,
        required: true,
    },
    branchid: {
        type: Number,
        required: true,
        index: true,
    },
    employeeid: {
        type: Number,
        required: true,
        unique: true,
    },
    clockPinHash: {
        type: String,
        default: "",
    },
    clockPinUpdatedAt: {
        type: String,
        default: null,
    },
    payType: {
        type: String,
        enum: ["hourly", "monthly_salary", "daily_wage"],
        default: "hourly",
    },
    payFrequency: {
        type: String,
        enum: ["daily", "weekly", "biweekly", "monthly"],
    },
    baseRate: {
        type: Number,
        default: 0,
        min: 0,
    },
    overtimeMultiplier: {
        type: Number,
        default: 1.5,
        min: 1,
    },
    standardDailyMinutes: {
        type: Number,
        default: 480,
        min: 60,
    },
    standardWeeklyMinutes: {
        type: Number,
        default: 2400,
        min: 60,
    },
    overtimeEligible: {
        type: Boolean,
        default: true,
    },
    taxDeductionPercent: {
        type: Number,
        default: 0,
        min: 0,
        max: 100,
    },
    bankAccountMeta: {
        accountHolder: { type: String, default: "" },
        ibanOrAccountNo: { type: String, default: "" },
        bankName: { type: String, default: "" },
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

employeePayProfileSchema.index({ branchid: 1, employeeid: 1 });

module.exports = employeePayProfileSchema;