const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const moment = require('moment-timezone');
const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getDateWiseOrderSummary = async (req, res) => {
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
        const dateFormat = generalSettings?.dateFormat || 'YYYY-MM-DD';
        const timeZone = generalSettings?.timeZone || 'UTC';

        const matchQuery = {
            orderstatus: { $in: ['Completed', 'Delivered'] },
            paymentstatus: 'Paid',
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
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
            branchid: parseInt(selectedBranch)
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
                    createdAt: 1,
                    currencysymbol: 1,
                    currencyposition: 1,
                    decimal: 1,
                    thousandseparator: 1,
                    decimalseparator: 1,
                }
            ).sort({ createdAt: -1 }).lean(),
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
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        const dateWiseSummary = {};

        const getOrCreateDateRecord = (dateFormatted) => {
            if (!dateWiseSummary[dateFormatted]) {
                dateWiseSummary[dateFormatted] = {
                    date: dateFormatted,
                    totalOrders: 0,
                    totalTax: 0,
                    totalAmount: 0,
                    totalSubtotalAmount: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalLoyaltyDiscount: 0,
                    totalDiscount: 0,
                    totalExpense: 0,
                    totalOtherIncome: 0,
                    netBalance: 0,
                };
            }
            return dateWiseSummary[dateFormatted];
        };

        orders.forEach(order => {
            const orderDate = moment.tz(order.createdAt, timeZone).format(dateFormat);
            const record = getOrCreateDateRecord(orderDate);
            const fin = resolveOrderFinancialSummary(order);

            record.totalOrders += 1;
            record.totalAmount += Number(order.totalprice) || 0;
            record.totalTax += Number(order.totaltax) || 0;
            record.totalSubtotalAmount += Number(order.subtotalprice) || 0;
            record.totalMembershipDiscount += fin.membershipDiscount;
            record.totalCouponDiscount += fin.couponDiscount;
            record.totalLoyaltyDiscount += fin.loyaltyDiscount;
            record.totalDiscount += fin.totalDiscount;
        });

        transactions.forEach(tx => {
            const txDate = tx.transactiondate
                ? moment(tx.transactiondate).format("YYYY-MM-DD")
                : moment.tz(tx.createdAt, timeZone).format("YYYY-MM-DD");
            const formattedDate = moment.tz(txDate, timeZone).format(dateFormat);
            const record = getOrCreateDateRecord(formattedDate);
            const amt = Number(tx.amount) || 0;

            if (tx.type === "expense") {
                record.totalExpense += amt;
            } else if (tx.type === "income") {
                record.totalOtherIncome += amt;
            }
        });

        Object.values(dateWiseSummary).forEach(record => {
            record.totalTax = Number(record.totalTax.toFixed(2));
            record.totalAmount = Number(record.totalAmount.toFixed(2));
            record.totalSubtotalAmount = Number(record.totalSubtotalAmount.toFixed(2));
            record.totalMembershipDiscount = Number(record.totalMembershipDiscount.toFixed(2));
            record.totalCouponDiscount = Number(record.totalCouponDiscount.toFixed(2));
            record.totalLoyaltyDiscount = Number(record.totalLoyaltyDiscount.toFixed(2));
            record.totalDiscount = Number(record.totalDiscount.toFixed(2));
            record.totalExpense = Number(record.totalExpense.toFixed(2));
            record.totalOtherIncome = Number(record.totalOtherIncome.toFixed(2));
            record.netBalance = Number(((record.totalAmount + record.totalOtherIncome) - record.totalExpense).toFixed(2));
        });

        let allReports = Object.values(dateWiseSummary);

        // Overall summary KPI before pagination
        let totalRevenue = 0;
        let totalOrders = 0;
        let totalTax = 0;
        let totalMembershipDiscount = 0;
        let totalCouponDiscount = 0;
        let totalDiscount = 0;
        allReports.forEach(r => {
            totalRevenue += r.totalAmount;
            totalOrders += r.totalOrders;
            totalTax += r.totalTax;
            totalMembershipDiscount += r.totalMembershipDiscount || 0;
            totalCouponDiscount += r.totalCouponDiscount || 0;
            totalDiscount += r.totalDiscount || 0;
        });
        const avgDailySales = allReports.length > 0 ? Number((totalRevenue / allReports.length).toFixed(2)) : 0;
        const summary = {
            totalRevenue: Number(totalRevenue.toFixed(2)),
            totalOrders,
            totalTax: Number(totalTax.toFixed(2)),
            totalMembershipDiscount: Number(totalMembershipDiscount.toFixed(2)),
            totalCouponDiscount: Number(totalCouponDiscount.toFixed(2)),
            totalDiscount: Number(totalDiscount.toFixed(2)),
            daysCount: allReports.length,
            avgDailySales
        };

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            allReports = allReports.filter(r =>
                (r.date && r.date.toLowerCase().includes(q)) ||
                String(r.totalOrders).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            allReports.sort((a, b) => {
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
            const totalRecords = allReports.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const pagedReports = allReports.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                dateWiseReports: pagedReports,
                dateWiseSummary,
                summary,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ dateWiseReports: allReports, dateWiseSummary, summary, currencyDetails });

    } catch (error) {
        console.log("Error in getDateWiseOrderSummary:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getDateWiseOrderSummary };