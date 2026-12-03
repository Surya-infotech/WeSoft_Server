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

const getDayCloseReport = async (req, res) => {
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
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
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
                    orderno: 1,
                    orderstatus: 1,
                    paymentstatus: 1,
                    paymentmethod: 1,
                    ordertype: 1,
                    subtotalprice: 1,
                    discountAmount: 1,
                    coupon: 1,
                    membershipDiscountAmount: 1,
                    membership: 1,
                    totaltax: 1,
                    totalprice: 1,
                    additionalCharges: 1,
                    specialDayCharges: 1,
                    createdAt: 1,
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
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        const dateMap = {};
        const overallTotals = {
            totalCompletedOrders: 0,
            totalCancelledOrders: 0,
            grossSales: 0,
            membershipDiscount: 0,
            couponDiscount: 0,
            totalDiscount: 0,
            totalTax: 0,
            additionalCharges: 0,
            netSales: 0,
            cashSales: 0,
            onlineSales: 0,
            totalExpense: 0,
            totalCashExpense: 0,
            totalOtherIncome: 0,
            totalCashIncome: 0,
            netCashInHand: 0,
            netTotalBalance: 0,
        };

        const getOrCreateDateRecord = (rawDateKey, formattedDate) => {
            if (!dateMap[rawDateKey]) {
                dateMap[rawDateKey] = {
                    rawDate: rawDateKey,
                    date: formattedDate,
                    totalOrders: 0,
                    cancelledOrders: 0,
                    grossSales: 0,
                    membershipDiscount: 0,
                    couponDiscount: 0,
                    totalDiscount: 0,
                    totalTax: 0,
                    additionalCharges: 0,
                    netSales: 0,
                    cashSales: 0,
                    onlineSales: 0,
                    dineInOrders: 0,
                    takeawayOrders: 0,
                    deliveryOrders: 0,
                    quickOrders: 0,
                    pickupOrders: 0,
                    totalExpense: 0,
                    cashExpense: 0,
                    totalIncome: 0,
                    cashIncome: 0,
                    netCashInHand: 0,
                    netDailyBalance: 0,
                };
            }
            return dateMap[rawDateKey];
        };

        orders.forEach((order) => {
            const rawDateKey = moment.tz(order.createdAt, timeZone).format("YYYY-MM-DD");
            const formattedDate = moment.tz(order.createdAt, timeZone).format(dateFormat);
            const dayRecord = getOrCreateDateRecord(rawDateKey, formattedDate);

            if (order.orderstatus === "Cancelled") {
                dayRecord.cancelledOrders += 1;
                overallTotals.totalCancelledOrders += 1;
                return;
            }

            if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
                const fin = resolveOrderFinancialSummary(order);
                const subtotal = fin.subtotal;
                const couponDisc = fin.couponDiscount;
                const memberDisc = fin.membershipDiscount;
                const discountAmt = fin.totalDiscount;
                const tax = Number(order.totaltax) || 0;
                const total = Number(order.totalprice) || 0;
                const additionalChargeSum = fin.chargesTotal;

                dayRecord.totalOrders += 1;
                dayRecord.grossSales += subtotal;
                dayRecord.membershipDiscount += memberDisc;
                dayRecord.couponDiscount += couponDisc;
                dayRecord.totalDiscount += discountAmt;
                dayRecord.totalTax += tax;
                dayRecord.additionalCharges += additionalChargeSum;
                dayRecord.netSales += total;

                if (order.paymentmethod === "Cash") {
                    dayRecord.cashSales += total;
                    overallTotals.cashSales += total;
                } else {
                    dayRecord.onlineSales += total;
                    overallTotals.onlineSales += total;
                }

                // Order type breakdown
                if (order.ordertype === "Dine-in") dayRecord.dineInOrders += 1;
                else if (order.ordertype === "Takeaway") dayRecord.takeawayOrders += 1;
                else if (order.ordertype === "Delivery") dayRecord.deliveryOrders += 1;
                else if (order.ordertype === "Quick Order") dayRecord.quickOrders += 1;
                else if (order.ordertype === "Pickup") dayRecord.pickupOrders += 1;

                overallTotals.totalCompletedOrders += 1;
                overallTotals.grossSales += subtotal;
                overallTotals.membershipDiscount += memberDisc;
                overallTotals.couponDiscount += couponDisc;
                overallTotals.totalDiscount += discountAmt;
                overallTotals.totalTax += tax;
                overallTotals.additionalCharges += additionalChargeSum;
                overallTotals.netSales += total;
            }
        });

        // Process transactions into dateMap
        transactions.forEach((tx) => {
            const rawDateKey = tx.transactiondate
                ? moment(tx.transactiondate).format("YYYY-MM-DD")
                : moment.tz(tx.createdAt, timeZone).format("YYYY-MM-DD");
            const formattedDate = moment.tz(rawDateKey, timeZone).format(dateFormat);
            const dayRecord = getOrCreateDateRecord(rawDateKey, formattedDate);

            const amt = Number(tx.amount) || 0;
            const isCash = String(tx.paymentmethod || "").toLowerCase() === "cash";

            if (tx.type === "expense") {
                dayRecord.totalExpense += amt;
                overallTotals.totalExpense += amt;
                if (isCash) {
                    dayRecord.cashExpense += amt;
                    overallTotals.totalCashExpense += amt;
                }
            } else if (tx.type === "income") {
                dayRecord.totalIncome += amt;
                overallTotals.totalOtherIncome += amt;
                if (isCash) {
                    dayRecord.cashIncome += amt;
                    overallTotals.totalCashIncome += amt;
                }
            }
        });

        // Compute net cash in hand and daily balance for each day
        Object.values(dateMap).forEach((dayRecord) => {
            dayRecord.grossSales = Number(dayRecord.grossSales.toFixed(2));
            dayRecord.membershipDiscount = Number(dayRecord.membershipDiscount.toFixed(2));
            dayRecord.couponDiscount = Number(dayRecord.couponDiscount.toFixed(2));
            dayRecord.totalDiscount = Number(dayRecord.totalDiscount.toFixed(2));
            dayRecord.totalTax = Number(dayRecord.totalTax.toFixed(2));
            dayRecord.additionalCharges = Number(dayRecord.additionalCharges.toFixed(2));
            dayRecord.netSales = Number(dayRecord.netSales.toFixed(2));
            dayRecord.cashSales = Number(dayRecord.cashSales.toFixed(2));
            dayRecord.onlineSales = Number(dayRecord.onlineSales.toFixed(2));
            dayRecord.totalExpense = Number(dayRecord.totalExpense.toFixed(2));
            dayRecord.cashExpense = Number(dayRecord.cashExpense.toFixed(2));
            dayRecord.totalIncome = Number(dayRecord.totalIncome.toFixed(2));
            dayRecord.cashIncome = Number(dayRecord.cashIncome.toFixed(2));
            dayRecord.netCashInHand = Number((dayRecord.cashSales + dayRecord.cashIncome - dayRecord.cashExpense).toFixed(2));
            dayRecord.netDailyBalance = Number((dayRecord.netSales + dayRecord.totalIncome - dayRecord.totalExpense).toFixed(2));
        });

        overallTotals.grossSales = Number(overallTotals.grossSales.toFixed(2));
        overallTotals.membershipDiscount = Number(overallTotals.membershipDiscount.toFixed(2));
        overallTotals.couponDiscount = Number(overallTotals.couponDiscount.toFixed(2));
        overallTotals.totalDiscount = Number(overallTotals.totalDiscount.toFixed(2));
        overallTotals.totalTax = Number(overallTotals.totalTax.toFixed(2));
        overallTotals.additionalCharges = Number(overallTotals.additionalCharges.toFixed(2));
        overallTotals.netSales = Number(overallTotals.netSales.toFixed(2));
        overallTotals.cashSales = Number(overallTotals.cashSales.toFixed(2));
        overallTotals.onlineSales = Number(overallTotals.onlineSales.toFixed(2));
        overallTotals.totalExpense = Number(overallTotals.totalExpense.toFixed(2));
        overallTotals.totalCashExpense = Number(overallTotals.totalCashExpense.toFixed(2));
        overallTotals.totalOtherIncome = Number(overallTotals.totalOtherIncome.toFixed(2));
        overallTotals.totalCashIncome = Number(overallTotals.totalCashIncome.toFixed(2));
        overallTotals.netCashInHand = Number((overallTotals.cashSales + overallTotals.totalCashIncome - overallTotals.totalCashExpense).toFixed(2));
        overallTotals.netTotalBalance = Number((overallTotals.netSales + overallTotals.totalOtherIncome - overallTotals.totalExpense).toFixed(2));

        let dayCloseSummary = Object.values(dateMap).sort((a, b) => b.rawDate.localeCompare(a.rawDate));

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            dayCloseSummary = dayCloseSummary.filter(r =>
                (r.date && r.date.toLowerCase().includes(q)) ||
                (r.rawDate && r.rawDate.toLowerCase().includes(q)) ||
                String(r.totalOrders).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            dayCloseSummary.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (sortBy === "date" || sortBy === "rawDate") {
                    return isAsc
                        ? String(a.rawDate || a.date).localeCompare(String(b.rawDate || b.date))
                        : String(b.rawDate || b.date).localeCompare(String(a.rawDate || a.date));
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = dayCloseSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = dayCloseSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                dayCloseSummary: paged,
                overallTotals,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ dayCloseSummary, overallTotals, currencyDetails });
    } catch (error) {
        console.error("Error in getDayCloseReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getDayCloseReport };