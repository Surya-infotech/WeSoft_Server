const moment = require("moment-timezone");
const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getPaymentModeReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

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
        const timeZone = generalSettings?.timeZone || 'UTC';

        const matchQuery = {
            orderstatus: { $in: ['Completed', 'Delivered'] },
            paymentstatus: 'Paid',
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch),
        };

        if (fromDate && toDate) {
            matchQuery.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf('day').toISOString(),
            };
        } else if (fromDate) {
            matchQuery.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString() };
        } else if (toDate) {
            matchQuery.createdAt = { $lte: moment.tz(toDate, timeZone).endOf('day').toISOString() };
        }

        const txMatch = {
            ownerid: owner.ownerid,
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch),
        };
        if (fromDate && toDate) {
            txMatch.transactiondate = { $gte: fromDate, $lte: toDate };
        } else if (fromDate) {
            txMatch.transactiondate = { $gte: fromDate };
        } else if (toDate) {
            txMatch.transactiondate = { $lte: toDate };
        }

        const [orders, transactions] = await Promise.all([
            OrderModel.find(
                matchQuery,
                {
                    totalprice: 1,
                    subtotalprice: 1,
                    discountAmount: 1,
                    coupon: 1,
                    membershipDiscountAmount: 1,
                    membership: 1,
                    loyaltyPointsDiscount: 1,
                    loyalty: 1,
                    totaltax: 1,
                    paymentmethod: 1,
                    currencysymbol: 1,
                    currencyposition: 1,
                    decimal: 1,
                    thousandseparator: 1,
                    decimalseparator: 1,
                }
            ).lean(),
            TransactionModel.find(txMatch).lean()
        ]);

        let currencyDetails = {};
        if (orders.length > 0) {
            const firstOrder = orders[0];
            currencyDetails = {
                currencysymbol: firstOrder.currencysymbol,
                currencyposition: firstOrder.currencyposition,
                decimal: firstOrder.decimal,
                thousandseparator: firstOrder.thousandseparator,
                decimalseparator: firstOrder.decimalseparator,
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
                    currencysymbol: branch.currencysymbol || "$",
                    currencyposition: branch.currencyposition || "left",
                    decimal: branch.decimal ?? 2,
                    thousandseparator: branch.thousandseparator || ",",
                    decimalseparator: branch.decimalseparator || ".",
                };
            }
        }

        if (orders.length === 0 && transactions.length === 0) {
            return res.status(200).json({ paymentModeSummary: [], currencyDetails, grandTotalRevenue: 0, grandTotalExpense: 0, grandNetBalance: 0 });
        }

        const paymentModeMap = {
            Cash: { paymentmethod: "Cash", totalOrders: 0, totalTax: 0, totalSubtotalAmount: 0, totalMembershipDiscount: 0, totalCouponDiscount: 0, totalLoyaltyDiscount: 0, totalDiscount: 0, totalAmount: 0, totalOtherIncome: 0, totalExpense: 0, netAmount: 0, percentage: 0 },
            Online: { paymentmethod: "Online", totalOrders: 0, totalTax: 0, totalSubtotalAmount: 0, totalMembershipDiscount: 0, totalCouponDiscount: 0, totalLoyaltyDiscount: 0, totalDiscount: 0, totalAmount: 0, totalOtherIncome: 0, totalExpense: 0, netAmount: 0, percentage: 0 },
        };

        const getOrCreateMode = (method) => {
            const normalized = method || "Cash";
            if (!paymentModeMap[normalized]) {
                paymentModeMap[normalized] = {
                    paymentmethod: normalized,
                    totalOrders: 0,
                    totalTax: 0,
                    totalSubtotalAmount: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalLoyaltyDiscount: 0,
                    totalDiscount: 0,
                    totalAmount: 0,
                    totalOtherIncome: 0,
                    totalExpense: 0,
                    netAmount: 0,
                    percentage: 0,
                };
            }
            return paymentModeMap[normalized];
        };

        let grandTotalRevenue = 0;
        let grandTotalExpense = 0;

        orders.forEach(order => {
            const method = order.paymentmethod || "Cash";
            const mode = getOrCreateMode(method);
            const fin = resolveOrderFinancialSummary(order);

            const total = Number(order.totalprice) || 0;
            const subtotal = Number(order.subtotalprice) || 0;
            const tax = Number(order.totaltax) || 0;

            mode.totalOrders += 1;
            mode.totalAmount += total;
            mode.totalSubtotalAmount += subtotal;
            mode.totalMembershipDiscount += fin.membershipDiscount;
            mode.totalCouponDiscount += fin.couponDiscount;
            mode.totalLoyaltyDiscount += fin.loyaltyDiscount;
            mode.totalDiscount += fin.totalDiscount;
            mode.totalTax += tax;

            grandTotalRevenue += total;
        });

        transactions.forEach(tx => {
            const method = tx.paymentmethod || "Cash";
            const mode = getOrCreateMode(method);
            const amt = Number(tx.amount) || 0;

            if (tx.type === "expense") {
                mode.totalExpense += amt;
                grandTotalExpense += amt;
            } else if (tx.type === "income") {
                mode.totalOtherIncome += amt;
                grandTotalRevenue += amt;
            }
        });

        // Compute net amount and percentage of revenue for each payment mode
        Object.values(paymentModeMap).forEach(mode => {
            mode.netAmount = Number(((mode.totalAmount + mode.totalOtherIncome) - mode.totalExpense).toFixed(2));
            const positiveTotal = mode.totalAmount + mode.totalOtherIncome;
            mode.percentage = grandTotalRevenue > 0 ? Number(((positiveTotal / grandTotalRevenue) * 100).toFixed(2)) : 0;
            mode.totalAmount = Number(mode.totalAmount.toFixed(2));
            mode.totalSubtotalAmount = Number(mode.totalSubtotalAmount.toFixed(2));
            mode.totalMembershipDiscount = Number(mode.totalMembershipDiscount.toFixed(2));
            mode.totalCouponDiscount = Number(mode.totalCouponDiscount.toFixed(2));
            mode.totalLoyaltyDiscount = Number(mode.totalLoyaltyDiscount.toFixed(2));
            mode.totalDiscount = Number(mode.totalDiscount.toFixed(2));
            mode.totalTax = Number(mode.totalTax.toFixed(2));
            mode.totalOtherIncome = Number(mode.totalOtherIncome.toFixed(2));
            mode.totalExpense = Number(mode.totalExpense.toFixed(2));
        });

        let paymentModeSummary = Object.values(paymentModeMap).filter(m => m.totalOrders > 0 || m.totalExpense > 0 || m.totalOtherIncome > 0);
        const grandNetBalance = Number((grandTotalRevenue - grandTotalExpense).toFixed(2));

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            paymentModeSummary = paymentModeSummary.filter(m =>
                (m.paymentmethod && m.paymentmethod.toLowerCase().includes(q)) ||
                String(m.totalOrders).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            paymentModeSummary.sort((a, b) => {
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
            const totalRecords = paymentModeSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = paymentModeSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                paymentModeSummary: paged,
                currencyDetails,
                grandTotalRevenue: Number(grandTotalRevenue.toFixed(2)),
                grandTotalExpense: Number(grandTotalExpense.toFixed(2)),
                grandNetBalance,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            paymentModeSummary,
            currencyDetails,
            grandTotalRevenue: Number(grandTotalRevenue.toFixed(2)),
            grandTotalExpense: Number(grandTotalExpense.toFixed(2)),
            grandNetBalance,
        });
    } catch (error) {
        console.error("Error in getPaymentModeReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getPaymentModeReport };