const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const moment = require("moment-timezone");

const toNumber = (value) => {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
};

const getDiscountedPrice = (subscription) => {
    const price = toNumber(subscription.price);
    const discountAmount = toNumber(subscription.discountamount);
    return price - discountAmount;
};

const calculateTaxLineAmount = (tax, discountedPrice) => {
    const rate = toNumber(tax.price);
    const taxType = (tax.taxtype || "").toLowerCase();
    if (taxType === "percentage") return (discountedPrice * rate) / 100;
    if (taxType === "fixed") return rate;
    return 0;
};

const getTaxKey = (tax) => `${tax.taxid}_${tax.taxname}`;

const ensureMonthlyEntry = (monthlyMap, month, monthName) => {
    if (!monthlyMap[month]) {
        monthlyMap[month] = {
            month,
            monthName,
            subscriptionCount: 0,
            totalTaxAmount: 0,
            taxesByKey: {},
        };
    }
    return monthlyMap[month];
};

const addMonthlyTaxAmount = (monthEntry, tax, taxAmount) => {
    const taxKey = getTaxKey(tax);
    if (!monthEntry.taxesByKey[taxKey]) {
        monthEntry.taxesByKey[taxKey] = {
            taxid: tax.taxid,
            taxname: tax.taxname,
            taxtype: tax.taxtype,
            taxrate: toNumber(tax.price),
            taxAmount: 0,
        };
    }
    monthEntry.taxesByKey[taxKey].taxAmount += taxAmount;
    monthEntry.totalTaxAmount += taxAmount;
};

const formatCurrencyResponse = (currencyDetails) => {
    if (!currencyDetails) return null;

    return {
        currencyid: currencyDetails.currencyid,
        currency: currencyDetails.currency,
        currencysymbol: currencyDetails.currencysymbol,
        currencyposition: currencyDetails.currencyposition,
        thousandseparator: currencyDetails.thousandseparator,
        decimalseparator: currencyDetails.decimalseparator,
        decimal: currencyDetails.decimal,
    };
};

const get_tax_report = async (req, res) => {
    try {
        const { fiscalYearId } = req.params;

        if (!fiscalYearId) {
            return res.status(400).json({ message: "fiscalyearid is required" });
        }

        const fiscalYearIdNum = parseInt(fiscalYearId, 10);
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);

        const subscriptions = await SubscriptionHistoryModel.find({
            fiscalyearid: fiscalYearIdNum,
            plantype: { $regex: /^paid$/i },
        }).sort({
            purchasedAt: -1,
        });

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting?.currencyid) {
            currencyDetails = await Currency(req.db).findOne({ currencyid: miscSetting.currencyid });
        }

        if (!subscriptions.length) {
            return res.status(200).json({
                taxWiseSummary: [],
                monthlyTaxSummary: [],
                currencyDetails: formatCurrencyResponse(currencyDetails),
            });
        }

        const taxMap = {};
        const monthlyMap = {};

        subscriptions.forEach((subscription) => {
            const discountedPrice = getDiscountedPrice(subscription);
            const subscriptionTaxTotal = toNumber(subscription.taxesamount);

            let monthEntry = null;
            if (subscription.purchasedAt) {
                const purchasedDate = moment(subscription.purchasedAt);
                const month = purchasedDate.month() + 1;
                monthEntry = ensureMonthlyEntry(monthlyMap, month, purchasedDate.format("MMM"));
            }

            if (subscription.taxes?.length) {
                subscription.taxes.forEach((tax) => {
                    const taxKey = getTaxKey(tax);
                    const lineTaxAmount = calculateTaxLineAmount(tax, discountedPrice);

                    if (!taxMap[taxKey]) {
                        taxMap[taxKey] = {
                            taxid: tax.taxid,
                            taxname: tax.taxname,
                            taxtype: tax.taxtype,
                            taxrate: toNumber(tax.price),
                            totalTaxAmount: 0,
                            subscriptionCount: 0,
                        };
                    }

                    taxMap[taxKey].totalTaxAmount += lineTaxAmount;
                    taxMap[taxKey].subscriptionCount += 1;

                    if (monthEntry) {
                        addMonthlyTaxAmount(monthEntry, tax, lineTaxAmount);
                    }
                });
            } else if (subscriptionTaxTotal > 0) {
                const totalTax = {
                    taxid: null,
                    taxname: "Total Tax",
                    taxtype: "fixed",
                    price: 0,
                };
                const taxKey = "total_tax";

                if (!taxMap[taxKey]) {
                    taxMap[taxKey] = {
                        taxid: null,
                        taxname: "Total Tax",
                        taxtype: "fixed",
                        taxrate: 0,
                        totalTaxAmount: 0,
                        subscriptionCount: 0,
                    };
                }
                taxMap[taxKey].totalTaxAmount += subscriptionTaxTotal;
                taxMap[taxKey].subscriptionCount += 1;

                if (monthEntry) {
                    addMonthlyTaxAmount(monthEntry, totalTax, subscriptionTaxTotal);
                }
            }

            if (monthEntry) {
                monthEntry.subscriptionCount += 1;
            }
        });

        const taxWiseSummary = Object.values(taxMap)
            .map((row) => ({
                ...row,
                totalTaxAmount: parseFloat(row.totalTaxAmount.toFixed(2)),
            }))
            .sort((a, b) => b.totalTaxAmount - a.totalTaxAmount);

        const monthlyTaxSummary = Object.values(monthlyMap)
            .map((row) => ({
                month: row.month,
                monthName: row.monthName,
                subscriptionCount: row.subscriptionCount,
                totalTaxAmount: parseFloat(row.totalTaxAmount.toFixed(2)),
                taxes: Object.values(row.taxesByKey)
                    .map((tax) => ({
                        taxid: tax.taxid,
                        taxname: tax.taxname,
                        taxtype: tax.taxtype,
                        taxrate: tax.taxrate,
                        taxAmount: parseFloat(tax.taxAmount.toFixed(2)),
                    }))
                    .sort((a, b) => b.taxAmount - a.taxAmount),
            }))
            .sort((a, b) => a.month - b.month);

        return res.status(200).json({
            taxWiseSummary,
            monthlyTaxSummary,
            currencyDetails: formatCurrencyResponse(currencyDetails),
        });
    } catch (error) {
        console.log("Error fetching tax report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_tax_report };