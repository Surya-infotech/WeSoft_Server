const mongoose = require("mongoose");

const breakEntrySchema = new mongoose.Schema(
    {
        startUtc: {
            type: String,
            required: true,
        },
        endUtc: {
            type: String,
            default: null,
        },
        isPaid: {
            type: Boolean,
            default: false,
        },
        breakMinutes: {
            type: Number,
            default: 0,
            min: 0,
        },
    },
    { _id: false }
);

const auditLogEntrySchema = new mongoose.Schema(
    {
        action: {
            type: String,
            required: true,
            trim: true,
        },
        editedBy: {
            type: String,
            default: "",
        },
        editedByName: {
            type: String,
            default: "",
        },
        reason: {
            type: String,
            default: "",
        },
        before: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        after: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        editedAtUtc: {
            type: String,
            default: () => new Date().toISOString(),
        },
    },
    { _id: false }
);

const employeeAttendanceSchema = new mongoose.Schema({
    attendanceId: {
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
    employeeid: {
        type: Number,
        required: true,
    },
    shiftScheduleId: {
        type: String,
        default: null,
    },
    shiftDateLocal: {
        type: String,
        required: true,
    },
    clockInUtc: {
        type: String,
        required: true,
    },
    clockOutUtc: {
        type: String,
        default: null,
    },
    clockInMethod: {
        type: String,
        enum: ["pos_pin", "mobile_app", "manager_manual"],
        default: "pos_pin",
    },
    clockInGeo: {
        lat: { type: Number, default: null },
        lng: { type: Number, default: null },
        distanceMeters: { type: Number, default: null },
        withinGeofence: { type: Boolean, default: null },
    },
    breaks: {
        type: [breakEntrySchema],
        default: [],
    },
    totalWorkedMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    paidBreakMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    unpaidBreakMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    regularMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    overtimeMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    lateMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    earlyLeaveMinutes: {
        type: Number,
        default: 0,
        min: 0,
    },
    status: {
        type: String,
        enum: ["clocked_in", "on_break", "clocked_out", "needs_review", "approved", "locked"],
        default: "clocked_in",
    },
    overrideByEmployeeId: {
        type: Number,
        default: null,
    },
    payrollRunId: {
        type: String,
        default: null,
    },
    missingClockOutFlaggedAtUtc: {
        type: String,
        default: null,
    },
    auditLogs: {
        type: [auditLogEntrySchema],
        default: [],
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

employeeAttendanceSchema.index({ branchid: 1, employeeid: 1, status: 1 });
employeeAttendanceSchema.index({ branchid: 1, clockInUtc: -1 });
employeeAttendanceSchema.index({ ownerid: 1, branchid: 1, shiftDateLocal: -1 });

module.exports = employeeAttendanceSchema;
