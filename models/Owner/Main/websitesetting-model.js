const mongoose = require("mongoose");

const websiteSettingSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    businessid: {
        type: Number,
        required: true,
    },
    showwebsite: {
        type: Boolean,
        default: true,
    },
    features: [
        {
            title: { type: String, default: "" },
            desc: { type: String, default: "" },
            icon: { type: String, default: "delivery" },
            iconClass: { type: String, default: "feature-icon-green" },
        }
    ],
    aboutus: {
        heroBadge: { type: String, default: "" },
        heroTitle: { type: String, default: "" },
        heroHighlight: { type: String, default: "" },
        heroLead: { type: String, default: "" },
        heroBadges: [{ type: String, default: "" }],
        valuesSubtitle: { type: String, default: "" },
        valuesTitle: { type: String, default: "" },
        valuesDesc: { type: String, default: "" },
        pillars: [
            {
                title: { type: String, default: "" },
                text: { type: String, default: "" },
                icon: { type: String, default: "organic" },
                colorClass: { type: String, default: "green" },
            }
        ],
        storyQuote: { type: String, default: "" },
        storyAuthor: { type: String, default: "" },
        ctaTitle: { type: String, default: "" },
        ctaDesc: { type: String, default: "" },
        ctaMenuBtnText: { type: String, default: "" },
        ctaBookingBtnText: { type: String, default: "" },
    },
    showcases: [
        {
            title: { type: String, default: "" },
            subtitle: { type: String, default: "" },
            tag: { type: String, default: "" },
            tagColor: { type: String, default: "pill-emerald" },
            type: {
                type: String,
                enum: ["menu", "category", "item", "combo", "unlimited"],
                default: "item",
            },
            menuIds: { type: [{ type: Number }], default: undefined },
            categoryIds: { type: [{ type: Number }], default: undefined },
            itemIds: { type: [{ type: Number }], default: undefined },
            comboIds: { type: [{ type: Number }], default: undefined },
            unlimitedIds: { type: [{ type: Number }], default: undefined },
            status: { type: Boolean, default: true },
            order: { type: Number, default: 0 },
        }
    ],
    announcement: {
        showAnnouncement: {
            type: Boolean,
            default: true,
        },
        announcementText: {
            type: String,
            default: "",
        },
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true,
    }
});

module.exports = websiteSettingSchema;
