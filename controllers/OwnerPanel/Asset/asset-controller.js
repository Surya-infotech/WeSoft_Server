const Asset = require("../../../models/Owner/Asset/asset-model");
const AssetCategory = require("../../../models/Owner/Asset/asset-category-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_assets = async (req, res) => {
    try {
        const { selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const baseFilter = { ownerid: owner.ownerid };
        if (selectedBranch && !isNaN(Number(selectedBranch))) {
            baseFilter.branchid = Number(selectedBranch);
        }

        const result = await paginateQuery(AssetModel, req.query, {
            baseFilter,
            searchFields: ["assetname", "assetcode", "categoryname", "brand", "model", "serialnumber"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching assets:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_asset = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const asset = await AssetModel.findOne({ _id: req.params.assetId });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        return res.status(200).json(asset);
    } catch (error) {
        console.error("Error fetching asset:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_asset = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const {
            assetname,
            assetcode,
            serialnumber,
            categoryid,
            category,
            branchid,
            location,
            purchasecost,
            purchasedate,
            currency: reqCurrency,
            currencysymbol: reqCurrencySymbol,
            currencyposition: reqCurrencyPosition,
            decimal: reqDecimal,
            thousandseparator: reqThousandSeparator,
            decimalseparator: reqDecimalSeparator,
            warrantyexpiry,
            status,
            notes
        } = req.body;

        if (!assetname || !assetname.trim()) {
            return res.status(400).json({ message: "Asset name is required" });
        }
        if (!branchid) {
            return res.status(400).json({ message: "Branch assignment is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
        const CategoryModel = ownerDbConnection.models.AssetCategory || ownerDbConnection.model("AssetCategory", AssetCategory, "asset_categories");

        const branch = await BranchModel.findOne({ branchid: Number(branchid) });
        if (!branch) return res.status(400).json({ message: "Branch not found" });

        const branchname = branch ? (branch.branchname || "") : "";
        const currency = branch?.currency || reqCurrency || "";
        const currencysymbol = branch?.currencysymbol || reqCurrencySymbol || "";
        const currencyposition = branch?.currencyposition || reqCurrencyPosition || "before";
        const decimal = branch?.decimal !== undefined ? Number(branch.decimal) : (reqDecimal !== undefined ? Number(reqDecimal) : 2);
        const thousandseparator = branch?.thousandseparator || reqThousandSeparator || ",";
        const decimalseparator = branch?.decimalseparator || reqDecimalSeparator || ".";

        let categoryName = category || "";
        if (categoryid) {
            const cat = await CategoryModel.findOne({ categoryid: Number(categoryid) });
            if (cat) categoryName = cat.categoryname;
        }

        const maxAssetId = await AssetModel.findOne({ ownerid: owner.ownerid }).sort({ assetid: -1 });
        const assetId = maxAssetId ? parseInt(maxAssetId.assetid) + 1 : 1;
        const finalCode = assetcode && assetcode.trim() ? assetcode.trim() : ("AST-" + String(assetId).padStart(4, "0"));
        const now = new Date().toISOString();

        const newAsset = new AssetModel({
            ownerid: owner.ownerid,
            assetid: assetId,
            assetname: assetname.trim(),
            assetcode: finalCode,
            serialnumber: serialnumber ? serialnumber.trim() : "",
            categoryid: categoryid ? Number(categoryid) : undefined,
            category: categoryName,
            branchid: Number(branchid),
            branchname,
            originalbranchid: Number(branchid),
            originalbranchname: branchname,
            originalcurrency: currency,
            originalcurrencysymbol: currencysymbol,
            originalcurrencyposition: currencyposition,
            originaldecimal: decimal,
            originalthousandseparator: thousandseparator,
            originaldecimalseparator: decimalseparator,
            location: location ? location.trim() : "",
            purchasecost: Number(purchasecost) || 0,
            purchasedate: purchasedate || "",
            currency,
            currencysymbol,
            currencyposition,
            decimal,
            thousandseparator,
            decimalseparator,
            warrantyexpiry: warrantyexpiry || "",
            status: status || "in_use",
            notes: notes ? notes.trim() : "",
            createdAt: now,
            updatedAt: now
        });

        await newAsset.save();
        return res.status(201).json({ message: "Asset added successfully", asset: newAsset });
    } catch (error) {
        console.error("Error adding asset:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_asset = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
        const CategoryModel = ownerDbConnection.models.AssetCategory || ownerDbConnection.model("AssetCategory", AssetCategory, "asset_categories");

        const asset = await AssetModel.findOne({ _id: req.params.assetId });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        const {
            assetname,
            assetcode,
            serialnumber,
            categoryid,
            category,
            branchid,
            branchname,
            location,
            purchasecost,
            purchasedate,
            warrantyexpiry,
            status,
            notes
        } = req.body;

        if (assetname) asset.assetname = assetname.trim();
        if (assetcode) asset.assetcode = assetcode.trim();
        if (serialnumber !== undefined) asset.serialnumber = serialnumber.trim();
        if (location !== undefined) asset.location = location.trim();
        if (purchasecost !== undefined) asset.purchasecost = Number(purchasecost) || 0;
        if (purchasedate !== undefined) asset.purchasedate = purchasedate;
        if (warrantyexpiry !== undefined) asset.warrantyexpiry = warrantyexpiry;
        if (status) asset.status = status;
        if (notes !== undefined) asset.notes = notes.trim();

        if (branchid && Number(branchid) !== asset.branchid) {
            const branch = await BranchModel.findOne({ branchid: Number(branchid) });
            if (!branch) return res.status(400).json({ message: "Branch not found" });
            if (!asset.originalbranchid) {
                asset.originalbranchid = asset.branchid;
                asset.originalbranchname = asset.branchname;
                asset.originalcurrency = asset.currency;
                asset.originalcurrencysymbol = asset.currencysymbol;
                asset.originalcurrencyposition = asset.currencyposition;
                asset.originaldecimal = asset.decimal;
                asset.originalthousandseparator = asset.thousandseparator;
                asset.originaldecimalseparator = asset.decimalseparator;
            }
            asset.branchid = Number(branchid);
            asset.branchname = branchname || branch.branchname || "";
            if (!asset.originalcurrency) {
                asset.currency = branch.currency || "";
                asset.currencysymbol = branch.currencysymbol || "";
                asset.currencyposition = branch.currencyposition || "before";
                asset.decimal = branch.decimal !== undefined ? Number(branch.decimal) : 2;
                asset.thousandseparator = branch.thousandseparator || ",";
                asset.decimalseparator = branch.decimalseparator || ".";
            }
        } else {
            if (branchname !== undefined) asset.branchname = branchname;
            if (req.body.currency !== undefined) asset.currency = req.body.currency;
            if (req.body.currencysymbol !== undefined) asset.currencysymbol = req.body.currencysymbol;
            if (req.body.currencyposition !== undefined) asset.currencyposition = req.body.currencyposition;
            if (req.body.decimal !== undefined) asset.decimal = Number(req.body.decimal);
            if (req.body.thousandseparator !== undefined) asset.thousandseparator = req.body.thousandseparator;
            if (req.body.decimalseparator !== undefined) asset.decimalseparator = req.body.decimalseparator;
        }

        if (categoryid !== undefined) {
            asset.categoryid = categoryid ? Number(categoryid) : undefined;
            if (categoryid) {
                const cat = await CategoryModel.findOne({ categoryid: Number(categoryid) });
                asset.category = cat ? cat.categoryname : (category || "");
            } else {
                asset.category = "";
            }
        } else if (category !== undefined) {
            asset.category = category;
        }

        asset.updatedAt = new Date().toISOString();
        await asset.save();

        return res.status(200).json({ message: "Asset updated successfully", asset });
    } catch (error) {
        console.error("Error updating asset:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_asset = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");

        const asset = await AssetModel.findOne({ _id: req.params.assetId });
        if (!asset) return res.status(404).json({ message: "Asset not found" });

        await AssetModel.deleteOne({ _id: req.params.assetId });
        return res.status(200).json({ message: "Asset deleted successfully" });
    } catch (error) {
        console.error("Error deleting asset:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_assets,
    add_asset,
    edit_asset,
    update_asset,
    delete_asset
};