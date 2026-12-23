const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getFinanceReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransactionModel = ownerDbConnection.models.IncomeExpenseTransaction || ownerDbConnection.model("IncomeExpenseTransaction", IncomeExpenseTransaction, "income_expense_transactions");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);

        const matchQuery = { ownerid: owner.ownerid, fiscalyearid: parseInt(selectedFiscalYear), branchid: parseInt(selectedBranch) };
        if (fromDate && toDate) {
            matchQuery.transactiondate = { $gte: fromDate, $lte: toDate };
        } else if (fromDate) {
            matchQuery.transactiondate = { $gte: fromDate };
        } else if (toDate) {
            matchQuery.transactiondate = { $lte: toDate };
        }

        const transactions = await TransactionModel.find(matchQuery).sort({ transactiondate: -1, createdAt: -1 }).lean();

        let currencyDetails = {
            currencysymbol: "$",
            currencyposition: "before",
            decimal: 2,
            thousandseparator: ",",
            decimalseparator: "."
        };

        const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
        if (branch) {
            currencyDetails = {
                currency: branch.currency || "",
                currencysymbol: branch.currencysymbol || "$",
                currencyposition: branch.currencyposition || "before",
                decimal: branch.decimal !== undefined ? Number(branch.decimal) : 2,
                thousandseparator: branch.thousandseparator || ",",
                decimalseparator: branch.decimalseparator || "."
            };
        } else if (transactions.length > 0) {
            const first = transactions[0];
            currencyDetails = {
                currency: first.currency || "",
                currencysymbol: first.currencysymbol || "$",
                currencyposition: first.currencyposition || "before",
                decimal: first.decimal !== undefined ? Number(first.decimal) : 2,
                thousandseparator: first.thousandseparator || ",",
                decimalseparator: first.decimalseparator || "."
            };
        }

        let totalIncome = 0;
        let totalExpense = 0;
        let incomeCount = 0;
        let expenseCount = 0;

        const categoryMap = {};
        const paymentMap = {};
        const monthlyMap = {};

        transactions.forEach((tx) => {
            const amt = Number(tx.amount) || 0;
            const isIncome = tx.type === 'income';

            if (isIncome) {
                totalIncome += amt;
                incomeCount += 1;
            } else {
                totalExpense += amt;
                expenseCount += 1;
            }

            // Category Aggregation
            const catKey = `${tx.categoryid}_${tx.type}`;
            if (!categoryMap[catKey]) {
                categoryMap[catKey] = {
                    categoryid: tx.categoryid,
                    categoryname: tx.categoryname || "Uncategorized",
                    type: tx.type,
                    totalAmount: 0,
                    count: 0
                };
            }
            categoryMap[catKey].totalAmount += amt;
            categoryMap[catKey].count += 1;

            // Payment Method Aggregation
            const methodKey = tx.paymentmethod || "Cash";
            if (!paymentMap[methodKey]) {
                paymentMap[methodKey] = {
                    method: methodKey,
                    income: 0,
                    expense: 0,
                    total: 0,
                    count: 0
                };
            }
            if (isIncome) {
                paymentMap[methodKey].income += amt;
            } else {
                paymentMap[methodKey].expense += amt;
            }
            paymentMap[methodKey].total += amt;
            paymentMap[methodKey].count += 1;

            // Monthly Aggregation
            const monthKey = tx.transactiondate ? tx.transactiondate.slice(0, 7) : moment(tx.createdAt).format("YYYY-MM");
            const monthLabel = moment(monthKey + "-01").isValid() ? moment(monthKey + "-01").format("MMM YYYY") : monthKey;

            if (!monthlyMap[monthKey]) {
                monthlyMap[monthKey] = {
                    key: monthKey,
                    month: monthLabel,
                    income: 0,
                    expense: 0,
                    netBalance: 0,
                    count: 0
                };
            }
            if (isIncome) {
                monthlyMap[monthKey].income += amt;
            } else {
                monthlyMap[monthKey].expense += amt;
            }
            monthlyMap[monthKey].count += 1;
        });

        // Format and sort summaries
        const categoryBreakdown = Object.values(categoryMap)
            .sort((a, b) => b.totalAmount - a.totalAmount)
            .map(c => ({
                ...c,
                totalAmount: Number(c.totalAmount.toFixed(2))
            }));

        const paymentMethodBreakdown = Object.values(paymentMap)
            .map(p => ({
                ...p,
                income: Number(p.income.toFixed(2)),
                expense: Number(p.expense.toFixed(2)),
                total: Number(p.total.toFixed(2)),
                net: Number((p.income - p.expense).toFixed(2))
            }))
            .sort((a, b) => b.total - a.total);

        const monthlyBreakdown = Object.values(monthlyMap)
            .sort((a, b) => a.key.localeCompare(b.key))
            .map(m => ({
                ...m,
                income: Number(m.income.toFixed(2)),
                expense: Number(m.expense.toFixed(2)),
                netBalance: Number((m.income - m.expense).toFixed(2))
            }));

        const summaryObj = {
            totalIncome: Number(totalIncome.toFixed(2)),
            totalExpense: Number(totalExpense.toFixed(2)),
            netBalance: Number((totalIncome - totalExpense).toFixed(2)),
            incomeCount,
            expenseCount,
            totalTransactions: transactions.length
        };

        let pagedTransactions = [...transactions];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedTransactions = pagedTransactions.filter(tx =>
                (tx.description && tx.description.toLowerCase().includes(q)) ||
                (tx.categoryname && tx.categoryname.toLowerCase().includes(q)) ||
                (tx.paymentmethod && tx.paymentmethod.toLowerCase().includes(q)) ||
                (tx.type && tx.type.toLowerCase().includes(q)) ||
                String(tx.amount).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedTransactions.sort((a, b) => {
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
            const totalRecords = pagedTransactions.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = pagedTransactions.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                currencyDetails,
                summary: summaryObj,
                transactions: paged,
                categoryBreakdown,
                paymentMethodBreakdown,
                monthlyBreakdown,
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
            transactions: pagedTransactions,
            categoryBreakdown,
            paymentMethodBreakdown,
            monthlyBreakdown
        });
    } catch (error) {
        console.error("Error generating Finance report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getFinanceReport };