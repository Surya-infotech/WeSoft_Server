const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const WaiterRequest = require("../../../models/Owner/ManageTable/waiter-request-model");
const { notifyWaitersOnTableCall } = require("../../../utils/fcmNotificationService");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_tabledetails = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const TableModel = ownerDbConnection.model("Table", Table);

        const branch = await BranchModel.findOne({ branchid: req.params.branchId });
        if (!branch) return res.status(404).json({ message: "Branch not found" });
        const tables = await TableModel.findOne({ _id: req.params.tableId });
        if (!tables) return res.status(404).json({ message: "Table not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();

        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHours = await BranchHoursModel.findOne({
            branchid: branch.branchid
        }).select('timezone workinghours').lean();

        const branchData = branch.toObject ? branch.toObject() : { ...branch };
        branchData.ordertypes = branchSetting?.ordertypes || [];
        branchData.orderTypeDetails = (branchSetting?.ordertypes || branch.ordertypes || [])
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));
        branchData.taxes = branchSetting?.taxes || branch.taxes || [];
        branchData.branchTaxes = branchSetting?.taxes || branch.taxes || [];
        branchData.taxApplicationMode = branchSetting?.taxApplicationMode || "apply_all";
        branchData.itemTaxOverridesBranch = branchSetting?.itemTaxOverridesBranch ?? false;
        branchData.itemTaxOverridesOrderType = branchSetting?.itemTaxOverridesOrderType ?? false;
        branchData.orderTypeTaxOverridesBranch = branchSetting?.orderTypeTaxOverridesBranch ?? false;
        branchData.inclusiveTaxIncreasesPrice = branchSetting?.inclusiveTaxIncreasesPrice ?? false;
        branchData.additionalCharges = branchSetting?.additionalCharges || [];
        branchData.specialDayCharges = branchSetting?.specialDayCharges || [];
        branchData.roundoff = branchSetting?.roundoff || { status: false };
        branchData.branchSetting = branchSetting || null;
        branchData.branchHours = branchHours ? {
            timezone: branchHours.timezone,
            workinghours: branchHours.workinghours || []
        } : null;
        branchData.afterHoursOrdering = branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] };

        return res.status(200).json({ branchDetails: branchData, tableDetails: tables });
    } catch (error) {
        console.log("Error fetching table details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const request_waiter = async (req, res) => {
    try {
        const { ownerId, branchId, tableId, tableno, reason } = req.body;

        if (!ownerId || !branchId || !tableno) {
            return res.status(400).json({ message: "Owner ID, Branch ID and Table Number are required" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WaiterRequestModel = ownerDbConnection.model("WaiterRequest", WaiterRequest);

        // Anti-spam rate limiting: check if a pending request exists from this table in the last 60 seconds
        const sixtySecondsAgoDate = new Date(Date.now() - 60 * 1000);
        const sixtySecondsAgoIso = sixtySecondsAgoDate.toISOString();
        const existingRecentRequest = await WaiterRequestModel.findOne({
            branchid: Number(branchId),
            tableno: String(tableno),
            status: "PENDING",
            $or: [
                { createdAt: { $gte: sixtySecondsAgoIso } },
                { createdAt: { $gte: sixtySecondsAgoDate } },
            ],
        }).sort({ createdAt: -1 });

        if (existingRecentRequest) {
            return res.status(200).json({
                success: true,
                alreadyNotified: true,
                message: "Waiter has already been notified for this table. Please wait a moment.",
                requestId: existingRecentRequest._id,
            });
        }

        const nowIso = new Date().toISOString();
        const newRequest = await WaiterRequestModel.create({
            ownerid: owner.ownerid,
            branchid: Number(branchId),
            tableId: tableId ? String(tableId) : "",
            tableno: String(tableno),
            reason: reason || "General Assistance",
            status: "PENDING",
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        // Trigger push notification to all active waiters in this branch
        try {
            await notifyWaitersOnTableCall({
                owner,
                branchId: Number(branchId),
                tableNo: String(tableno),
                tableId: tableId ? String(tableId) : "",
                reason: reason || "General Assistance",
                requestId: String(newRequest._id),
                ownerDbConnection,
                waitForPush: false,
            });
        } catch (notifErr) {
            console.error("Error sending waiter push notification:", notifErr);
        }

        return res.status(200).json({
            success: true,
            message: "Waiter requested successfully",
            requestId: newRequest._id,
        });
    } catch (error) {
        console.error("Error requesting waiter:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_tabledetails, request_waiter };