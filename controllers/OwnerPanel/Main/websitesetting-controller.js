const mongoose = require("mongoose");
const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
const Business = require("../../../models/Owner/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const sanitizeFeatures = (rawFeatures) => {
    if (!Array.isArray(rawFeatures)) {
        return [];
    }
    return rawFeatures.slice(0, 4).map((f) => {
        const clean = {
            title: String(f.title || "").trim(),
            desc: String(f.desc || "").trim(),
            icon: String(f.icon || "delivery").trim(),
            iconClass: String(f.iconClass || "feature-icon-green").trim(),
        };
        if (f._id && mongoose.Types.ObjectId.isValid(f._id)) {
            clean._id = f._id;
        }
        return clean;
    });
};

const sanitizeAboutUs = (rawAboutUs) => {
    if (!rawAboutUs || typeof rawAboutUs !== "object") {
        return {};
    }

    const rawPillars = Array.isArray(rawAboutUs.pillars) ? rawAboutUs.pillars : [];
    const sanitizedPillars = rawPillars.slice(0, 4).map((p) => {
        const clean = {
            title: String(p.title || "").trim(),
            text: String(p.text || "").trim(),
            icon: String(p.icon || "organic").trim(),
            colorClass: String(p.colorClass || "green").trim(),
        };
        if (p._id && mongoose.Types.ObjectId.isValid(p._id)) {
            clean._id = p._id;
        }
        return clean;
    });

    const rawHeroBadges = Array.isArray(rawAboutUs.heroBadges) ? rawAboutUs.heroBadges : [];
    const sanitizedHeroBadges = rawHeroBadges.slice(0, 3).map((b) => String(b || "").trim());

    return {
        heroBadge: String(rawAboutUs.heroBadge || "").trim(),
        heroTitle: String(rawAboutUs.heroTitle || "").trim(),
        heroHighlight: String(rawAboutUs.heroHighlight || "").trim(),
        heroLead: String(rawAboutUs.heroLead || "").trim(),
        heroBadges: sanitizedHeroBadges,

        valuesSubtitle: String(rawAboutUs.valuesSubtitle || "").trim(),
        valuesTitle: String(rawAboutUs.valuesTitle || "").trim(),
        valuesDesc: String(rawAboutUs.valuesDesc || "").trim(),
        pillars: sanitizedPillars,

        storyQuote: String(rawAboutUs.storyQuote || "").trim(),
        storyAuthor: String(rawAboutUs.storyAuthor || "").trim(),

        ctaTitle: String(rawAboutUs.ctaTitle || "").trim(),
        ctaDesc: String(rawAboutUs.ctaDesc || "").trim(),
        ctaMenuBtnText: String(rawAboutUs.ctaMenuBtnText || "").trim(),
        ctaBookingBtnText: String(rawAboutUs.ctaBookingBtnText || "").trim(),
    };
};

const sanitizeAnnouncement = (rawAnnouncement) => {
    if (!rawAnnouncement || typeof rawAnnouncement !== "object") {
        return {
            showAnnouncement: true,
            announcementText: ""
        };
    }
    return {
        showAnnouncement: rawAnnouncement.showAnnouncement !== undefined ? Boolean(rawAnnouncement.showAnnouncement) : true,
        announcementText: String(rawAnnouncement.announcementText || "").trim().slice(0, 100)
    };
};

const sanitizeShowcases = (rawShowcases) => {
    if (!Array.isArray(rawShowcases)) {
        return [];
    }
    return rawShowcases.map((s, index) => {
        const type = ["menu", "category", "item", "combo", "unlimited"].includes(s.type) ? s.type : "item";
        const clean = {
            title: String(s.title || "").trim(),
            subtitle: String(s.subtitle || "").trim(),
            tag: String(s.tag || "").trim(),
            tagColor: String(s.tagColor || "pill-emerald").trim(),
            type,
            status: s.status !== undefined ? Boolean(s.status) : true,
            order: !isNaN(Number(s.order)) ? Number(s.order) : index,
        };

        if (s._id && mongoose.Types.ObjectId.isValid(s._id)) {
            clean._id = s._id;
        }

        if (type === "menu") {
            const ids = Array.isArray(s.menuIds) && s.menuIds.length > 0
                ? s.menuIds.map(Number).filter(n => !isNaN(n))
                : (s.menuId !== null && s.menuId !== undefined && s.menuId !== "" ? [Number(s.menuId)] : []);
            if (ids.length > 0) clean.menuIds = ids;
        } else if (type === "category") {
            const ids = Array.isArray(s.categoryIds) && s.categoryIds.length > 0
                ? s.categoryIds.map(Number).filter(n => !isNaN(n))
                : (s.categoryId !== null && s.categoryId !== undefined && s.categoryId !== "" ? [Number(s.categoryId)] : []);
            if (ids.length > 0) clean.categoryIds = ids;
        } else if (type === "item") {
            clean.itemIds = Array.isArray(s.itemIds) ? s.itemIds.map(Number).filter(n => !isNaN(n)) : [];
        } else if (type === "combo") {
            clean.comboIds = Array.isArray(s.comboIds) ? s.comboIds.map(Number).filter(n => !isNaN(n)) : [];
        } else if (type === "unlimited") {
            clean.unlimitedIds = Array.isArray(s.unlimitedIds) ? s.unlimitedIds.map(Number).filter(n => !isNaN(n)) : [];
        }

        return clean;
    });
};

