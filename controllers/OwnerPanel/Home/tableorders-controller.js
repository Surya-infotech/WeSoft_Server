const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Area = require("../../../models/Owner/ManageTable/area-model");
const Order = require("../../../models/Owner/Home/Order-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const { attachUpcomingWarningsToTables } = require("../../../utils/reservationSlotHelper");

const get_table_orders = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        if (!ownerId || !branchId) {
            return res.status(400).json({ message: "Owner ID and Branch ID are required" });
        }

        let owner = null;
        if (mongoose.Types.ObjectId.isValid(ownerId)) {
            owner = await Owner(req.db).findOne({ _id: ownerId });
        }
        if (!owner) {
            owner = await Owner(req.db).findOne({ ownerid: ownerId });
        }
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const numericBranchId = parseInt(branchId);

        // 1. Fetch tables for this branch
        const tables = await TableModel.find({ branchid: numericBranchId }).sort({ tableno: 1 });

        // 2. Fetch areas for this owner
        const areas = await AreaModel.find().sort({ areaname: 1 });

        // 2. Fetch branch details (currency, settings)
        const branch = await BranchModel.findOne({ branchid: numericBranchId, ownerid: owner.ownerid });
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: numericBranchId,
            ownerid: owner.ownerid
        }) || await BranchSettingModel.findOne({ branchid: numericBranchId });

        const branchObj = branch ? (branch.toObject ? branch.toObject() : { ...branch }) : {};
        if (branchSetting) {
            const bSettingObj = branchSetting.toObject ? branchSetting.toObject() : { ...branchSetting };
            branchObj.branchSetting = bSettingObj;
            branchObj.orderPrintSettings = bSettingObj.orderPrintSetting;
            branchObj.orderPrintSetting = bSettingObj.orderPrintSetting;
            branchObj.kotPrintSettings = bSettingObj.kotPrintSetting;
            branchObj.kotPrintSetting = bSettingObj.kotPrintSetting;
        }

        // 3. Fetch timezone & date formatting
        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "DD/MM/YYYY";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        // 4. Fetch current running orders for this branch (excluding Completed, Cancelled, Delivered)
        const runningOrders = await OrderModel.find({
            branchid: numericBranchId,
            orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] }
        }).sort({ orderno: -1 });

        const formattedOrders = runningOrders.map(order => {
            const obj = order.toObject ? order.toObject() : { ...order };
            if (obj.createdAt) {
                obj.orderDateFormatted = moment.tz(obj.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`);
            }
            return obj;
        });

        const { tables: enrichedTables, reservationSettings, timezone: branchTimezone } =
            await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: numericBranchId,
                tables,
                includeCustomerDetails: true,
            });

        return res.status(200).json({
            tables: enrichedTables,
            orders: formattedOrders,
            areas,
            branch: Object.keys(branchObj).length > 0 ? branchObj : null,
            reservationSettings,
            timezone: branchTimezone,
        });
    } catch (error) {
        console.log("Error fetching table orders data:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_table_orders
};