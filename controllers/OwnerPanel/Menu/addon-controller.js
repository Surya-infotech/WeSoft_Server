const Addon = require("../../../models/Owner/Menu/addon-model");
const Owner = require("../../../models/UserType/owner-model");
const Item = require("../../../models/Owner/Menu/item-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const { getManagerActiveBranchIds } = require("../Main/branch-controller");

const get_addons = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        let query = {};
        if (managerBranchIds !== null) {
            query = { "branches.branchid": { $in: managerBranchIds } };
        }

        const transformFn = managerBranchIds !== null ? (addon) => {
            const addonObj = typeof addon.toObject === "function" ? addon.toObject() : { ...addon };
            addonObj.branches = (addonObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            addonObj.branchcount = addonObj.branches.length;
            return addonObj;
        } : null;

        return await paginateQuery(AddonModel, query, req.query, {
            searchFields: ["addonname", "description"],
            defaultSort: { updatedAt: -1 },
            res,
            transform: transformFn
        });
    } catch (error) {
        console.log("Error fetching Addons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_addon_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        let query = { status: true };
        if (managerBranchIds !== null) {
            query["branches.branchid"] = { $in: managerBranchIds };
        }

        const addons = await AddonModel.find(query);

        if (managerBranchIds !== null) {
            const filteredAddons = addons.map(addon => {
                const addonObj = addon.toObject();
                addonObj.branches = (addonObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
                addonObj.branchcount = addonObj.branches.length;
                return addonObj;
            });
            return res.status(200).json(filteredAddons);
        }

        return res.status(200).json(addons);
    } catch (error) {
        console.log("Error fetching Menu:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const addAddon = async (req, res) => {
    try {
        const { addonname } = req.body;
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        const existingAddon = await AddonModel.findOne({ addonname });
        if (existingAddon) return res.status(400).json({ message: "Add-Ons name Already Exists" });

        const maxAddonId = await AddonModel.findOne().sort({ addonid: -1 });
        const nextAddonId = maxAddonId ? parseInt(maxAddonId.addonid) + 1 : 1;

        const newAddon = new AddonModel({
            ownerid: owner.ownerid,
            addonid: nextAddonId,
            addonname,
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });
        await newAddon.save();

        return res.status(201).json({ message: "Addon added successfully", addon: newAddon });
    } catch (error) {
        console.log("Error adding addon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_addon = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        const addon = await AddonModel.findOne({ _id: req.params.addonid });
        if (!addon) return res.status(404).json({ message: "Add-Ons not found" });

        if (managerBranchIds !== null) {
            const managerBranchIdsStr = managerBranchIds.map(id => String(id));
            const addonObj = addon.toObject();
            addonObj.branches = (addonObj.branches || []).filter(b => managerBranchIdsStr.includes(String(b.branchid)));
            addonObj.branchcount = addonObj.branches.length;
            return res.status(200).json(addonObj);
        }

        return res.status(200).json(addon);
    } catch (error) {
        console.log("Error fetching Addon by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_addon_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const addon = await AddonModel.findOne({ _id: req.params.addonid });
        if (!addon) return res.status(404).json({ message: "Add-Ons not found" });

        const addonstatus = await AddonModel.findByIdAndUpdate(req.params.addonid, { status: req.body.status }, { new: true });

        if (addonstatus.status === false || addonstatus.status === "false") {
            await ItemModel.updateMany(
                { "addons.addonid": addon.addonid },
                { $pull: { addons: { addonid: addon.addonid } } }
            );
            await DealsBundlesModel.updateMany(
                { "addons.addonid": addon.addonid },
                { $pull: { addons: { addonid: addon.addonid } } }
            );
        }

        return res.status(200).json(addonstatus);
    } catch (error) {
        console.log("Error updating Addon status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_addon = async (req, res) => {
    try {
        const { addonname, status } = req.body;
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const existingAddon = await AddonModel.findOne({ addonname, _id: { $ne: req.params.addonid } });
        if (existingAddon) return res.status(400).json({ message: "Add-Ons name Already Exists" });

        const addon = await AddonModel.findOne({ _id: req.params.addonid });
        if (!addon) return res.status(404).json({ message: "Add-Ons not found" })

        const addonupdate = await AddonModel.findByIdAndUpdate(
            req.params.addonid,
            { addonname, status, updatedAt: new Date().toISOString() },
            { new: true }
        );

        if (addonupdate.status === false || addonupdate.status === "false") {
            await ItemModel.updateMany(
                { "addons.addonid": addon.addonid },
                { $pull: { addons: { addonid: addon.addonid } } }
            );
            await DealsBundlesModel.updateMany(
                { "addons.addonid": addon.addonid },
                { $pull: { addons: { addonid: addon.addonid } } }
            );
        } else if (addonupdate.addonname != addon.addonname) {
            await ItemModel.updateMany(
                { "addons.addonid": addon.addonid },
                {
                    $set: {
                        "addons.$[elem].addonname": addonupdate.addonname
                    }
                },
                {
                    arrayFilters: [{ "elem.addonid": addon.addonid }]
                }
            );
            await DealsBundlesModel.updateMany(
                { "addons.addonid": addon.addonid },
                {
                    $set: {
                        "addons.$[elem].addonname": addonupdate.addonname
                    }
                },
                {
                    arrayFilters: [{ "elem.addonid": addon.addonid }]
                }
            );
        }

        return res.status(200).json(addonupdate);
    } catch (error) {
        console.log("Error updating Addon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_addon = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const addon = await AddonModel.findOne({ _id: req.params.addonId });
        if (!addon) return res.status(404).json({ message: "Add-Ons not found" });

        await AddonModel.deleteOne({ _id: req.params.addonId });

        await ItemModel.updateMany(
            { "addons.addonid": addon.addonid },
            { $pull: { addons: { addonid: addon.addonid } } }
        );
        await DealsBundlesModel.updateMany(
            { "addons.addonid": addon.addonid },
            { $pull: { addons: { addonid: addon.addonid } } }
        );

        return res.status(200).json({ message: "Addon deleted successfully" });
    } catch (error) {
        console.log("Error deleting Addon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateaddon_branches = async (req, res) => {
    const { addonId } = req.params;
    const { branches } = req.body;

    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        let finalBranches = branches;

        if (managerBranchIds !== null) {
            const existingAddon = await AddonModel.findOne({ _id: addonId });
            if (!existingAddon) return res.status(404).json({ message: "Add-Ons not found" });

            const managerBranchIdsStr = managerBranchIds.map(id => String(id));
            const otherBranches = (existingAddon.branches || []).filter(
                b => !managerBranchIdsStr.includes(String(b.branchid))
            );
            finalBranches = [...otherBranches, ...(branches || [])];
        }

        const updatedAddon = await AddonModel.findOneAndUpdate(
            { _id: addonId },
            { $set: { branches: finalBranches, branchcount: finalBranches.length } },
            { new: true }
        );

        if (!updatedAddon) return res.status(404).json({ message: "Addon not found" });

        if (managerBranchIds !== null) {
            const managerBranchIdsStr = managerBranchIds.map(id => String(id));
            const addonObj = updatedAddon.toObject();
            addonObj.branches = (addonObj.branches || []).filter(b => managerBranchIdsStr.includes(String(b.branchid)));
            addonObj.branchcount = addonObj.branches.length;
            return res.status(200).json({ message: "Branches updated successfully", addon: addonObj });
        }

        return res.status(200).json({ message: "Branches updated successfully", addon: updatedAddon });
    } catch (error) {
        console.log("Error updating Addon branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_addons, get_addon_statustrue, addAddon, edit_addon, update_addon_status, update_addon, delete_addon, updateaddon_branches };