const get_websitesetting_by_businessid = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!ownerId || !businessId) {
            return res.status(400).json({ message: "Owner ID and Business ID are required" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const WebsiteSettingModel = ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        // Find business by MongoDB _id or businessid
        let business = null;
        if (businessId.match(/^[0-9a-fA-F]{24}$/)) {
            business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });
        }
        if (!business) {
            business = await BusinessModel.findOne({ ownerid: owner.ownerid, businessid: businessId });
        }

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        let setting = await WebsiteSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: business.businessid,
        });

        if (!setting) {
            const now = new Date().toISOString();

            // Store website setting details exclusively in Owner database with empty features
            const newOwnerSetting = new WebsiteSettingModel({
                ownerid: owner.ownerid,
                businessid: business.businessid,
                showwebsite: true,
                features: [],
                createdAt: now,
                updatedAt: now
            });
            await newOwnerSetting.save();
            setting = newOwnerSetting;
        }

        const settingObj = setting.toObject ? setting.toObject() : setting;
        if (!Array.isArray(settingObj.features)) {
            settingObj.features = [];
        }
        if (!Array.isArray(settingObj.showcases)) {
            settingObj.showcases = [];
        }
        if (!settingObj.announcement) {
            settingObj.announcement = {
                showAnnouncement: true,
                announcementText: ""
            };
        }

        return res.status(200).json({
            websiteSetting: settingObj,
            businessname: business.businessname,
            subdomain: business.subdomain || ""
        });
    } catch (error) {
        console.error("Error fetching website setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_websitesetting = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;
        const { showwebsite, features, aboutus, announcement, showcases } = req.body;

        if (showwebsite === undefined && features === undefined && aboutus === undefined && announcement === undefined && showcases === undefined) {
            return res.status(400).json({ message: "No settings provided to update" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const WebsiteSettingModel = ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        // Find business
        let business = null;
        if (businessId.match(/^[0-9a-fA-F]{24}$/)) {
            business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });
        }
        if (!business) {
            business = await BusinessModel.findOne({ ownerid: owner.ownerid, businessid: businessId });
        }

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        const now = new Date().toISOString();
        const updateFields = {
            ownerid: owner.ownerid,
            businessid: business.businessid,
            updatedAt: now
        };

        if (showwebsite !== undefined) {
            updateFields.showwebsite = Boolean(showwebsite);
        }
        if (features !== undefined) {
            updateFields.features = sanitizeFeatures(features);
        }
        if (aboutus !== undefined) {
            updateFields.aboutus = sanitizeAboutUs(aboutus);
        }
        if (showcases !== undefined) {
            updateFields.showcases = sanitizeShowcases(showcases);
        }
        if (announcement !== undefined) {
            updateFields.announcement = sanitizeAnnouncement(announcement);
        }

        // Update/Upsert exclusively in Owner Database
        const updatedOwnerSetting = await WebsiteSettingModel.findOneAndUpdate(
            {
                ownerid: owner.ownerid,
                businessid: business.businessid
            },
            {
                $set: updateFields,
                $setOnInsert: {
                    createdAt: now
                }
            },
            { new: true, upsert: true, setDefaultsOnInsert: true }
        );

        return res.status(200).json({
            message: "Website setting updated successfully",
            websiteSetting: updatedOwnerSetting
        });
    } catch (error) {
        console.error("Error updating website setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_websitesetting_by_businessid,
    update_websitesetting
};