const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getExpenseAndIncomeReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const TransactionModel = ownerDbConnection.models.IncomeExpenseTransaction || ownerDbConnection.model("IncomeExpenseTransaction", IncomeExpenseTransaction, "income_expense_transactions");

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ['Completed', 'Delivered'] },
            paymentstatus: 'Paid',
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        const txMatch = {
            ownerid: owner.ownerid,
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        const [orders, transactions] = await Promise.all([
            OrderModel.find(matchQuery, {
                subtotalprice: 1,
                totalprice: 1,
                createdAt: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
            }).lean(),
            TransactionModel.find(txMatch).lean()
        ]);

        let currencyDetails = {};
        if (orders.length > 0) {
            const first = orders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol,
                currencyposition: first.currencyposition,
                decimal: first.decimal,
                thousandseparator: first.thousandseparator,
                decimalseparator: first.decimalseparator,
            };
        } else if (transactions.length > 0) {
            const first = transactions[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || "$",
                currencyposition: first.currencyposition || "before",
                decimal: first.decimal !== undefined ? first.decimal : 2,
                thousandseparator: first.thousandseparator || ",",
                decimalseparator: first.decimalseparator || ".",
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
            if (branch) {
                currencyDetails = {
                    currencysymbol: branch?.currencysymbol || "$",
                    currencyposition: branch?.currencyposition || "left",
                    decimal: branch?.decimal ?? 2,
                    thousandseparator: branch?.thousandseparator || ",",
                    decimalseparator: branch?.decimalseparator || ".",
                };
            }
        }

        if (orders.length === 0 && transactions.length === 0) {
            return res.status(200).json({
                currencyDetails,
                summary: {
                    totalIncome: 0,
                    totalExpense: 0,
                    netBalance: 0,
                    posIncome: 0,
                    otherIncome: 0,
                    totalTransactions: 0,
                },
                monthlySummary: [],
                expenseBreakdown: [],
                incomeBreakdown: [],
            });
        }

        const monthlyData = {};
        let totalPosIncome = 0;
        let totalOtherIncome = 0;
        let totalExpense = 0;

        // 1. Process POS Sales Orders (Revenue)
        orders.forEach((o) => {
            const net = Number(o.subtotalprice) || 0;
            totalPosIncome += net;

            const monthKey = moment.tz(o.createdAt, timeZone).format("YYYY-MM");
            const monthLabel = moment.tz(o.createdAt, timeZone).format("MMM YYYY");

            if (!monthlyData[monthKey]) {
                monthlyData[monthKey] = {
                    key: monthKey,
                    month: monthLabel,
                    posIncome: 0,
                    otherIncome: 0,
                    totalIncome: 0,
                    totalExpense: 0,
                    netBalance: 0,
                    transactionCount: 0,
                };
            }
            monthlyData[monthKey].posIncome += net;
            monthlyData[monthKey].totalIncome += net;
            monthlyData[monthKey].transactionCount += 1;
        });

        // 2. Process Finance Transactions (Income & Expenses)
        const expenseCategoryMap = {};
        const incomeCategoryMap = {};

        transactions.forEach((tx) => {
            const amt = Number(tx.amount) || 0;
            const txDate = tx.transactiondate || tx.createdAt;
            const monthKey = moment.tz(txDate, timeZone).format("YYYY-MM");
            const monthLabel = moment.tz(txDate, timeZone).format("MMM YYYY");

            if (!monthlyData[monthKey]) {
                monthlyData[monthKey] = {
                    key: monthKey,
                    month: monthLabel,
                    posIncome: 0,
                    otherIncome: 0,
                    totalIncome: 0,
                    totalExpense: 0,
                    netBalance: 0,
                    transactionCount: 0,
                };
            }

            if (tx.type === "expense") {
                totalExpense += amt;
                monthlyData[monthKey].totalExpense += amt;
                monthlyData[monthKey].transactionCount += 1;

                const catName = tx.categoryname || "General Expense";
                if (!expenseCategoryMap[catName]) {
                    expenseCategoryMap[catName] = { categoryname: catName, totalAmount: 0, count: 0 };
                }
                expenseCategoryMap[catName].totalAmount += amt;
                expenseCategoryMap[catName].count += 1;
            } else if (tx.type === "income") {
                totalOtherIncome += amt;
                monthlyData[monthKey].otherIncome += amt;
                monthlyData[monthKey].totalIncome += amt;
                monthlyData[monthKey].transactionCount += 1;

                const catName = tx.categoryname || "Other Income";
                if (!incomeCategoryMap[catName]) {
                    incomeCategoryMap[catName] = { categoryname: catName, totalAmount: 0, count: 0 };
                }
                incomeCategoryMap[catName].totalAmount += amt;
                incomeCategoryMap[catName].count += 1;
            }
        });

        const totalIncome = totalPosIncome + totalOtherIncome;
        const overallNetBalance = totalIncome - totalExpense;

        // Calculate net balance for each month and sort chronologically
        let monthlySummary = Object.values(monthlyData)
            .sort((a, b) => a.key.localeCompare(b.key))
            .map((m) => ({
                ...m,
                posIncome: Number(m.posIncome.toFixed(2)),
                otherIncome: Number(m.otherIncome.toFixed(2)),
                totalIncome: Number(m.totalIncome.toFixed(2)),
                totalExpense: Number(m.totalExpense.toFixed(2)),
                netBalance: Number((m.totalIncome - m.totalExpense).toFixed(2)),
            }));

        const expenseBreakdown = Object.values(expenseCategoryMap).map(c => ({
            ...c,
            totalAmount: Number(c.totalAmount.toFixed(2))
        })).sort((a, b) => b.totalAmount - a.totalAmount);

        const incomeBreakdown = Object.values(incomeCategoryMap).map(c => ({
            ...c,
            totalAmount: Number(c.totalAmount.toFixed(2))
        })).sort((a, b) => b.totalAmount - a.totalAmount);

        const summaryObj = {
            totalIncome: Number(totalIncome.toFixed(2)),
            totalExpense: Number(totalExpense.toFixed(2)),
            netBalance: Number(overallNetBalance.toFixed(2)),
            posIncome: Number(totalPosIncome.toFixed(2)),
            otherIncome: Number(totalOtherIncome.toFixed(2)),
            totalTransactions: orders.length + transactions.length,
        };

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            monthlySummary = monthlySummary.filter(m =>
                (m.month && m.month.toLowerCase().includes(q)) ||
                (m.key && m.key.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            monthlySummary.sort((a, b) => {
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
            const totalRecords = monthlySummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = monthlySummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                currencyDetails,
                summary: summaryObj,
                monthlySummary: paged,
                expenseBreakdown,
                incomeBreakdown,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            currencyDetails,
            summary: summaryObj,
            monthlySummary,
            expenseBreakdown,
            incomeBreakdown,
        });
    } catch (error) {
        console.error("Error generating Expense and Income report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getExpenseAndIncomeReport };