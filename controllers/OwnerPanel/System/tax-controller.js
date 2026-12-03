const Owner = require("../../../models/UserType/owner-model");
const Tax = require("../../../models/Owner/System/tax-model");
const Item = require("../../../models/Owner/Menu/item-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_taxes = async (req, res) => {
    const { ownerId } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);
        const taxes = await TaxModel.find().sort({ updatedAt: -1 });

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedTaxes = [...taxes];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedTaxes = pagedTaxes.filter(t =>
                (t.taxname && t.taxname.toLowerCase().includes(q)) ||
                (t.taxtype && t.taxtype.toLowerCase().includes(q)) ||
                (t.taxcomputation && t.taxcomputation.toLowerCase().includes(q)) ||
                (t.country && t.country.toLowerCase().includes(q)) ||
                String(t.price ?? '').toLowerCase().includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedTaxes.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedTaxes.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedTaxes.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                taxes: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json(taxes);
    } catch (error) {
        console.log("Error fetching taxes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_active_taxes = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const taxes = await TaxModel.find({ status: true });
        return res.status(200).json(taxes);
    } catch (error) {
        console.log("Error fetching active taxes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_tax = async (req, res) => {
    try {
        const { taxname, taxtype, price, taxcomputation, country } = req.body;
        if (!taxname || !taxtype || price == null || !country) return res.status(400).json({ message: "All fields are required" });

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const existingTax = await TaxModel.findOne({ taxname });
        if (existingTax) return res.status(400).json({ message: "Tax Name Already Exists" });

        const maxTaxId = await TaxModel.findOne().sort({ taxid: -1 });
        const nextTaxId = maxTaxId ? parseInt(maxTaxId.taxid) + 1 : 1;

        let currencyDetails = null;
        if (country && country.toLowerCase() !== "all") {
            const currencyObj = await Currency(req.db).findOne({
                countryname: { $regex: new RegExp(`^${country.trim()}$`, "i") }
            });
            if (currencyObj) {
                currencyDetails = {
                    currencyid: currencyObj.currencyid,
                    currency: currencyObj.currency,
                    currencysymbol: currencyObj.currencysymbol,
                    currencyposition: currencyObj.currencyposition,
                    thousandseparator: currencyObj.thousandseparator,
                    decimalseparator: currencyObj.decimalseparator,
                    decimal: currencyObj.decimal
                };
            }
        }

        const newTax = new TaxModel({
            ownerid: owner.ownerid,
            taxid: nextTaxId,
            taxname,
            taxtype,
            price,
            taxcomputation: taxcomputation || "exclusive",
            country: country || "",
            currencyid: currencyDetails ? currencyDetails.currencyid : null,
            currency: currencyDetails ? currencyDetails.currency : "",
            currencysymbol: currencyDetails ? currencyDetails.currencysymbol : "",
            currencyposition: currencyDetails ? currencyDetails.currencyposition : "",
            thousandseparator: currencyDetails ? currencyDetails.thousandseparator : "",
            decimalseparator: currencyDetails ? currencyDetails.decimalseparator : "",
            decimal: currencyDetails ? currencyDetails.decimal : null,
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newTax.save();
        return res.status(201).json({ message: "Tax added successfully" });

    } catch (error) {
        console.log("Error adding tax:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_tax = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const tax = await TaxModel.findOne({ _id: req.params.taxid });
        if (!tax) return res.status(404).json({ message: "Tax not found" });
        return res.status(200).json(tax);
    } catch (error) {
        console.log("Error fetching Tax by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tax_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const status = req.body.status;
        const tax = await TaxModel.findByIdAndUpdate(
            req.params.taxid,
            { status },
            { new: true }
        );
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        if (status === false || status === "false") {
            const ItemModel = ownerDbConnection.model("Item", Item);
            const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

            // Pull tax from items taxes array
            await ItemModel.updateMany(
                { "branches.taxes.taxid": tax.taxid },
                { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
            );

            // Pull tax from BranchSetting taxes array
            await BranchSettingModel.updateMany(
                { "taxes.taxid": tax.taxid },
                { $pull: { taxes: { taxid: tax.taxid } } }
            );

            // Pull tax from BranchSetting ordertypes.taxes array
            await BranchSettingModel.updateMany(
                { "ordertypes.taxes.taxid": tax.taxid },
                { $pull: { "ordertypes.$[].taxes": { taxid: tax.taxid } } }
            );

            // Pull tax from DealsBundles branches taxes array
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            await DealsBundlesModel.updateMany(
                { "branches.taxes.taxid": tax.taxid },
                { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
            );
        }

        return res.status(200).json(tax);
    } catch (error) {
        console.log("Error updating Tax status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tax = async (req, res) => {
    try {
        const { taxname, taxtype, price, taxcomputation, country, status } = req.body;
        if (!taxname || price == null || !country) return res.status(400).json({ message: "All fields are required" });

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const existingTax = await TaxModel.findOne({ taxname, _id: { $ne: req.params.taxid } });
        if (existingTax) return res.status(400).json({ message: "Tax Name Already Exists" });

        let currencyDetails = null;
        if (country && country.toLowerCase() !== "all") {
            const currencyObj = await Currency(req.db).findOne({
                countryname: { $regex: new RegExp(`^${country.trim()}$`, "i") }
            });
            if (currencyObj) {
                currencyDetails = {
                    currencyid: currencyObj.currencyid,
                    currency: currencyObj.currency,
                    currencysymbol: currencyObj.currencysymbol,
                    currencyposition: currencyObj.currencyposition,
                    thousandseparator: currencyObj.thousandseparator,
                    decimalseparator: currencyObj.decimalseparator,
                    decimal: currencyObj.decimal
                };
            }
        }

        const tax = await TaxModel.findByIdAndUpdate(
            req.params.taxid,
            {
                taxname,
                price,
                taxtype,
                taxcomputation: taxcomputation || "exclusive",
                country: country || "",
                currencyid: currencyDetails ? currencyDetails.currencyid : null,
                currency: currencyDetails ? currencyDetails.currency : "",
                currencysymbol: currencyDetails ? currencyDetails.currencysymbol : "",
                currencyposition: currencyDetails ? currencyDetails.currencyposition : "",
                thousandseparator: currencyDetails ? currencyDetails.thousandseparator : "",
                decimalseparator: currencyDetails ? currencyDetails.decimalseparator : "",
                decimal: currencyDetails ? currencyDetails.decimal : null,
                status,
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        if (status === false || status === "false") {
            // Remove tax from all items
            await ItemModel.updateMany(
                { "branches.taxes.taxid": tax.taxid },
                { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
            );

            // Remove tax from branch setting general list
            await BranchSettingModel.updateMany(
                { "taxes.taxid": tax.taxid },
                { $pull: { taxes: { taxid: tax.taxid } } }
            );

            // Remove tax from branch setting order types
            await BranchSettingModel.updateMany(
                { "ordertypes.taxes.taxid": tax.taxid },
                { $pull: { "ordertypes.$[].taxes": { taxid: tax.taxid } } }
            );

            // Remove tax from DealsBundles branches taxes array
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            await DealsBundlesModel.updateMany(
                { "branches.taxes.taxid": tax.taxid },
                { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
            );
        } else {
            // Update tax details in all items
            await ItemModel.updateMany(
                { "branches.taxes.taxid": tax.taxid },
                {
                    $set: {
                        "branches.$[].taxes.$[elem].taxname": taxname,
                        "branches.$[].taxes.$[elem].taxtype": taxtype,
                        "branches.$[].taxes.$[elem].price": price,
                        "branches.$[].taxes.$[elem].taxcomputation": taxcomputation || "exclusive",
                        "branches.$[].taxes.$[elem].country": country || ""
                    }
                },
                { arrayFilters: [{ "elem.taxid": tax.taxid }] }
            );

            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const branchSettings = await BranchSettingModel.find({
                $or: [
                    { "taxes.taxid": tax.taxid },
                    { "ordertypes.taxes.taxid": tax.taxid }
                ]
            });

            for (const setting of branchSettings) {
                const branch = await BranchModel.findOne({ branchid: setting.branchid, businessid: setting.businessid });
                const isCountryMatch = !country ||
                    country.toLowerCase() === "all" ||
                    (branch && branch.countryname && branch.countryname.toLowerCase() === country.toLowerCase());

                if (!isCountryMatch) {
                    // Pull tax from general list
                    setting.taxes = (setting.taxes || []).filter(t => t.taxid !== tax.taxid);

                    // Pull tax from order types
                    if (setting.ordertypes && Array.isArray(setting.ordertypes)) {
                        setting.ordertypes = setting.ordertypes.map(ot => {
                            if (ot.taxes && Array.isArray(ot.taxes)) {
                                ot.taxes = ot.taxes.filter(t => t.taxid !== tax.taxid);
                            }
                            return ot;
                        });
                    }

                    await setting.save();
                } else {
                    // Update tax details in general list
                    if (setting.taxes && Array.isArray(setting.taxes)) {
                        setting.taxes = setting.taxes.map(t => {
                            if (t.taxid === tax.taxid) {
                                return {
                                    taxid: tax.taxid,
                                    taxname,
                                    taxtype,
                                    price,
                                    taxcomputation: taxcomputation || "exclusive",
                                    country: country || ""
                                };
                            }
                            return t;
                        });
                    }

                    // Update tax details in order types
                    if (setting.ordertypes && Array.isArray(setting.ordertypes)) {
                        setting.ordertypes = setting.ordertypes.map(ot => {
                            if (ot.taxes && Array.isArray(ot.taxes)) {
                                ot.taxes = ot.taxes.map(t => {
                                    if (t.taxid === tax.taxid) {
                                        return {
                                            taxid: tax.taxid,
                                            taxname,
                                            taxtype,
                                            price,
                                            taxcomputation: taxcomputation || "exclusive",
                                            country: country || ""
                                        };
                                    }
                                    return t;
                                });
                            }
                            return ot;
                        });
                    }

                    await setting.save();
                }
            }

            // Update tax details in DealsBundles
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            const deals = await DealsBundlesModel.find({ "branches.taxes.taxid": tax.taxid });

            for (const deal of deals) {
                let dealModified = false;
                for (const branchRef of (deal.branches || [])) {
                    if (branchRef.taxes && Array.isArray(branchRef.taxes)) {
                        const branch = await BranchModel.findOne({ branchid: branchRef.branchid, businessid: branchRef.businessid });
                        const isCountryMatch = !country ||
                            country.toLowerCase() === "all" ||
                            (branch && branch.countryname && branch.countryname.toLowerCase() === country.toLowerCase());
                        if (!isCountryMatch) {
                            branchRef.taxes = branchRef.taxes.filter(t => t.taxid !== tax.taxid);
                            dealModified = true;
                        } else {
                            branchRef.taxes = branchRef.taxes.map(t => {
                                if (t.taxid === tax.taxid) {
                                    dealModified = true;
                                    return {
                                        taxid: tax.taxid,
                                        taxname,
                                        taxtype,
                                        price,
                                        taxcomputation: taxcomputation || "exclusive",
                                        country: country || ""
                                    };
                                }
                                return t;
                            });
                        }
                    }
                }
                if (dealModified) {
                    await deal.save();
                }
            }
        }

        return res.status(200).json(tax);
    } catch (error) {
        console.log("Error updating Tax:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_tax = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TaxModel = ownerDbConnection.model("Tax", Tax);

        const tax = await TaxModel.findOne({ _id: req.params.taxId });
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        await TaxModel.deleteOne({ _id: req.params.taxId });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        // Remove from Items
        await ItemModel.updateMany(
            { "branches.taxes.taxid": tax.taxid },
            { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
        );

        // Remove from branch setting general list
        await BranchSettingModel.updateMany(
            { "taxes.taxid": tax.taxid },
            { $pull: { taxes: { taxid: tax.taxid } } }
        );

        // Remove from branch setting order types
        await BranchSettingModel.updateMany(
            { "ordertypes.taxes.taxid": tax.taxid },
            { $pull: { "ordertypes.$[].taxes": { taxid: tax.taxid } } }
        );

        // Remove from DealsBundles
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        await DealsBundlesModel.updateMany(
            { "branches.taxes.taxid": tax.taxid },
            { $pull: { "branches.$[].taxes": { taxid: tax.taxid } } }
        );

        return res.status(200).json({ message: "Tax deleted successfully" });
    } catch (error) {
        console.log("Error deleting Tax:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_taxes, get_active_taxes, add_tax, edit_tax, update_tax_status, update_tax, delete_tax };