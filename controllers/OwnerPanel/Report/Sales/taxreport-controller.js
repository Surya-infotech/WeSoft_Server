const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const toNumber = (value) => {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
};

const getTaxKeyForOrder = (tax) => {
    if (tax.taxid != null && !isNaN(Number(tax.taxid))) {
        return `taxid_${Number(tax.taxid)}`;
    }
    return `taxname_${tax.taxname || "Unknown"}_${(tax.taxtype || "").toLowerCase()}_${toNumber(tax.price ?? tax.taxrate)}`;
};

const calculateTaxLineAmount = (tax, subtotal) => {
    if (tax.calculatedAmount != null && !isNaN(Number(tax.calculatedAmount))) {
        return toNumber(tax.calculatedAmount);
    }
    if (tax.amount != null && !isNaN(Number(tax.amount))) {
        return toNumber(tax.amount);
    }
    const rate = toNumber(tax.price ?? tax.taxrate ?? tax.rate);
    const taxType = (tax.taxtype || "").toLowerCase();
    if (taxType === "percentage") return (subtotal * rate) / 100;
    if (taxType === "fixed") return rate;
    return 0;
};

const extractOrderTaxes = (order) => {
    const branchTaxes = Array.isArray(order.branchTaxes) ? order.branchTaxes : [];
    const orderTypeTaxes = Array.isArray(order.orderTypeTaxes) ? order.orderTypeTaxes : [];
    const itemTaxes = Array.isArray(order.itemTaxes) ? order.itemTaxes : [];
    const combinedLevelTaxes = [...branchTaxes, ...orderTypeTaxes, ...itemTaxes];

    if (combinedLevelTaxes.length > 0) {
        return combinedLevelTaxes;
    }

    if (Array.isArray(order.taxes) && order.taxes.length > 0) {
        return order.taxes;
    }

    if (Array.isArray(order.kotDetails) && order.kotDetails.length > 0) {
        const itemTaxMap = new Map();
        for (const kot of order.kotDetails) {
            if (kot.kotStatus === "Cancelled") continue;
            for (const item of (kot.kotItems || [])) {
                if (item.itemStatus === "Cancelled") continue;
                const itemTaxesList = (item.appliedTaxes && item.appliedTaxes.length > 0)
                    ? item.appliedTaxes
                    : (item.taxes || []);
                for (const t of itemTaxesList) {
                    const taxObj = typeof t.toObject === "function" ? t.toObject() : t;
                    if (!taxObj || (!taxObj.taxname && taxObj.taxid == null)) continue;
                    const key = taxObj.taxid != null ? `id_${taxObj.taxid}` : `name_${taxObj.taxname}`;
                    const calcAmount = toNumber(taxObj.calculatedAmount ?? taxObj.amount ?? 0);
                    if (itemTaxMap.has(key)) {
                        const existing = itemTaxMap.get(key);
                        existing.calculatedAmount = (toNumber(existing.calculatedAmount) || 0) + calcAmount;
                    } else {
                        itemTaxMap.set(key, { ...taxObj, calculatedAmount: calcAmount });
                    }
                }
            }
        }
        if (itemTaxMap.size > 0) {
            return Array.from(itemTaxMap.values());
        }
    }

    return [];
};

const ensureMonthlyEntry = (monthlyMap, month, monthName) => {
    if (!monthlyMap[month]) {
        monthlyMap[month] = {
            month,
            monthName,
            orderCount: 0,
            totalTaxAmount: 0,
            taxesByKey: {},
        };
    }
    return monthlyMap[month];
};

/** Pass Mongoose subdocs as `tax` directly — `{ ...tax }` drops schema paths on monthly buckets. */
const addMonthlyTaxAmount = (monthEntry, tax, taxAmount, explicitTaxKey) => {
    const taxKey = explicitTaxKey ?? tax.taxKey ?? getTaxKeyForOrder(tax);
    if (!monthEntry.taxesByKey[taxKey]) {
        monthEntry.taxesByKey[taxKey] = {
            taxid: tax.taxid ?? null,
            taxname: tax.taxname ?? tax.taxName ?? "Unknown",
            taxtype: tax.taxtype ?? tax.taxType,
            taxrate: toNumber(tax.price ?? tax.taxrate ?? 0),
            taxAmount: 0,
        };
    }
    monthEntry.taxesByKey[taxKey].taxAmount += taxAmount;
    monthEntry.totalTaxAmount += taxAmount;
};

const formatCurrencyDetailsFromOrder = (order) => {
    if (!order) return null;
    return {
        currencyid: order.currencyid ?? null,
        currency: order.currency || "",
        currencysymbol: order.currencysymbol || "",
        currencyposition: order.currencyposition || "",
        thousandseparator: order.thousandseparator ?? "",
        decimalseparator: order.decimalseparator ?? "",
        decimal: order.decimal ?? 2,
    };
};

const getTaxWiseReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);

        const branchFilter = {
            $or: [
                { branchid: parseInt(selectedBranch, 10) },
                { branchid: String(selectedBranch) }
            ]
        };

        const fiscalFilter = {
            $or: [
                { fiscalyearid: parseInt(selectedFiscalYear, 10) },
                { fiscalyearid: String(selectedFiscalYear) }
            ]
        };

        const matchStage = {
            orderstatus: { $ne: "Cancelled" },
            ...(owner.ownerid != null ? {
                $or: [
                    { ownerid: owner.ownerid },
                    { ownerid: Number(owner.ownerid) },
                    { ownerid: String(owner.ownerid) }
                ]
            } : {}),
            $and: [fiscalFilter, branchFilter]
        };

        const orders = await OrderModel.find(matchStage, {
            subtotalprice: 1,
            totaltax: 1,
            taxes: 1,
            branchTaxes: 1,
            orderTypeTaxes: 1,
            itemTaxes: 1,
            "kotDetails.kotItems.appliedTaxes": 1,
            "kotDetails.kotItems.taxes": 1,
            createdAt: 1,
            currencyid: 1,
            currency: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
        }).sort({ createdAt: -1 });

        let currencyDetails = orders.length ? formatCurrencyDetailsFromOrder(orders[0]) : null;
        if (!currencyDetails) {
            const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch, 10) }).lean();
            currencyDetails = {
                currencyid: branch?.currencyid || null,
                currency: branch?.currency || "",
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        if (orders.length === 0) {
            return res.status(200).json({
                taxWiseSummary: [],
                monthlyTaxSummary: [],
                currencyDetails,
            });
        }

        const taxMap = {};
        const monthlyMap = {};

        orders.forEach((order) => {
            const subtotal = Math.max(0, toNumber(order.subtotalprice) - toNumber(order.discountAmount));
            const orderTaxTotal = toNumber(order.totaltax);

            let monthEntry = null;
            if (order.createdAt) {
                const createdDate = moment(order.createdAt);
                const month = createdDate.month() + 1;
                monthEntry = ensureMonthlyEntry(monthlyMap, month, createdDate.format("MMM"));
            }

            const rawTaxes = extractOrderTaxes(order);

            // Group/aggregate taxes within this order by taxKey so orderCount is incremented once per unique tax per order
            const orderTaxMap = new Map();
            rawTaxes.forEach((tax) => {
                const taxObj = typeof tax.toObject === "function" ? tax.toObject() : tax;
                const taxKey = getTaxKeyForOrder(taxObj);
                const lineTaxAmount = calculateTaxLineAmount(taxObj, subtotal);
                if (lineTaxAmount <= 0) return;

                if (orderTaxMap.has(taxKey)) {
                    const existing = orderTaxMap.get(taxKey);
                    existing.amount += lineTaxAmount;
                } else {
                    orderTaxMap.set(taxKey, {
                        taxKey,
                        taxid: taxObj.taxid ?? null,
                        taxname: taxObj.taxname ?? taxObj.taxName ?? "Unknown",
                        taxtype: taxObj.taxtype ?? taxObj.taxType ?? "fixed",
                        taxrate: toNumber(taxObj.price ?? taxObj.taxrate ?? taxObj.rate ?? 0),
                        amount: lineTaxAmount,
                    });
                }
            });

            if (orderTaxMap.size > 0) {
                orderTaxMap.forEach((taxInfo) => {
                    const { taxKey, taxid, taxname, taxtype, taxrate, amount } = taxInfo;
                    if (!taxMap[taxKey]) {
                        taxMap[taxKey] = {
                            taxid,
                            taxname,
                            taxtype,
                            taxrate,
                            totalTaxAmount: 0,
                            orderCount: 0,
                        };
                    }

                    taxMap[taxKey].totalTaxAmount += amount;
                    taxMap[taxKey].orderCount += 1;

                    if (monthEntry) {
                        addMonthlyTaxAmount(monthEntry, taxInfo, amount, taxKey);
                    }
                });
            } else if (orderTaxTotal > 0) {
                const taxKey = "total_tax";
                const syntheticTax = {
                    taxKey,
                    taxid: null,
                    taxname: "Total Tax",
                    taxtype: "fixed",
                    price: 0,
                    taxrate: 0,
                };

                if (!taxMap[taxKey]) {
                    taxMap[taxKey] = {
                        taxid: null,
                        taxname: "Total Tax",
                        taxtype: "fixed",
                        taxrate: 0,
                        totalTaxAmount: 0,
                        orderCount: 0,
                    };
                }

                taxMap[taxKey].totalTaxAmount += orderTaxTotal;
                taxMap[taxKey].orderCount += 1;

                if (monthEntry) {
                    addMonthlyTaxAmount(monthEntry, syntheticTax, orderTaxTotal, taxKey);
                }
            }

            if (monthEntry) {
                monthEntry.orderCount += 1;
            }
        });

        const taxWiseSummary = Object.values(taxMap)
            .map((row) => ({
                taxid: row.taxid,
                taxname: row.taxname,
                taxtype: row.taxtype,
                taxrate: row.taxrate,
                totalTaxAmount: parseFloat(row.totalTaxAmount.toFixed(2)),
                orderCount: row.orderCount,
            }))
            .sort((a, b) => b.totalTaxAmount - a.totalTaxAmount);

        const monthlyTaxSummary = Object.values(monthlyMap)
            .map((row) => ({
                month: row.month,
                monthName: row.monthName,
                orderCount: row.orderCount,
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

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedMonthly = [...monthlyTaxSummary];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedMonthly = pagedMonthly.filter(m =>
                (m.monthName && m.monthName.toLowerCase().includes(q)) ||
                String(m.orderCount).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedMonthly.sort((a, b) => {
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
            const totalRecords = pagedMonthly.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = pagedMonthly.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                taxWiseSummary,
                monthlyTaxSummary: paged,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            taxWiseSummary,
            monthlyTaxSummary,
            currencyDetails,
        });
    } catch (error) {
        console.log("Error in getTaxWiseReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getTaxWiseReport };