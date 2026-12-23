const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const get_business_branches = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"] || req.query.subdomain;
        if (!subdomainHeader) {
            return res.status(400).json({ success: false, message: "Subdomain is required (x-subdomain header)", branches: [] });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();

        // 1. Get business from Admin database by subdomain
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({ success: false, message: "Business not found for this subdomain", branches: [] });
        }

        // 2. Get owner from Admin database to retrieve owner's dbName
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({ success: false, message: "Owner database not found", branches: [] });
        }

        // 3. Connect to Owner database and get branch IDs where showbranchonuserside is true
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        let activeBranchIds = new Set();
        try {
            const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
            const activeSettings = await BranchSettingModel.find({
                businessid: Number(business.businessid),
                showbranchonuserside: true
            }).select("branchid").lean();
            activeBranchIds = new Set(activeSettings.map((s) => Number(s.branchid)));
        } catch (setErr) {
            console.error("Error reading branch settings from owner database:", setErr);
        }

        // 4. Get active branches for this business from the Admin database branch table
        const adminBranches = await Branch_Admin(req.db).find({
            businessid: Number(business.businessid),
            ownerid: business.ownerid,
            status: true
        }).sort({ branchid: 1 }).lean();

        // 5. Filter branches where showbranchonuserside is true
        const branches = adminBranches.filter((b) => activeBranchIds.has(Number(b.branchid)));

        return res.status(200).json({
            success: true,
            branches
        });
    } catch (error) {
        console.error("Error in get_business_branches:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching website branches"),
            branches: []
        });
    }
};

const get_branch_settings = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) { return res.status(400).json({ success: false, message: "Subdomain is required (x-subdomain header)" }); }
        const subdomain = String(subdomainHeader).trim().toLowerCase();

        const business = await Business_Admin(req.db).findOne({ subdomain }).lean();
        if (!business) { return res.status(404).json({ success: false, message: "Business not found for this subdomain" }); }

        const branchDoc = await Branch_Admin(req.db).findOne({ _id: req.params.branchId, businessid: Number(business.businessid) }).lean();
        if (!branchDoc) { return res.status(404).json({ success: false, message: "Branch not found for this business" }); };

        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid }).lean();
        if (!owner || !owner.dbName) { return res.status(404).json({ success: false, message: "Owner database not found" }); }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

        let branchSetting = await BranchSettingModel.findOne({ businessid: Number(business.businessid), branchid: branchDoc.branchid }).lean();

        let branchHours = await BranchHoursModel.findOne({ businessid: Number(business.businessid), branchid: branchDoc.branchid }).lean();

        if (branchSetting && Array.isArray(branchSetting.ordertypes)) {
            branchSetting.ordertypes = branchSetting.ordertypes.filter(
                (ot) => String(ot.ordertypename || "").trim().toLowerCase() !== "takeaway"
            );
        }

        if (branchSetting) {
            if (!branchSetting.afterHoursOrdering) {
                branchSetting.afterHoursOrdering = {
                    status: false,
                    allowedOrderTypes: []
                };
            }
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
            branchSetting: branchSetting,
            branchHours: branchHours,
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            rewardsEnabled: modules?.rewards === true,
            giftCardsEnabled,
            cashbackEnabled: modules?.cashback === true,
            aiAssistantEnabled: modules?.aiassistant === true,
        });
    } catch (error) {
        console.error("Error in get_branch_settings:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching branch settings")
        });
    }
};

module.exports = {
    get_business_branches,
    get_branch_settings
};