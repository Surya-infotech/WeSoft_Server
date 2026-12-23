const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Banner = require("../../../models/Owner/Marketing/banner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

// 1. Regular flow: Get active branch banners by branchId (Admin DB lookup)
// Checks whether banner type is business (applies to all branches) or branch (specific branch), same as website
const get_branch_banners = async (req, res) => {
    try {
        const { branchId } = req.params;
        if (!branchId) {
            return res.status(400).json({ success: false, message: "branchId is required", banners: [] });
        }

        const branch = await Branch_Admin(req.db).findOne({ _id: branchId }).lean();
        if (!branch) {
            return res.status(404).json({ success: false, message: "Branch not found", banners: [] });
        }

        const owner = await Owner(req.db).findOne({ ownerid: branch.ownerid }).lean();
        if (!owner) {
            return res.status(404).json({ success: false, message: "Owner not found", banners: [] });
        }
        if (!owner.dbName) {
            return res.status(400).json({ success: false, message: "Database not found for this owner", banners: [] });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.models.Banner || ownerDbConnection.model("Banner", Banner);

        const resolvedBranchId = Number(branch.branchid);

        let query = {
            ownerid: Number(owner.ownerid),
            status: true
        };

        if (branch.businessid !== undefined && branch.businessid !== null) {
            query.businessid = Number(branch.businessid);
        }

        if (resolvedBranchId) {
            // Show banners matching this specific branch OR business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null },
                { branchid: 0 },
                { branchid: resolvedBranchId }
            ];
        } else {
            // If no branch is selected or resolved, only show business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null },
                { branchid: 0 }
            ];
        }

        const banners = await BannerModel.find(query)
            .sort({ order: 1, bannerid: 1 })
            .lean();

        return res.status(200).json({
            success: true,
            banners: banners || []
        });
    } catch (error) {
        console.error("Error in get_branch_banners:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching banners"),
            banners: []
        });
    }
};

// 2. QR Code flow: Get active branch banners by scanner (Owner DB lookup by ownerId & branchId)
// Checks whether banner type is business (applies to all branches) or branch (specific branch), same as website
const get_branch_banners_byscanner = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        if (!ownerId || !branchId) {
            return res.status(400).json({ success: false, message: "ownerId and branchId are required", banners: [] });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId }).lean();
        if (!owner) {
            return res.status(404).json({ success: false, message: "Owner not found", banners: [] });
        }
        if (!owner.dbName) {
            return res.status(400).json({ success: false, message: "Database not found for this owner", banners: [] });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
       
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.model("Branches", Branch);
        const branch = await BranchModel.findOne({ _id: branchId }).lean();
        if (!branch) {
            return res.status(404).json({ success: false, message: "Branch not found", banners: [] });
        }

        const BannerModel = ownerDbConnection.models.Banner || ownerDbConnection.model("Banner", Banner);

        const resolvedBranchId = Number(branch.branchid);

        let query = {
            ownerid: Number(owner.ownerid),
            status: true
        };

        if (branch.businessid !== undefined && branch.businessid !== null) {
            query.businessid = Number(branch.businessid);
        }

        if (resolvedBranchId) {
            // Show banners matching this specific branch OR business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null },
                { branchid: 0 },
                { branchid: resolvedBranchId }
            ];
        } else {
            // If no branch is selected or resolved, only show business-wide banners
            query.$or = [
                { bannerLevel: "business" },
                { branchid: null },
                { branchid: 0 }
            ];
        }

        const banners = await BannerModel.find(query)
            .sort({ order: 1, bannerid: 1 })
            .lean();

        return res.status(200).json({
            success: true,
            banners: banners || []
        });
    } catch (error) {
        console.error("Error in get_branch_banners_byscanner:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching banners by scanner"),
            banners: []
        });
    }
};

module.exports = {
    get_branch_banners,
    get_branch_banners_byscanner
};