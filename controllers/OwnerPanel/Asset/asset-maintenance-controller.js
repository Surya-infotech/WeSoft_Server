const AssetMaintenance = require("../../../models/Owner/Asset/asset-maintenance-model");
const Asset = require("../../../models/Owner/Asset/asset-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_maintenance_logs = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MaintenanceModel = ownerDbConnection.models.AssetMaintenance || ownerDbConnection.model("AssetMaintenance", AssetMaintenance, "asset_maintenances");

        const baseFilter = {};
        if (selectedBranch && !isNaN(Number(selectedBranch))) {
            baseFilter.branchid = Number(selectedBranch);
        }
        if (selectedFiscalYear && !isNaN(Number(selectedFiscalYear))) {
            baseFilter.fiscalyearid = Number(selectedFiscalYear);
        }

        const result = await paginateQuery(MaintenanceModel, req.query, {
            baseFilter,
            searchFields: ["assetname", "assetcode", "maintenancetype", "servicedby", "notes", "servicedate"],
            defaultSort: { servicedate: -1, createdAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching maintenance logs:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_asset_maintenance_details = async (req, res) => {
    try {
        const { ownerId, assetId } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MaintenanceModel = ownerDbConnection.models.AssetMaintenance || ownerDbConnection.model("AssetMaintenance", AssetMaintenance, "asset_maintenances");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const asset = await AssetModel.findOne({ ownerid: owner.ownerid, _id: assetId });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        const logs = await MaintenanceModel.find({ ownerid: owner.ownerid, assetid: asset.assetid }).sort({ servicedate: -1, createdAt: -1 });
        return res.status(200).json(logs);
    } catch (error) {
        console.error("Error fetching asset maintenance details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_maintenance_log = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const {
            assetid,
            servicetype,
            servicedate,
            servicecost,
            vendorname,
            technicianname,
            description,
            nextduedate,
            statusafterservice,
            branchid,
        } = req.body;

        if (!assetid) return res.status(400).json({ message: "Asset selection is required" });
        if (!servicedate) return res.status(400).json({ message: "Service date is required" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MaintenanceModel = ownerDbConnection.models.AssetMaintenance || ownerDbConnection.model("AssetMaintenance", AssetMaintenance, "asset_maintenances");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
        const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear, "fiscalyears");

        const activeFiscalYear = await FiscalYearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i }
        });

        if (!activeFiscalYear) {
            return res.status(400).json({ message: "Fiscalyear is not found" });
        }

        const asset = await AssetModel.findOne({ ownerid: owner.ownerid, assetid: Number(assetid) });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        const branch = await BranchModel.findOne({ branchid: Number(branchid) });
        const currency = branch?.currency || req.body.currency || "";
        const currencysymbol = branch?.currencysymbol || req.body.currencysymbol || "";
        const currencyposition = branch?.currencyposition || req.body.currencyposition || "before";
        const decimal = branch?.decimal !== undefined ? Number(branch.decimal) : 2;
        const thousandseparator = branch?.thousandseparator || req.body.thousandseparator || ",";
        const decimalseparator = branch?.decimalseparator || req.body.decimalseparator || ".";

        const latest = await MaintenanceModel.findOne({ ownerid: owner.ownerid }).sort({ maintenanceid: -1 });
        const nextId = latest ? (Number(latest.maintenanceid) + 1) : 1;
        const now = new Date().toISOString();

        const newLog = new MaintenanceModel({
            ownerid: owner.ownerid,
            maintenanceid: nextId,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            assetid: asset.assetid,
            assetname: asset.assetname,
            branchid: branch.branchid,
            branchname: branch.branchname,
            servicetype: servicetype || "preventive",
            servicedate,
            servicecost: Number(servicecost) || 0,
            currency,
            currencysymbol,
            currencyposition,
            decimal,
            thousandseparator,
            decimalseparator,
            vendorname: vendorname ? vendorname.trim() : "",
            technicianname: technicianname ? technicianname.trim() : "",
            description: description ? description.trim() : "",
            nextduedate: nextduedate || "",
            statusafterservice: statusafterservice || "in_use",
            createdAt: now,
            updatedAt: now
        });

        await newLog.save();

        if (statusafterservice) {
            asset.status = statusafterservice;
            asset.updatedAt = now;
            await asset.save();
        }

        return res.status(201).json({ message: "Maintenance saved successfully", log: newLog });
    } catch (error) {
        console.error("Error adding maintenance:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_maintenance_log = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MaintenanceModel = ownerDbConnection.models.AssetMaintenance || ownerDbConnection.model("AssetMaintenance", AssetMaintenance, "asset_maintenances");

        const log = await MaintenanceModel.findById(req.params.maintenanceId);
        if (!log) return res.status(404).json({ message: "Maintenance not found" });

        await MaintenanceModel.findByIdAndDelete(req.params.maintenanceId);
        return res.status(200).json({ message: "Maintenance deleted successfully" });
    } catch (error) {
        console.error("Error deleting maintenance log:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_maintenance_logs,
    get_asset_maintenance_details,
    add_maintenance_log,
    delete_maintenance_log
};