const mongoose = require("mongoose");

const aiInsightSchema = new mongoose.Schema(
    {
        insightid: {
            type: Number,
            required: true,
        },
        ownerid: {
            type: Number,
            required: true,
        },
        branchid: {
            type: Number,
            default: 0,
        },
        branchname: {
            type: String,
            default: "",
        },
        fiscalyearid: {
            type: Number,
            default: null,
        },
        insightType: {
            type: String,
            enum: [
                "DEMAND_FORECAST",
                "REORDER_SUGGESTION",
                "MENU_OPTIMIZATION",
                "ANOMALY_ALERT",
                "STAFFING_PLAN",
                "REVIEW_SENTIMENT",
            ],
            required: true,
        },
        severity: {
            type: String,
            enum: ["info", "warning", "critical", "opportunity"],
            default: "info",
        },
        title: {
            type: String,
            required: true,
            trim: true,
        },
        summary: {
            type: String,
            required: true,
        },
        metrics: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        actionPayload: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        deepLinkRoute: {
            type: String,
            default: "",
        },
        status: {
            type: String,
            enum: ["active", "acknowledged", "applied", "dismissed"],
            default: "active",
        },
        validForDate: {
            type: String,
            default: () => new Date().toISOString().slice(0, 10),
        },
        expiresAt: {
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
    },
    { collection: "aiinsights" }
);

aiInsightSchema.index({ ownerid: 1, insightid: 1 }, { unique: true });
aiInsightSchema.index({ ownerid: 1, branchid: 1, status: 1, insightType: 1 });
aiInsightSchema.index({ ownerid: 1, validForDate: -1 });

module.exports = aiInsightSchema;
