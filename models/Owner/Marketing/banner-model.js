const mongoose = require("mongoose");

const bannerSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
        index: true
    },
    businessid: {
        type: Number,
        required: true,
        index: true
    },
    businessname: {
        type: String,
        default: ""
    },
    bannerid: {
        type: Number,
        required: true,
        index: true
    },
    // Banner Level: "business" (applies to all branches) or "branch" (specific branch)
    bannerLevel: {
        type: String,
        enum: ["business", "branch"],
        default: "business",
        index: true
    },
    branchid: {
        type: Number,
        default: null,
        index: true
    },
    branchname: {
        type: String,
        default: ""
    },
    image: {
        type: String,
        default: ""
    },
    tag: {
        type: String,
        default: ""
    },
    highlightBadge: {
        type: String,
        default: ""
    },
    titlePrefix: {
        type: String,
        default: ""
    },
    titleHighlight: {
        type: String,
        default: ""
    },
    description: {
        type: String,
        default: ""
    },
    primaryBtnText: {
        type: String,
        default: ""
    },
    primaryBtnLink: {
        type: String,
        default: ""
    },
    secondaryBtnText: {
        type: String,
        default: ""
    },
    secondaryBtnLink: {
        type: String,
        default: ""
    },
    featureBadge1: {
        type: String,
        default: ""
    },
    featureBadge2: {
        type: String,
        default: ""
    },
    featureBadge3: {
        type: String,
        default: ""
    },
    order: {
        type: Number,
        default: 0
    },
    status: {
        type: Boolean,
        default: true
    },
    createdAt: {
        type: String,
        required: true
    },
    updatedAt: {
        type: String,
        required: true
    }
}, { collection: "banners" });

module.exports = bannerSchema;