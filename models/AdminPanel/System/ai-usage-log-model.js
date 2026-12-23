const mongoose = require("mongoose");

const aiUsageLogSchema = new mongoose.Schema({
    usageid: {
        type: Number,
        required: true,
        unique: true,
    },
    ownerid: {
        type: Number,
        required: true,
        index: true,
    },
    branchid: {
        type: Number,
        default: null,
    },
    actorType: {
        type: String,
        enum: ["Admin", "Owner", "Manager", "Employee", "Customer", "Cron"],
        default: "Owner",
    },
    actorId: {
        type: Number,
        default: null,
    },
    feature: {
        type: String,
        required: true,
        trim: true,
    },
    provider: {
        type: String,
        default: "",
    },
    model: {
        type: String,
        default: "",
    },
    promptTokens: {
        type: Number,
        default: 0,
    },
    completionTokens: {
        type: Number,
        default: 0,
    },
    totalTokens: {
        type: Number,
        default: 0,
    },
    latencyMs: {
        type: Number,
        default: 0,
    },
    billingMonth: {
        type: String,
        required: true,
        index: true,
    },
    usageDate: {
        type: String,
        required: true,
        index: true,
    },
    status: {
        type: String,
        enum: ["success", "error", "quota_blocked"],
        default: "success",
    },
    errorMessage: {
        type: String,
        default: "",
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

aiUsageLogSchema.index({ ownerid: 1, billingMonth: 1, status: 1 });
aiUsageLogSchema.index({ ownerid: 1, usageDate: 1, status: 1 });

const AiUsageLog = (db) => db.models?.AiUsageLog || db.model("AiUsageLog", aiUsageLogSchema);

module.exports = AiUsageLog;
