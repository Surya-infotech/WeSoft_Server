const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

/**
 * Fetch feature cards from owner database website setting table
 * Filtered by website subdomain (x-subdomain header)
 */
const get_website_features = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({
                success: false,
                message: "Subdomain is required (x-subdomain header)",
                features: []
            });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();

        // 1. Find business in Admin database by subdomain
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({
                success: false,
                message: "Business not found for this subdomain",
                features: []
            });
        }

        // 2. Find owner in Admin database
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({
                success: false,
                message: "Owner database not found",
                features: []
            });
        }

        // 3. Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WebsiteSettingModel = ownerDbConnection.models.WebsiteSetting || ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

        // 4. Query website setting for this owner and business
        const setting = await WebsiteSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: business.businessid
        }).lean();

        const features = (setting && Array.isArray(setting.features)) ? setting.features : [];

        return res.status(200).json({
            success: true,
            features,
            showwebsite: setting && setting.showwebsite !== undefined ? setting.showwebsite : true
        });
    } catch (error) {
        console.error("Error in get_website_features:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching website features"),
            features: []
        });
    }
};

module.exports = {
    get_website_features
};