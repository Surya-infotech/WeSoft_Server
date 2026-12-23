const mongoose = require("mongoose");

const chatMessageSchema = new mongoose.Schema(
    {
        role: {
            type: String,
            enum: ["user", "assistant"],
            required: true,
        },
        content: {
            type: String,
            required: true,
        },
        toolsCalled: {
            type: [String],
            default: [],
        },
        cards: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        deepLinks: {
            type: [
                new mongoose.Schema(
                    {
                        label: { type: String, default: "" },
                        path: { type: String, default: "" },
                    },
                    { _id: false }
                ),
            ],
            default: [],
        },
        createdAt: {
            type: String,
            default: () => new Date().toISOString(),
        },
    },
    { _id: false }
);

const aiChatSessionSchema = new mongoose.Schema(
    {
        sessionid: {
            type: Number,
            required: true,
        },
        ownerid: {
            type: Number,
            required: true,
        },
        userType: {
            type: String,
            enum: ["Owner", "Manager"],
            default: "Owner",
        },
        actorId: {
            type: String,
            default: "",
        },
        branchid: {
            type: Number,
            default: 0,
        },
        fiscalyearid: {
            type: Number,
            default: null,
        },
        title: {
            type: String,
            default: "New AI Copilot Chat",
            trim: true,
        },
        messages: {
            type: [chatMessageSchema],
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
    },
    { collection: "aichatsessions" }
);

aiChatSessionSchema.index({ ownerid: 1, sessionid: 1 }, { unique: true });
aiChatSessionSchema.index({ ownerid: 1, userType: 1, actorId: 1, updatedAt: -1 });

module.exports = aiChatSessionSchema;
