const mongoose = require("mongoose");

const payrollEntrySchema = new mongoose.Schema(
    {
        employeeid: {
            type: Number,
            required: true,
        },
        empid: {
            type: String,
            default: "",
        },
        employeeName: {
            type: String,
            default: "",
        },
        role: {
            type: String,
            default: "",
        },
        payType: {
            type: String,
            enum: ["hourly", "monthly_salary", "daily_wage"],
            default: "hourly",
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
        },
        standardWeeklyMinutes: {
            type: Number,
            default: 2400,
        },
        overtimeEligible: {
            type: Boolean,
            default: true,
        },
        workingDaysInPeriod: {
            type: Number,
            default: 1,
            min: 1,
        },
        workedDaysCount: {
            type: Number,
            default: 0,
            min: 0,
        },
        unpaidLeaveDays: {
            type: Number,
            default: 0,
            min: 0,
        },
        scheduledHours: {
            type: Number,
            default: 0,
            min: 0,
        },
        regularHours: {
            type: Number,
            default: 0,
            min: 0,
        },
        overtimeHours: {
            type: Number,
            default: 0,
            min: 0,
        },
        regularPay: {
            type: Number,
            default: 0,
            min: 0,
        },
        overtimePay: {
            type: Number,
            default: 0,
            min: 0,
        },
        bonuses: {
            type: Number,
            default: 0,
            min: 0,
        },
        bonusNotes: {
            type: String,
            default: "",
            trim: true,
        },
        unpaidLeaveDeduction: {
            type: Number,
            default: 0,
            min: 0,
        },
        advanceOrOtherDeduction: {
            type: Number,
            default: 0,
            min: 0,
        },
        deductionNotes: {
            type: String,
            default: "",
            trim: true,
        },
        nonTaxableItems: {
            type: Number,
            default: 0,
            min: 0,
        },
        taxPercent: {
            type: Number,
            default: 0,
            min: 0,
            max: 100,
        },
        taxAmount: {
            type: Number,
            default: 0,
            min: 0,
        },
        grossPay: {
            type: Number,
            default: 0,
            min: 0,
        },
        netPay: {
            type: Number,
            default: 0,
            min: 0,
        },
        attendanceIds: {
            type: [mongoose.Schema.Types.ObjectId],
            default: [],
        },
        bankAccountMeta: {
            accountHolder: { type: String, default: "" },
            ibanOrAccountNo: { type: String, default: "" },
            bankName: { type: String, default: "" },
        },
    },
    { _id: false }
);

const payrollRunSchema = new mongoose.Schema({
    payrollRunId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
    },
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        default: null,
    },
    branchid: {
        type: Number,
        required: true,
    },
    fiscalyearid: {
        type: Number,
        default: null,
    },
    periodName: {
        type: String,
        required: true,
        trim: true,
    },
    periodStartDate: {
        type: String,
        required: true,
    },
    periodEndDate: {
        type: String,
        required: true,
    },
    frequency: {
        type: String,
        enum: ["daily", "weekly", "biweekly", "monthly"],
        default: "monthly",
    },
    status: {
        type: String,
        enum: ["draft", "finalized", "paid"],
        default: "draft",
    },
    finalizedBy: {
        type: Number,
        default: null,
    },
    finalizedByName: {
        type: String,
        default: "",
    },
    finalizedAtUtc: {
        type: String,
        default: null,
    },
    paidBy: {
        type: Number,
        default: null,
    },
    paidByName: {
        type: String,
        default: "",
    },
    paidAtUtc: {
        type: String,
        default: null,
    },
    entries: {
        type: [payrollEntrySchema],
        default: [],
    },
    totals: {
        employeeCount: { type: Number, default: 0 },
        totalScheduledHours: { type: Number, default: 0 },
        totalRegularHours: { type: Number, default: 0 },
        totalOvertimeHours: { type: Number, default: 0 },
        totalRegularPay: { type: Number, default: 0 },
        totalOvertimePay: { type: Number, default: 0 },
        totalBonuses: { type: Number, default: 0 },
        totalGrossPay: { type: Number, default: 0 },
        totalTaxes: { type: Number, default: 0 },
        totalDeductions: { type: Number, default: 0 },
        totalNetPay: { type: Number, default: 0 },
    },
    createdBy: {
        type: Number,
        default: null,
    },
    createdByName: {
        type: String,
        default: "",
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

payrollRunSchema.index({ ownerid: 1, branchid: 1, periodStartDate: -1, createdAt: -1 });

module.exports = payrollRunSchema;
