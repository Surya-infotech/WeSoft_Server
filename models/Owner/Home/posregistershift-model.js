const mongoose = require("mongoose");

const cashMovementSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ["CASH_IN", "CASH_OUT"],
        required: true,
    },
    amount: {
        type: Number,
        required: true,
        min: 0,
    },
    reason: {
        type: String,
        default: "",
        trim: true,
    },
    employeeId: {
        type: Number,
        required: false,
    },
    employeeName: {
        type: String,
        default: "",
    },
    time: {
        type: String,
        default: () => new Date().toISOString(),
    },
}, { _id: true });

const posRegisterShiftSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        required: true,
    },
    branchid: {
        type: Number,
        required: true,
    },
    posstationid: {
        type: Number,
        required: true,
    },
    posstationname: {
        type: String,
        required: true,
        trim: true,
    },
    registershiftid: {
        type: Number,
        required: false,
    },
    shiftNo: {
        type: Number,
        required: true,
    },
    businessDate: {
        type: String,
        default: "",
    },
    status: {
        type: String,
        enum: ["Open", "Closed"],
        default: "Open",
    },

    // Shift Opening details
    openedByEmployeeId: {
        type: Number,
        required: true,
    },
    openedByEmployeeName: {
        type: String,
        required: true,
    },
    openedAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
    openingFloat: {
        type: Number,
        default: 0,
    },
    openingNotes: {
        type: String,
        default: "",
    },

    // Cash in / Cash out transactions
    cashMovements: [cashMovementSchema],

    // Aggregated Sales Data
    totalCashSales: {
        type: Number,
        default: 0,
    },
    totalCardSales: {
        type: Number,
        default: 0,
    },
    totalOnlineSales: {
        type: Number,
        default: 0,
    },
    totalOtherSales: {
        type: Number,
        default: 0,
    },
    totalGiftCardSales: {
        type: Number,
        default: 0,
    },
    totalWalletSales: {
        type: Number,
        default: 0,
    },
    totalGiftCardIssueCashSales: {
        type: Number,
        default: 0,
    },
    totalGiftCardIssueCardSales: {
        type: Number,
        default: 0,
    },
    totalRefunds: {
        type: Number,
        default: 0,
    },
    totalCashRefunds: {
        type: Number,
        default: 0,
    },
    totalOrdersCount: {
        type: Number,
        default: 0,
    },

    // Shift Closing details & Reconciliation
    closedByEmployeeId: {
        type: Number,
        default: null,
    },
    closedByEmployeeName: {
        type: String,
        default: "",
    },
    closedAt: {
        type: String,
        default: null,
    },
    expectedCash: {
        type: Number,
        default: 0,
    },
    actualCountedCash: {
        type: Number,
        default: 0,
    },
    discrepancy: {
        type: Number,
        default: 0,
    },
    closingNotes: {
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

posRegisterShiftSchema.index({ ownerid: 1, branchid: 1, posstationid: 1, status: 1 });
posRegisterShiftSchema.index({ ownerid: 1, branchid: 1, posstationid: 1, businessDate: 1 });
posRegisterShiftSchema.index({ ownerid: 1, branchid: 1, openedAt: -1, shiftNo: -1 });
posRegisterShiftSchema.index({ ownerid: 1, registershiftid: 1 });

module.exports = posRegisterShiftSchema;