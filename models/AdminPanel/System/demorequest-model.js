"use strict";

const mongoose = require("mongoose");

const demoRequestSchema = new mongoose.Schema({
    demoRequestId: {
        type: Number,
        required: true,
    },
    fullname: {
        type: String,
        required: true,
    },
    email: {
        type: String,
        required: true,
    },
    phone: {
        type: String,
        default: "",
    },
    restaurantName: {
        type: String,
        default: "",
    },
    branchesCount: {
        type: String,
        default: "1",
    },
    preferredDate: {
        type: String,
        default: "",
    },
    message: {
        type: String,
        default: "",
    },
    source: {
        type: String,
        default: "landing_page",
    },
    status: {
        type: String,
        enum: ["pending", "scheduled", "completed", "archived"],
        default: "pending",
    },
    createdAt: {
        type: String,
        required: true,
    },
});

const DemoRequest = (db) => db.models.DemoRequest || db.model("DemoRequest", demoRequestSchema);

module.exports = DemoRequest;
