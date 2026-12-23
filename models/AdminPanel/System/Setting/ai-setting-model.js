const mongoose = require("mongoose");

const aiSettingSchema = new mongoose.Schema({
    activeProvider: {
        type: String,
        enum: ["gemini", "openai"],
        default: "gemini",
    },
    gemini: {
        apiKey: { type: String, default: "" },
        chatModel: { type: String, default: "gemini-3.5-flash-lite" },
        reasoningModel: { type: String, default: "gemini-4-hydrogen" },
        status: { type: Boolean, default: false },
    },
    openai: {
        apiKey: { type: String, default: "" },
        chatModel: { type: String, default: "gpt-4o-mini" },
        reasoningModel: { type: String, default: "gpt-4o" },
        status: { type: Boolean, default: false },
    },
    defaultMonthlyQueryLimit: {
        type: Number,
        default: 500,
        min: 0,
    },
    dailyTokenCapPerOwner: {
        type: Number,
        default: 100000,
        min: 0,
    },
    maxTokensPerResponse: {
        type: Number,
        default: 1200,
        min: 64,
    },
    temperature: {
        type: Number,
        default: 0.2,
        min: 0,
        max: 2,
    },
    enableNightlyForecastCron: {
        type: Boolean,
        default: true,
    },
    cronHourUtc: {
        type: Number,
        default: 2,
        min: 0,
        max: 23,
    },
    updatedBy: {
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

const AiSetting = (db) => db.models?.AiSetting || db.model("AiSetting", aiSettingSchema);

module.exports = AiSetting;
