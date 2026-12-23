const mongoose = require("mongoose");

const stockCountItemBarcodeSchema = new mongoose.Schema({
    code: { type: String, default: "", trim: true },
    unitSymbol: { type: String, default: "", trim: true },
    conversionFactor: { type: Number, default: 1 },
    label: { type: String, default: "", trim: true },
}, { _id: false });

const stockCountItemConversionSchema = new mongoose.Schema({
    unitname: { type: String, default: "" },
    unitsymbol: { type: String, default: "" },
    conversionfactor: { type: Number, default: 1 },
    baseunit: { type: String, default: "" },
}, { _id: false });

const stockCountItemSchema = new mongoose.Schema({
    ingredientid: { type: Number, required: true },
    ingredientname: { type: String, default: "" },
    ingredientcode: { type: String, default: "" },
    barcode: { type: String, default: "", trim: true },
    barcodes: { type: [stockCountItemBarcodeSchema], default: [] },
    conversions: { type: [stockCountItemConversionSchema], default: [] },
    categoryid: { type: Number, default: null },
    category: { type: String, default: "" },
    baseunit: { type: String, default: "" },
    expectedStock: { type: Number, default: 0 },
    countedStock: { type: Number, default: null },
    varianceQty: { type: Number, default: 0 },
    costPerBaseUnit: { type: Number, default: 0 },
    varianceValue: { type: Number, default: 0 },
    scanCount: { type: Number, default: 0 },
    lastScannedAt: { type: String, default: "" },
    lastScannedBy: { type: String, default: "" },
    notes: { type: String, default: "" },
    lineStatus: {
        type: String,
        enum: ["PENDING", "COUNTED", "SKIPPED"],
        default: "PENDING",
    },
}, { _id: false });

const stockCountScanLogSchema = new mongoose.Schema({
    clientScanId: { type: String, default: "" },
    barcode: { type: String, default: "" },
    ingredientid: { type: Number, required: true },
    ingredientname: { type: String, default: "" },
    scannedQtyInUnit: { type: Number, default: 1 },
    scannedUnit: { type: String, default: "" },
    conversionFactor: { type: Number, default: 1 },
    baseQtyAdded: { type: Number, default: 0 },
    mode: {
        type: String,
        enum: ["ADD", "SET", "SKIP", "RESET"],
        default: "ADD",
    },
    employeeName: { type: String, default: "" },
    employeeId: { type: Number, default: null },
    source: {
        type: String,
        enum: ["WEB_HID", "MOBILE_CAMERA", "MANUAL"],
        default: "WEB_HID",
    },
    scannedAt: { type: String, default: "" },
}, { _id: false });

const stockCountSummarySchema = new mongoose.Schema({
    totalItems: { type: Number, default: 0 },
    countedItems: { type: Number, default: 0 },
    uncountedItems: { type: Number, default: 0 },
    skippedItems: { type: Number, default: 0 },
    matchedItems: { type: Number, default: 0 },
    surplusItems: { type: Number, default: 0 },
    shortageItems: { type: Number, default: 0 },
    netVarianceValue: { type: Number, default: 0 },
}, { _id: false });

const stockCountSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    countid: { type: Number, required: true },
    countNo: { type: String, required: true, trim: true },
    branchid: { type: Number, required: true },
    branchname: { type: String, required: true },
    currency: { type: String, default: "" },
    currencysymbol: { type: String, default: "" },
    currencyposition: { type: String, default: "left" },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    scopeType: {
        type: String,
        enum: ["FULL_BRANCH", "CATEGORY", "LOW_STOCK", "CUSTOM"],
        default: "FULL_BRANCH",
    },
    categoryid: { type: Number, default: null },
    categoryname: { type: String, default: "" },
    status: {
        type: String,
        enum: ["DRAFT", "IN_PROGRESS", "PENDING_APPROVAL", "COMPLETED", "CANCELLED"],
        default: "IN_PROGRESS",
    },
    postedToLedger: { type: Boolean, default: false },
    startedByEmployeeId: { type: Number, default: null },
    startedByName: { type: String, default: "" },
    startedAt: { type: String, default: "" },
    submittedByEmployeeId: { type: Number, default: null },
    submittedByName: { type: String, default: "" },
    submittedAt: { type: String, default: "" },
    approvedByName: { type: String, default: "" },
    approvedAt: { type: String, default: "" },
    cancelledByName: { type: String, default: "" },
    cancelledAt: { type: String, default: "" },
    notes: { type: String, default: "" },
    blindCount: { type: Boolean, default: false },
    freezeMode: {
        type: String,
        enum: ["LIVE_DELTA", "SNAPSHOT"],
        default: "LIVE_DELTA",
    },
    items: { type: [stockCountItemSchema], default: [] },
    scanLogs: { type: [stockCountScanLogSchema], default: [] },
    summary: { type: stockCountSummarySchema, default: () => ({}) },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
}, { collection: "stockcounts" });

stockCountSchema.index({ ownerid: 1, countid: -1 });
stockCountSchema.index({ ownerid: 1, branchid: 1, status: 1 });
stockCountSchema.index({ ownerid: 1, countNo: 1 });

module.exports = stockCountSchema;
