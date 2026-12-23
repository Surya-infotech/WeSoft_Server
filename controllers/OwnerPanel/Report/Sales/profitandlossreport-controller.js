const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");
const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getProfitAndLossReport = async (req, res) => {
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
                totaltax: 1,
                discountAmount: 1,
                coupon: 1,
                membershipDiscountAmount: 1,
                membership: 1,
                loyaltyPointsDiscount: 1,
                loyalty: 1,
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
                    grossSales: 0,
                    netSales: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalLoyaltyDiscount: 0,
                    totalDiscounts: 0,
                    totalTax: 0,
                    totalOtherIncome: 0,
                    totalOperatingRevenue: 0,
                    totalExpenses: 0,
                    netProfit: 0,
                    profitMargin: 0,
                },
                monthlySummary: [],
                expenseBreakdown: [],
                incomeBreakdown: [],
            });
        }

        // 1. Calculate Revenue from Orders
        let grossSales = 0;
        let netSales = 0;
        let totalMembershipDiscount = 0;
        let totalCouponDiscount = 0;
        let totalLoyaltyDiscount = 0;
        let totalDiscounts = 0;
        let totalTax = 0;
        let totalOtherIncome = 0;
        let totalExpenses = 0;
        const monthlyData = {};
        const expenseCategoryMap = {};
        const incomeCategoryMap = {};

        orders.forEach((o) => {
            const fin = resolveOrderFinancialSummary(o);
            const gross = Number(o.totalprice) || 0;
            const net = fin.netSubtotal;
            const tax = Number(o.totaltax) || 0;

            grossSales += gross;
            netSales += net;
            totalMembershipDiscount += fin.membershipDiscount;
            totalCouponDiscount += fin.couponDiscount;
            totalLoyaltyDiscount += fin.loyaltyDiscount;
            totalDiscounts += fin.totalDiscount;
            totalTax += tax;

            const monthKey = moment.tz(o.createdAt, timeZone).format("YYYY-MM");
            const monthLabel = moment.tz(o.createdAt, timeZone).format("MMM YYYY");

            if (!monthlyData[monthKey]) {
                monthlyData[monthKey] = {
                    key: monthKey,
                    month: monthLabel,
                    orderRevenue: 0,
                    membershipDiscount: 0,
                    couponDiscount: 0,
                    loyaltyDiscount: 0,
                    totalDiscount: 0,
                    otherIncome: 0,
                    totalRevenue: 0,
                    expenses: 0,
                    netProfit: 0,
                    margin: 0,
                };
            }
            monthlyData[monthKey].orderRevenue += net;
            monthlyData[monthKey].membershipDiscount += fin.membershipDiscount;
            monthlyData[monthKey].couponDiscount += fin.couponDiscount;
            monthlyData[monthKey].loyaltyDiscount += fin.loyaltyDiscount;
            monthlyData[monthKey].totalDiscount += fin.totalDiscount;
            monthlyData[monthKey].totalRevenue += net;
        });

        // 2. Process Finance Transactions (Operating Expenses & Other Incomes)
        transactions.forEach((tx) => {
            const amt = Number(tx.amount) || 0;
            const txDate = tx.transactiondate || tx.createdAt;
            const monthKey = moment.tz(txDate, timeZone).format("YYYY-MM");
            const monthLabel = moment.tz(txDate, timeZone).format("MMM YYYY");

            if (!monthlyData[monthKey]) {
                monthlyData[monthKey] = {
                    key: monthKey,
                    month: monthLabel,
                    orderRevenue: 0,
                    membershipDiscount: 0,
                    couponDiscount: 0,
                    loyaltyDiscount: 0,
                    totalDiscount: 0,
                    otherIncome: 0,
                    totalRevenue: 0,
                    expenses: 0,
                    netProfit: 0,
                    margin: 0,
                };
            }

            if (tx.type === "expense") {
                totalExpenses += amt;
                monthlyData[monthKey].expenses += amt;

                const catName = tx.categoryname || "Operating Expense";
                if (!expenseCategoryMap[catName]) {
                    expenseCategoryMap[catName] = { categoryname: catName, totalAmount: 0, count: 0 };
                }
                expenseCategoryMap[catName].totalAmount += amt;
                expenseCategoryMap[catName].count += 1;
            } else if (tx.type === "income") {
                totalOtherIncome += amt;
                monthlyData[monthKey].otherIncome += amt;
                monthlyData[monthKey].totalRevenue += amt;

                const catName = tx.categoryname || "Other Operating Income";
                if (!incomeCategoryMap[catName]) {
                    incomeCategoryMap[catName] = { categoryname: catName, totalAmount: 0, count: 0 };
                }
                incomeCategoryMap[catName].totalAmount += amt;
                incomeCategoryMap[catName].count += 1;
            }
        });

        // 3. Summary calculations
        const totalOperatingRevenue = netSales + totalOtherIncome;
        const netProfit = totalOperatingRevenue - totalExpenses;
        const profitMargin = totalOperatingRevenue > 0 ? ((netProfit / totalOperatingRevenue) * 100).toFixed(2) : 0;

        // Calculate monthly profit & margins
        const monthlySummary = Object.values(monthlyData)
            .sort((a, b) => a.key.localeCompare(b.key))
            .map((m) => {
                const p = m.totalRevenue - m.expenses;
                return {
                    ...m,
                    orderRevenue: Number(m.orderRevenue.toFixed(2)),
                    membershipDiscount: Number(m.membershipDiscount.toFixed(2)),
                    couponDiscount: Number(m.couponDiscount.toFixed(2)),
                    loyaltyDiscount: Number(m.loyaltyDiscount.toFixed(2)),
                    totalDiscount: Number(m.totalDiscount.toFixed(2)),
                    otherIncome: Number(m.otherIncome.toFixed(2)),
                    totalRevenue: Number(m.totalRevenue.toFixed(2)),
                    expenses: Number(m.expenses.toFixed(2)),
                    netProfit: Number(p.toFixed(2)),
                    margin: m.totalRevenue > 0 ? Number(((p / m.totalRevenue) * 100).toFixed(2)) : 0,
                };
            });

        const expenseBreakdown = Object.values(expenseCategoryMap).map(c => ({
            ...c,
            totalAmount: Number(c.totalAmount.toFixed(2))
        })).sort((a, b) => b.totalAmount - a.totalAmount);

        const incomeBreakdown = Object.values(incomeCategoryMap).map(c => ({
            ...c,
            totalAmount: Number(c.totalAmount.toFixed(2))
        })).sort((a, b) => b.totalAmount - a.totalAmount);

        let sortedMonthly = [...monthlySummary];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            sortedMonthly = sortedMonthly.filter(m =>
                (m.month && m.month.toLowerCase().includes(q)) ||
                (m.key && m.key.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            sortedMonthly.sort((a, b) => {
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

        const summaryObj = {
            grossSales: Number(grossSales.toFixed(2)),
            netSales: Number(netSales.toFixed(2)),
            totalMembershipDiscount: Number(totalMembershipDiscount.toFixed(2)),
            totalCouponDiscount: Number(totalCouponDiscount.toFixed(2)),
            totalLoyaltyDiscount: Number(totalLoyaltyDiscount.toFixed(2)),
            totalDiscounts: Number(totalDiscounts.toFixed(2)),
            totalTax: Number(totalTax.toFixed(2)),
            totalOtherIncome: Number(totalOtherIncome.toFixed(2)),
            totalOperatingRevenue: Number(totalOperatingRevenue.toFixed(2)),
            totalExpenses: Number(totalExpenses.toFixed(2)),
            netProfit: Number(netProfit.toFixed(2)),
            profitMargin: Number(profitMargin),
        };

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = sortedMonthly.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = sortedMonthly.slice((currentPage - 1) * pageSize, currentPage * pageSize);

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
            monthlySummary: sortedMonthly,
            expenseBreakdown,
            incomeBreakdown,
        });
    } catch (error) {
        console.error("Error generating Profit & Loss report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getProfitAndLossReport };