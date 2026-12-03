const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const enrichBranchesWithOperationalStatus = async (branchList, db) => {
    if (!Array.isArray(branchList) || branchList.length === 0) return [];

    const ownerIds = [...new Set(branchList.map(b => b.ownerid))];
    const owners = await Owner(db).find({ ownerid: { $in: ownerIds } }).select("ownerid dbName").lean().catch(() => []);
    const ownerDbMap = {};
    owners.forEach(o => {
        if (o.dbName) ownerDbMap[o.ownerid] = o.dbName;
    });

    return Promise.all(branchList.map(async (b) => {
        const branchObj = typeof b.toObject === "function" ? b.toObject() : { ...b };
        const dbName = ownerDbMap[branchObj.ownerid];
        let operationalStatus = {
            isLive: false,
            status: "Offline",
            activeShift: null,
            lastOrderAt: null,
        };

        if (dbName) {
            try {
                const ownerDbConnection = await getDatabaseConnection(dbName);
                const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", require("../../../models/Owner/Home/posregistershift-model"));
                const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", require("../../../models/Owner/Home/Order-model"));

                const activeShift = await PosRegisterShiftModel.findOne({
                    branchid: branchObj.branchid,
                    status: "Open"
                }).sort({ shiftNo: -1 }).lean().catch(() => null);

                const lastOrder = await OrderModel.findOne({
                    branchid: branchObj.branchid
                }).sort({ createdAt: -1 }).select("createdAt orderid").lean().catch(() => null);

                operationalStatus = {
                    isLive: Boolean(activeShift),
                    status: activeShift ? "Live POS Active" : (lastOrder ? "Shift Closed" : "Offline"),
                    activeShift: activeShift ? {
                        shiftNo: activeShift.shiftNo,
                        posstationname: activeShift.posstationname,
                        openedByEmployeeName: activeShift.openedByEmployeeName,
                        openedAt: activeShift.openedAt,
                    } : null,
                    lastOrderAt: lastOrder?.createdAt || null,
                };
            } catch (err) {
                // Silently fallback if tenant DB is uninitialized
            }
        }

        return {
            ...branchObj,
            operationalStatus,
        };
    }));
};

const get_all_branches = async (req, res) => {
    try {
        const BranchModel = Branch_Admin(req.db);
        const result = await paginateQuery(BranchModel, req.query, {
            searchFields: ['branchname', 'businessname', 'phone', 'cityname', 'statename', 'countryname', 'address'],
            defaultSort: { branchname: 1 },
        });

        if (result.isPaginated) {
            result.data = await enrichBranchesWithOperationalStatus(result.data, req.db);
            return res.status(200).json(result);
        }
        const enriched = await enrichBranchesWithOperationalStatus(result.data || result || [], req.db);
        return res.status(200).json(enriched);
    } catch (error) {
        console.log("Error fetching all branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getBranchesByOwnerAndBusiness = async (req, res) => {
    try {
        const { businessid } = req.params;
        if (!businessid) return res.status(400).json({ message: "Missing ownerid or businessid query parameter." });
        const business = await Business_Admin(req.db).findOne({ _id: businessid });
        if (!business) return res.status(404).json({ message: "Business not found" });

        const Branch = Branch_Admin(req.db);
        const branches = await Branch.find({ ownerid: business.ownerid, businessid: business.businessid, status: true }).sort({ branchname: 1 });

        // Filter out branches where showbranchonuserside is explicitly false
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (owner && owner.dbName) {
            try {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
                const hiddenSettings = await BranchSettingModel.find({
                    businessid: business.businessid,
                    showbranchonuserside: false
                }).select('branchid').lean();
                const hiddenBranchIds = new Set(hiddenSettings.map(s => s.branchid));
                const filteredBranches = branches.filter(b => !hiddenBranchIds.has(b.branchid));
                return res.status(200).json(filteredBranches);
            } catch (settingError) {
                console.log("Error checking branch settings in getBranchesByOwnerAndBusiness:", settingError);
            }
        }

        return res.status(200).json(branches);
    } catch (error) {
        console.log("Error fetching branches by owner and business:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_tablereservation_branches = async (req, res) => {
    try {
        const BranchModel = Branch_Admin(req.db);
        const BusinessModel = Business_Admin(req.db);
        const allBranches = await BranchModel.find({ status: true }).sort({ branchname: 1 });

        if (!allBranches || allBranches.length === 0) {
            return res.status(200).json([]);
        }

        const ownerIds = [...new Set(allBranches.map(b => b.ownerid))];
        const owners = await Owner(req.db).find({ ownerid: { $in: ownerIds } });
        const ownerDbMap = {};
        for (const o of owners) {
            if (o.dbName) ownerDbMap[o.ownerid] = o.dbName;
        }

        const allowedBranchKeys = new Set();
        for (const ownerid of ownerIds) {
            const dbName = ownerDbMap[ownerid];
            if (!dbName) continue;
            try {
                const ownerDbConnection = await getDatabaseConnection(dbName);
                const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
                const validSettings = await BranchSettingModel.find({
                    tablereservation: true,
                    showbranchonuserside: { $ne: false }
                }).select('branchid businessid').lean();
                for (const s of validSettings) {
                    allowedBranchKeys.add(`${ownerid}_${s.branchid}`);
                }
            } catch (settingError) {
                console.log("Error checking table reservation branch settings for owner:", ownerid, settingError);
            }
        }

        const validBranches = allBranches.filter(b => allowedBranchKeys.has(`${b.ownerid}_${b.branchid}`));

        const branchesWithBusinessImage = await Promise.all(
            validBranches.map(async (branch) => {
                const business = await BusinessModel.findOne({ businessid: branch.businessid });
                return {
                    ...branch.toObject(),
                    businessImageUrl: business?.imageUrl || null
                };
            })
        );

        return res.status(200).json(branchesWithBusinessImage);
    } catch (error) {
        console.log("Error fetching table reservation branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_all_branches, getBranchesByOwnerAndBusiness, get_tablereservation_branches };