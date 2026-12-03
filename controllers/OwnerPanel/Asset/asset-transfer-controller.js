const AssetTransfer = require("../../../models/Owner/Asset/asset-transfer-model");
const Asset = require("../../../models/Owner/Asset/asset-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_transfers = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");

        const baseFilter = {};
        if (selectedBranch && !isNaN(Number(selectedBranch))) {
            baseFilter.$or = [{ frombranchid: Number(selectedBranch) }, { tobranchid: Number(selectedBranch) }];
        }
        if (selectedFiscalYear && !isNaN(Number(selectedFiscalYear))) {
            baseFilter.fiscalyearid = Number(selectedFiscalYear);
        }

        const result = await paginateQuery(TransferModel, req.query, {
            baseFilter,
            searchFields: ["assetname", "assetcode", "frombranchname", "tobranchname", "reason", "transferdate", "status"],
            defaultSort: { transferdate: -1, createdAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching transfers:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_asset_transfer_details = async (req, res) => {
    try {
        const { ownerId, assetId } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const asset = await AssetModel.findOne({ ownerid: owner.ownerid, _id: assetId });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        const transfers = await TransferModel.find({ ownerid: owner.ownerid, assetid: asset.assetid }).sort({ transferdate: -1, createdAt: -1 });
        return res.status(200).json(transfers);
    } catch (error) {
        console.error("Error fetching asset transfer details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { assetid, tobranchid, transferdate, reason } = req.body;
        if (!assetid || !tobranchid) {
            return res.status(400).json({ message: "Asset and destination branch are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");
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

        if (Number(asset.branchid) === Number(tobranchid)) {
            return res.status(400).json({ message: "Destination branch must be different from source branch" });
        }

        const fromBranch = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: Number(asset.branchid) });
        const toBranch = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: Number(tobranchid) });

        const frombranchname = fromBranch ? (fromBranch.branchname || "") : asset.branchname;
        const tobranchname = toBranch ? (toBranch.branchname || "") : `Branch ${tobranchid}`;

        const latest = await TransferModel.findOne({ ownerid: owner.ownerid }).sort({ transferid: -1 });
        const nextId = latest ? (Number(latest.transferid) + 1) : 1;
        const now = new Date().toISOString();

        const newTransfer = new TransferModel({
            ownerid: owner.ownerid,
            transferid: nextId,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            assetid: asset.assetid,
            assetname: asset.assetname,
            frombranchid: asset.branchid,
            frombranchname,
            tobranchid: Number(tobranchid),
            tobranchname,
            transferdate: transferdate || now.split("T")[0],
            receiveddate: "",
            reason: reason ? reason.trim() : "",
            status: "dispatched",
            createdAt: now,
            updatedAt: now
        });

        await newTransfer.save();

        asset.status = "in_transit";
        asset.updatedAt = now;
        await asset.save();

        return res.status(201).json({ message: "Transfer added successfully", transfer: newTransfer });
    } catch (error) {
        console.error("Error creating asset transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const receive_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });

        if (!transfer) return res.status(404).json({ message: "Transfer not found" });
        if (transfer.status === "received") {
            return res.status(400).json({ message: "Transfer is already marked as received" });
        }

        const now = new Date().toISOString();
        transfer.status = "received";
        transfer.receiveddate = now.split("T")[0];
        transfer.updatedAt = now;
        await transfer.save();

        const asset = await AssetModel.findOne({ ownerid: owner.ownerid, assetid: Number(transfer.assetid) });
        if (asset) {
            if (!asset.originalbranchid) {
                asset.originalbranchid = transfer.frombranchid;
                asset.originalbranchname = transfer.frombranchname;
                asset.originalcurrency = asset.currency;
                asset.originalcurrencysymbol = asset.currencysymbol;
                asset.originalcurrencyposition = asset.currencyposition;
                asset.originaldecimal = asset.decimal;
                asset.originalthousandseparator = asset.thousandseparator;
                asset.originaldecimalseparator = asset.decimalseparator;
            }
            asset.branchid = transfer.tobranchid;
            asset.branchname = transfer.tobranchname;
            asset.status = "in_use";
            asset.updatedAt = now;
            await asset.save();
        }

        return res.status(200).json({ message: "Transfer received successfully", transfer });
    } catch (error) {
        console.error("Error receiving transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });

        if (!transfer) return res.status(404).json({ message: "Transfer not found" });
        if (transfer.status === "received") {
            return res.status(400).json({ message: "Cannot cancel an already received transfer" });
        }

        const now = new Date().toISOString();
        transfer.status = "cancelled";
        transfer.updatedAt = now;
        await transfer.save();

        const asset = await AssetModel.findOne({ ownerid: owner.ownerid, assetid: Number(transfer.assetid) });
        if (asset) {
            asset.status = "in_use";
            asset.updatedAt = now;
            await asset.save();
        }

        return res.status(200).json({ message: "Transfer cancelled successfully", transfer });
    } catch (error) {
        console.error("Error cancelling transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_transfers,
    get_asset_transfer_details,
    create_transfer,
    receive_transfer,
    cancel_transfer
};