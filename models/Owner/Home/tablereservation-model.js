const mongoose = require("mongoose");
const { STANDARD_CURRENCY_SCHEMA_FIELDS } = require("../../../utils/currencyMetaHelper");

const tablereservationSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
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
        required: true,
    },
    customerid: {
        type: Number,
        require: true,
    },
    reservationid: {
        type: Number,
        required: true,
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
        required: true,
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
        required: true,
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
    deposit: {
        required: { type: Boolean, default: false },
        amount: { type: Number, default: 0 },
        ...STANDARD_CURRENCY_SCHEMA_FIELDS,
        mode: { type: String, default: "flat_per_booking" },
        status: {
            type: String,
            enum: [
                "not_required",
                "pending_payment",
                "paid",
                "partially_refunded",
                "refunded",
                "forfeited",
                "applied_to_bill",
            ],
            default: "not_required",
        },
        paymentMethod: { type: String, default: "" },
        paymentProvider: { type: String, default: "" },
        providerPaymentId: { type: String, default: "" },
        transactionRef: { type: String, default: "" },
        holdExpiresAtUtc: { type: String, default: "" },
        paidAtUtc: { type: String, default: "" },
        appliedOrderNo: { type: Number, default: null },
        appliedAmount: { type: Number, default: 0 },
        appliedAtUtc: { type: String, default: "" },
        refundedAmount: { type: Number, default: 0 },
        pendingRefundAmount: { type: Number, default: 0 },
        refundType: { type: String, default: "" },
        refundMethod: { type: String, default: "" },
        refundStatus: {
            type: String,
            enum: ["", "pending", "succeeded", "failed", "manual_required"],
            default: "",
        },
        refundError: { type: String, default: "" },
        providerRefundId: { type: String, default: "" },
        refundReason: { type: String, default: "" },
        refundedByName: { type: String, default: "" },
        refundedAtUtc: { type: String, default: "" },
        policySnapshot: {
            freeCancellationHoursBefore: { type: Number, default: 24 },
            partialRefundHoursBefore: { type: Number, default: 4 },
            partialRefundPercent: { type: Number, default: 50 },
            forfeitOnNoShow: { type: Boolean, default: true },
        },
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        require: true
    }
});

tablereservationSchema.index({ branchid: 1, reservationdate: 1, status: 1, tableid: 1 });
tablereservationSchema.index({ branchid: 1, status: 1, slotStartUtc: 1, slotEndUtc: 1 });
tablereservationSchema.index({ branchid: 1, "deposit.status": 1, createdAt: -1 });
tablereservationSchema.index({ customerid: 1, reservationdate: -1 });
tablereservationSchema.index({ phone: 1, reservationdate: -1 });

module.exports = tablereservationSchema;