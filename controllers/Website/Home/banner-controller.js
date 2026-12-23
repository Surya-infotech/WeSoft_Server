const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Banner = require("../../../models/Owner/Marketing/banner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

/**
 * Fetch home banner details for website from the tenant owner database
 * Filtered by the current business (via x-subdomain / query) and branch _id (via query branchId / branch_id)
 * Resolves the branch _id to numeric branchid in the admin database, then filters banners
 */
const get_home_banners = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({ success: false, message: "Subdomain is required (x-subdomain header)", banners: [] });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();

        // 1. Find business in Admin database by subdomain
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found for this subdomain", banners: [] });
        }

        // 2. Find owner in Admin database
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found", banners: [] });
        }

        // 3. Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.models.Banner || ownerDbConnection.model("Banner", Banner);

        // 4. Resolve branch _id from query / header to numeric branchid using Admin database
        let resolvedBranchId = null;
        let branchDoc = null;

        branchDoc = await Branch_Admin(req.db).findOne({ _id: req.params.branchId, businessid: Number(business.businessid) }).lean();

        if (branchDoc) { resolvedBranchId = Number(branchDoc.branchid); }

        // 5. Query active banners for this business and resolved branchid
        let query = {
            ownerid: owner.ownerid,
            businessid: Number(business.businessid),
            status: true
        };

        if (resolvedBranchId) {
            // Show banners matching this specific branch OR business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null },
                { branchid: resolvedBranchId }
            ];
        } else {
            // If no branch is selected or resolved, only show business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null }
            ];
        }

        let banners = await BannerModel.find(query).sort({ order: 1 }).lean();

        return res.status(200).json({
            success: true,
            banners: banners || []
        });
    } catch (error) {
        console.error("Error in get_home_banners:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error fetching website banners"), banners: [] });
    }
};

module.exports = { get_home_banners };