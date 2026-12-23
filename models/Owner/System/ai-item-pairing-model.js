const mongoose = require("mongoose");

const aiItemPairingSchema = new mongoose.Schema(
    {
        ownerid: {
            type: Number,
            required: true,
        },
        branchid: {
            type: Number,
            required: true,
        },
        sourceItemId: {
            type: Number,
            required: true,
        },
        sourceItemName: {
            type: String,
            default: "",
        },
        recommendations: [
            {
                itemid: { type: Number, required: true },
                itemname: { type: String, required: true },
                confidence: { type: Number, default: 0 },
                lift: { type: Number, default: 1 },
                coOccurrenceCount: { type: Number, default: 0 },
                type: { type: String, enum: ["item", "addon"], default: "item" },
            },
        ],
        prepTimeStats: {
            avgPrepMinutes: { type: Number, default: 0 },
            p90PrepMinutes: { type: Number, default: 0 },
            sampleSize: { type: Number, default: 0 },
        },
        updatedAt: {
            type: String,
            default: () => new Date().toISOString(),
        },
    },
    { collection: "aiitempairings" }
);

aiItemPairingSchema.index({ ownerid: 1, branchid: 1, sourceItemId: 1 }, { unique: true });

module.exports = aiItemPairingSchema;
