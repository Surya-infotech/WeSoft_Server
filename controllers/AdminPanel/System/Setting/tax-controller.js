const Tax = require("../../../../models/AdminPanel/System/Setting/tax-model");
const Plan = require("../../../../models/AdminPanel/Subscription/plan-model");
const MiscSetting = require("../../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../../models/AdminPanel/System/Setting/currency-model");
const { paginateQuery } = require("../../../../utils/paginationHelper");

const get_taxes = async (req, res) => {
    try {
        const TaxModel = Tax(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);

        // Get taxes with pagination
        const result = await paginateQuery(TaxModel, req.query, {
            searchFields: ['taxname', 'taxtype'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        // Get misc setting for currencyid
        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            // Get currency details using currencyid
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        // Prepare response with currency details
        const response = {
            taxes: result.data || [],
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
        console.log("Error fetching taxes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_active_taxes = async (req, res) => {
    try {
        const TaxModel = Tax(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);

        // Get active taxes
        const taxes = await TaxModel.find({ status: true }).sort({ updatedAt: -1 });

        // Get misc setting for currencyid
        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            // Get currency details using currencyid
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        // Prepare response with currency details
        const response = {
            taxes: taxes,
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
        console.log("Error fetching active taxes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_tax = async (req, res) => {
    try {
        const { taxname, taxtype, price, taxcomputation } = req.body;

        if (!taxname || !taxtype || price == null) return res.status(400).json({ message: "All fields are required" });

        const TaxModel = Tax(req.db);

        const existingTax = await TaxModel.findOne({ taxname });
        if (existingTax) return res.status(400).json({ message: "Tax Name Already Exists" });

        const maxTaxId = await TaxModel.findOne().sort({ taxid: -1 });
        const nextTaxId = maxTaxId ? parseInt(maxTaxId.taxid) + 1 : 1;

        const newTax = new TaxModel({
            taxid: nextTaxId,
            taxname,
            taxtype,
            price,
            taxcomputation: taxcomputation || "exclusive",
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newTax.save();
        return res.status(201).json({ message: "Tax added successfully", tax: newTax });
    } catch (error) {
        console.log("Error adding tax:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_tax = async (req, res) => {
    try {
        const { taxId } = req.params;

        if (!taxId) return res.status(400).json({ message: "Tax ID is required" });

        const TaxModel = Tax(req.db);

        // Try to find tax by _id first, then by taxid
        let tax = await TaxModel.findOne({ _id: taxId });

        if (!tax) tax = await TaxModel.findOne({ taxid: taxId });
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        return res.status(200).json(tax);
    } catch (error) {
        console.log("Error fetching Tax by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tax_status = async (req, res) => {
    try {
        const { taxId } = req.params;
        const { status } = req.body;

        if (!taxId) return res.status(400).json({ message: "Tax ID is required" });

        const TaxModel = Tax(req.db);

        // Try to find tax by _id first, then by taxid
        let tax = await TaxModel.findOne({ _id: taxId });

        if (!tax) tax = await TaxModel.findOne({ taxid: taxId });
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        tax.status = status;
        tax.updatedAt = new Date().toISOString();
        await tax.save();

        return res.status(200).json(tax);
    } catch (error) {
        console.log("Error updating Tax status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tax = async (req, res) => {
    try {
        const { taxId } = req.params;
        const { taxname, taxtype, price, taxcomputation, status } = req.body;

        if (!taxId) return res.status(400).json({ message: "Tax ID is required" });
        if (!taxname || !taxtype || price == null) return res.status(400).json({ message: "All fields are required" });

        const TaxModel = Tax(req.db);
        const PlanModel = Plan(req.db);

        // Check if tax exists
        let tax = await TaxModel.findOne({ _id: taxId });

        if (!tax) tax = await TaxModel.findOne({ taxid: taxId });
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        // Check if taxname already exists for another tax
        const existingTax = await TaxModel.findOne({
            taxname,
            _id: { $ne: tax._id },
            taxid: { $ne: tax.taxid }
        });

        if (existingTax) return res.status(400).json({ message: "Tax Name Already Exists" });

        // Update tax
        tax.taxname = taxname;
        tax.taxtype = taxtype;
        tax.price = price;
        tax.taxcomputation = taxcomputation || "exclusive";
        tax.status = status !== undefined ? status : tax.status;
        tax.updatedAt = new Date().toISOString();

        await tax.save();

        // Update tax details in all plans that reference this tax
        const plans = await PlanModel.find({ "taxes.taxid": tax.taxid });

        for (const plan of plans) {
            const taxIndex = plan.taxes.findIndex(t => t.taxid === tax.taxid);
            if (taxIndex !== -1) {
                plan.taxes[taxIndex].taxname = taxname;
                plan.taxes[taxIndex].taxtype = taxtype;
                plan.taxes[taxIndex].price = price;
                plan.taxes[taxIndex].taxcomputation = taxcomputation || "exclusive";
                plan.updatedAt = new Date().toISOString();
                await plan.save();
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
        const { taxId } = req.params;

        if (!taxId) return res.status(400).json({ message: "Tax ID is required" });

        const TaxModel = Tax(req.db);

        // Try to find tax by _id first, then by taxid
        let tax = await TaxModel.findOne({ _id: taxId });
        if (!tax) return res.status(404).json({ message: "Tax not found" });

        await TaxModel.deleteOne({ _id: tax._id });
        return res.status(200).json({ message: "Tax deleted successfully" });
    } catch (error) {
        console.log("Error deleting Tax:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_taxes, get_active_taxes, add_tax, edit_tax, update_tax_status, update_tax, delete_tax };