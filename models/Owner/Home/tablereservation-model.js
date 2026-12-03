const mongoose = require("mongoose");

const tablereservationSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    customername: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    fiscalyearid: {
        type: Number,
        require: true,
    },
    customerid: {
        type: Number,
        require: true,
    },
    reservationid: {
        type: Number,
        require: true,
    },
    reservationtype: {
        type: String,
        require: true,
    },
    timezone: {
        type: String,
        require: true,
    },
    reservationdate: {
        type: String,
        require: true,
    },
    reservationtime: {
        type: String,
        require: true,
    },
    guest: {
        type: Number,
        require: true,
    },
    specialnotes: {
        type: String,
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
    durationMinutes: {
        type: Number,
        default: 90,
    },
    bufferMinutes: {
        type: Number,
        default: 15,
    },
    slotStartUtc: {
        type: String,
        default: null,
    },
    slotEndUtc: {
        type: String,
        default: null,
    },
    assignedTables: [
        {
            areaid: { type: Number },
            areaname: { type: String, default: "" },
            tableid: { type: Number },
            tableno: { type: String, default: "" },
            capacity: { type: Number, default: 0 },
        }
    ],
    tableAssignedBy: {
        type: String,
        enum: ["Customer", "Owner", "Host", null],
        default: null,
    },
    tableAssignedAt: {
        type: String,
        default: "",
    },
    linkedOrderNo: {
        type: Number,
        default: null,
    },
    status: {
        type: String,
        require: true,
    },
    cancelreason: {
        type: String,
        require: true,
    },
    statusLogs: [
        {
            newStatus: {
                type: String,
                required: true,
            },
            updatedByEmployeeName: {
                type: String,
                default: null,
            },
            updatedAt: {
                type: String,
                require: true
            }
        }
    ],
    membership: {
        type: new mongoose.Schema({
            planname: { type: String, default: "" },
            badgeText: { type: String, default: "" },
            badgeColor: { type: String, default: "#0d9488" },
            priorityReservation: { type: Boolean, default: false },
        }, { _id: false }),
        default: null,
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

tablereservationSchema.index({ branchid: 1, reservationdate: 1, status: 1, tableid: 1 });
tablereservationSchema.index({ branchid: 1, status: 1, slotStartUtc: 1, slotEndUtc: 1 });

module.exports = tablereservationSchema;