const Addon = require("../../../models/AdminPanel/Subscription/addon-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_addons = async (req, res) => {
    try {
        const AddonModel = Addon(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);

        const result = await paginateQuery(AddonModel, req.query, {
            searchFields: ['addonname', 'addontype', 'pagename'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const response = {
            addons: result.data || [],
            totalRecords: result.isPaginated ? result.totalRecords : undefined,
            totalPages: result.isPaginated ? result.totalPages : undefined,
            currentPage: result.isPaginated ? result.currentPage : undefined,
            pageSize: result.isPaginated ? result.pageSize : undefined,
            currency: currencyDetails ? {
                currencyid: currencyDetails.currencyid,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                decimal: currencyDetails.decimal
            } : null
        };

        return res.status(200).json(response);
    } catch (error) {
        console.log("Error fetching addons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_addon = async (req, res) => {
    try {
        const { addonname, addontype, pagename, pagelimit, modules, duration, durationvalue, price } = req.body;

        if (!addonname) return res.status(400).json({ message: "Addon name is required" });
        if (!addontype) return res.status(400).json({ message: "Addon type is required" });
        if (!duration) return res.status(400).json({ message: "Duration Type is required" });
        if (durationvalue == null) return res.status(400).json({ message: "Duration value is required" });
        if (price == null) return res.status(400).json({ message: "Price is required" });

        if (addontype === "limit") {
            if (!pagename) return res.status(400).json({ message: "Page name is required for limit addon" });
            if (pagelimit == null) return res.status(400).json({ message: "Page limit is required for limit addon" });
        }

        const AddonModel = Addon(req.db);

        const existingAddon = await AddonModel.findOne({ addonname, duration });
        if (existingAddon) return res.status(400).json({ message: "Addon name with same duration already exists" });

        const maxAddonId = await AddonModel.findOne().sort({ addonid: -1 });
        const nextAddonId = maxAddonId ? parseInt(maxAddonId.addonid) + 1 : 1;

        const newAddon = new AddonModel({
            addonid: nextAddonId,
            addonname,
            addontype,
            pagename: addontype === "limit" ? pagename : undefined,
            pagelimit: addontype === "limit" ? pagelimit : undefined,
            modules: addontype === "module" ? (modules || {}) : undefined,
            duration,
            durationvalue,
            price,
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
    const { addonId } = req.params;
    try {
        const AddonModel = Addon(req.db);

        let addon = await AddonModel.findOne({ _id: addonId });
        if (!addon) addon = await AddonModel.findOne({ addonid: addonId });
        if (!addon) return res.status(404).json({ message: "Addon not found" });

        return res.status(200).json(addon);
    } catch (error) {
        console.log("Error fetching Addon by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_addon_status = async (req, res) => {
    try {
        const { addonId } = req.params;
        const { status } = req.body;

        const AddonModel = Addon(req.db);

        let addon = await AddonModel.findOne({ _id: addonId });
        if (!addon) addon = await AddonModel.findOne({ addonid: addonId });
        if (!addon) return res.status(404).json({ message: "Addon not found" });

        addon.status = status;
        addon.updatedAt = new Date().toISOString();
        await addon.save();

        return res.status(200).json(addon);
    } catch (error) {
        console.log("Error updating Addon status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_addon = async (req, res) => {
    try {
        const { addonId } = req.params;
        const { addonname, addontype, pagename, pagelimit, modules, duration, durationvalue, price, status } = req.body;

        if (!addonname) return res.status(400).json({ message: "Addon name is required" });
        if (!addontype) return res.status(400).json({ message: "Addon type is required" });
        if (!duration) return res.status(400).json({ message: "Duration Type is required" });
        if (durationvalue == null) return res.status(400).json({ message: "Duration value is required" });
        if (price == null) return res.status(400).json({ message: "Price is required" });

        if (addontype === "limit") {
            if (!pagename) return res.status(400).json({ message: "Page name is required for limit addon" });
            if (pagelimit == null) return res.status(400).json({ message: "Page limit is required for limit addon" });
        }

        const AddonModel = Addon(req.db);

        let addon = await AddonModel.findOne({ _id: addonId });
        if (!addon) addon = await AddonModel.findOne({ addonid: addonId });
        if (!addon) return res.status(404).json({ message: "Addon not found" });

        if (addonname) {
            const existingAddon = await AddonModel.findOne({ addonname, duration, _id: { $ne: addon._id } });
            if (existingAddon) return res.status(400).json({ message: "Addon name with same duration already exists" });
        }

        addon.addonname = addonname;
        addon.addontype = addontype;
        addon.pagename = addontype === "limit" ? pagename : undefined;
        addon.pagelimit = addontype === "limit" ? pagelimit : undefined;
        addon.modules = addontype === "module" ? (modules !== undefined ? modules : addon.modules) : undefined;
        addon.duration = duration;
        addon.durationvalue = durationvalue;
        addon.price = price;
        addon.status = status !== undefined ? status : addon.status;
        addon.updatedAt = new Date().toISOString();

        await addon.save();

        return res.status(200).json(addon);
    } catch (error) {
        console.log("Error updating Addon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_addon = async (req, res) => {
    const { addonId } = req.params;
    try {
        const AddonModel = Addon(req.db);

        let addon = await AddonModel.findOne({ _id: addonId });
        if (!addon) addon = await AddonModel.findOne({ addonid: addonId });
        if (!addon) return res.status(404).json({ message: "Addon not found" });

        await AddonModel.deleteOne({ _id: addon._id });
        return res.status(200).json({ message: "Addon deleted successfully" });
    } catch (error) {
        console.log("Error deleting Addon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_addons, add_addon, edit_addon, update_addon_status, update_addon, delete_addon };