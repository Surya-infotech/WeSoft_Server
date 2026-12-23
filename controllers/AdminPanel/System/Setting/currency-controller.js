const Currency = require("../../../../models/AdminPanel/System/Setting/currency-model");
const { paginateQuery } = require("../../../../utils/paginationHelper");

const get_currency_with_statustrue = async (req, res) => {
    try {
        const currency = await Currency(req.db).find({ status: true }).sort({ countryname: 1 });
        return res.status(200).json(currency);
    } catch (error) {
        console.log("Error fetching currency:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const get_currency = async (req, res) => {
    try {
        const CurrencyModel = Currency(req.db);
        const result = await paginateQuery(CurrencyModel, req.query, {
            searchFields: ['countryname', 'currency', 'currencysymbol'],
            defaultSort: { countryname: 1 },
        });

        if (result.isPaginated) {
            return res.status(200).json(result);
        }
        return res.status(200).json(result.data);
    } catch (error) {
        console.error("Error fetching currency:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const addCurrency = async (req, res) => {
    const { countryname, currencyName, currencySymbol, currencyPosition, decimalValue, thousandSeparator, decimalSeparator } = req.body;

    try {
        if (!countryname || !currencyName || !currencySymbol || !currencyPosition || !decimalValue || !thousandSeparator || !decimalSeparator) return res.status(400).json({ message: "All fields are required" });

        const existingCurrency = await Currency(req.db).findOne({ countryname });
        if (existingCurrency) return res.status(409).json({ message: "Country Name Already Exists" });

        const maxCurrencyId = await Currency(req.db).findOne().sort({ currencyid: -1 });
        const nextCurrencyId = maxCurrencyId ? parseInt(maxCurrencyId.currencyid) + 1 : 1;

        const CurrencyModel = Currency(req.db);
        const newCurrency = new CurrencyModel({
            currencyid: nextCurrencyId,
            countryname,
            currency: currencyName,
            currencysymbol: currencySymbol,
            currencyposition: currencyPosition,
            decimal: decimalValue,
            thousandseparator: thousandSeparator,
            decimalseparator: decimalSeparator,
            status: true,
        });

        await newCurrency.save();
        return res.status(201).json(newCurrency);
    } catch (error) {
        console.log("Error adding Currency:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_currency = async (req, res) => {
    const { currencyid } = req.params;
    try {
        const currency = await Currency(req.db).findOne({ _id: currencyid });
        if (!currency) return res.status(404).json({ message: "Currency not found" });
        return res.status(200).json(currency);
    } catch (error) {
        console.log("Error fetching Currency by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateCurrency_status = async (req, res) => {
    try {
        const { currencyid } = req.params;
        const { status } = req.body;

        const currency = await Currency(req.db).findByIdAndUpdate(
            { _id: currencyid },
            { status },
            { new: true }
        );

        if (!currency) return res.status(404).json({ message: "Currency not found" });

        return res.status(200).json(currency);
    } catch (error) {
        console.log("Error updating Currency status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateCurrency = async (req, res) => {
    try {
        const { currencyid } = req.params;
        const { countryname, currencyName, currencySymbol, status, currencyPosition, decimalValue, thousandSeparator, decimalSeparator } = req.body;
        
        if (!countryname || !currencyName || !currencySymbol || !currencyPosition || !decimalValue || !thousandSeparator || !decimalSeparator) return res.status(400).json({ message: "All fields are required" });

        const existingCurrency = await Currency(req.db).findOne({ countryname, _id: { $ne: currencyid } });
        if (existingCurrency) return res.status(409).json({ message: "Country Name Already Exists" });

        const currency = await Currency(req.db).findByIdAndUpdate(
            { _id: currencyid },
            {
                currency: currencyName,
                currencysymbol: currencySymbol,
                countryname,
                currencyposition: currencyPosition,
                thousandseparator: thousandSeparator,
                decimalseparator: decimalSeparator,
                decimal: decimalValue,
                status
            },
            { new: true }
        );

        if (!currency) return res.status(404).json({ message: "Currency not found" });

        return res.status(200).json(currency);
    } catch (error) {
        console.log("Error updating Currency status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deletecurrency = async (req, res) => {

    const { currencyid } = req.params;
    try {
        const currency = await Currency(req.db).findOne({ currencyid });
        if (!currency) return res.status(404).json({ message: "Currency not found." });

        await Currency(req.db).deleteOne({ currencyid });
        return res.status(200).json({ message: "Currency deleted successfully" });
    } catch (error) {
        console.log("Error deleting Currency:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_currency_with_statustrue, get_currency, addCurrency, edit_currency, updateCurrency_status, updateCurrency, deletecurrency };