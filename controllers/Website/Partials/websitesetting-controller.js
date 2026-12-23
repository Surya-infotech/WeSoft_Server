const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
const Policy = require("../../../models/Owner/System/policy-model");
const Subscriber = require("../../../models/Owner/Marketing/subscriber-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const check_website_status = async (req, res) => {
    try {
        const subdomain = (req.headers["x-subdomain"]).trim().toLowerCase();
        if (!subdomain) {
            return res.status(400).json({ success: false, message: "Subdomain is required", isWebsiteEnabled: false });
        }

        // 1. Check in admin database if subdomain exists in business table
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found for this subdomain", isWebsiteEnabled: false });
        }

        // 2. Get ownerid and find owner in admin database
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found", isWebsiteEnabled: false });
        }

        // 3. Connect to that owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WebsiteSettingModel = ownerDbConnection.models.WebsiteSetting || ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        // 4. Check website setting in that owner database
        const setting = await WebsiteSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: business.businessid
        });

        // 5. Check if showwebsite is true or false
        const showwebsite = setting && setting.showwebsite !== undefined ? Boolean(setting.showwebsite) : true;
        const isWebsiteEnabled = showwebsite && business.status !== false;

        // 6. Fetch active policies for this business from owner database
        let policies = [];
        try {
            const PolicyModel = ownerDbConnection.models.Policy || ownerDbConnection.model("Policy", Policy);
            policies = await PolicyModel.find({
                businessid: Number(business.businessid),
                status: true
            }).sort({ policyid: 1 }).lean();
        } catch (policyErr) {
            console.error("Error fetching policies in check_website_status:", policyErr);
        }

        const { getOwnerActiveModules, resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
        const resolvedAdminDb = await resolveAdminConnection(req);
        const { modules } = await getOwnerActiveModules(resolvedAdminDb, owner.ownerid);
        const giftCardsEnabled = await isGiftCardProgramActive(
            ownerDbConnection,
            business.businessid,
            modules?.giftcards === true
        );

        return res.status(200).json({
            success: true,
            isWebsiteEnabled,
            showwebsite,
            business: {
                businessid: business.businessid,
                businessname: business.businessname,
                subdomain: business.subdomain,
                imageUrl: business.imageUrl || "",
                email: business.email || "",
                aboutus: business.aboutus || "",
                socialmedia: business.socialmedia || []
            },
            policies: policies || [],
            ownerid: owner.ownerid,
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            rewardsEnabled: modules?.rewards === true,
            giftCardsEnabled,
            cashbackEnabled: modules?.cashback === true,
            aiAssistantEnabled: modules?.aiassistant === true,
        });
    } catch (error) {
        console.error("Error in check_website_status:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error checking website status"),
            isWebsiteEnabled: false
        });
    }
};

const get_aboutus_setting = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({ success: false, message: "Subdomain is required", aboutus: null });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found", aboutus: null });
        }

        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found", aboutus: null });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WebsiteSettingModel = ownerDbConnection.models.WebsiteSetting || ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        const setting = await WebsiteSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: business.businessid
        }).lean();

        return res.status(200).json({
            success: true,
            aboutus: setting?.aboutus || null,
            business: {
                businessname: business.businessname,
                aboutus: business.aboutus,
                imageUrl: business.imageUrl,
                email: business.email,
                socialmedia: business.socialmedia
            }
        });
    } catch (error) {
        console.error("Error in get_aboutus_setting:", error);
        return res.status(500).json({ success: false, message: "Server error fetching about us", aboutus: null });
    }
};

const subscribe_newsletter = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({ success: false, message: "Subdomain is required" });
        }

        const { email } = req.body;
        if (!email || typeof email !== "string" || !email.trim()) {
            return res.status(400).json({ success: false, message: "Valid email is required" });
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const normalizedEmail = email.trim().toLowerCase();
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ success: false, message: "Please provide a valid email address" });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found for this subdomain" });
        }

        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SubscriberModel = ownerDbConnection.models.Subscriber || ownerDbConnection.model("Subscriber", Subscriber);

        // Check if this email is already registered for this business
        const existingSubscriber = await SubscriberModel.findOne({
            businessid: business.businessid,
            email: normalizedEmail
        });

        const now = new Date().toISOString();

        if (existingSubscriber) {
            if (existingSubscriber.status !== "Subscribed") {
                existingSubscriber.status = "Subscribed";
                existingSubscriber.updatedAt = now;
                await existingSubscriber.save();
            }
            return res.status(200).json({
                success: true,
                message: "You are already subscribed to our newsletter!"
            });
        }

        // Get max subscriberid for auto-incrementing
        const maxSubscriber = await SubscriberModel.findOne().sort({ subscriberid: -1 });
        const nextId = maxSubscriber && maxSubscriber.subscriberid ? parseInt(maxSubscriber.subscriberid, 10) + 1 : 1;

        const newSubscriber = await SubscriberModel.create({
            subscriberid: nextId,
            ownerid: owner.ownerid,
            businessid: business.businessid,
            businessname: business.businessname || "",
            email: normalizedEmail,
            status: "Subscribed",
            createdAt: now,
            updatedAt: now
        });

        return res.status(201).json({
            success: true,
            message: "Thank you for subscribing to our newsletter!",
            subscriber: {
                subscriberid: newSubscriber.subscriberid,
                email: newSubscriber.email,
                businessname: newSubscriber.businessname
            }
        });
    } catch (error) {
        console.error("Error in subscribe_newsletter:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error subscribing to newsletter") });
    }
};

const get_announcement_setting = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({ success: false, message: "Subdomain is required", announcement: null });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found", announcement: null });
        }

        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found", announcement: null });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WebsiteSettingModel = ownerDbConnection.models.WebsiteSetting || ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        const setting = await WebsiteSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: business.businessid
        }).lean();

        const defaultAnnouncement = {
            showAnnouncement: true,
            announcementText: ""
        };

        const announcement = setting?.announcement ? {
            showAnnouncement: setting.announcement.showAnnouncement !== undefined ? Boolean(setting.announcement.showAnnouncement) : true,
            announcementText: setting.announcement.announcementText || ""
        } : defaultAnnouncement;

        return res.status(200).json({
            success: true,
            announcement,
            showwebsite: setting && setting.showwebsite !== undefined ? Boolean(setting.showwebsite) : true
        });
    } catch (error) {
        console.error("Error in get_announcement_setting:", error);
        return res.status(500).json({ success: false, message: "Server error fetching announcement setting", announcement: null });
    }
};

module.exports = {
    check_website_status,
    get_aboutus_setting,
    get_announcement_setting,
    subscribe_newsletter
};