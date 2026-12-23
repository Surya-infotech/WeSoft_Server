const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const IncomeExpenseTransaction = require("../../../../models/Owner/Finance/income-expense-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");
const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getBranchWiseRevenueSummary = async (req, res) => {
    const { ownerId, selectedFiscalYear } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const TransactionModel = ownerDbConnection.models.IncomeExpenseTransaction || ownerDbConnection.model("IncomeExpenseTransaction", IncomeExpenseTransaction, "income_expense_transactions");

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ['Completed', 'Delivered'] },
            paymentstatus: 'Paid',
            fiscalyearid: parseInt(selectedFiscalYear),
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
                    businessname: 1,
                    branchname: 1,
                    totalprice: 1,
                    totaltax: 1,
                    subtotalprice: 1,
                    discountAmount: 1,
                    coupon: 1,
                    membershipDiscountAmount: 1,
                    membership: 1,
                    loyaltyPointsDiscount: 1,
                    loyalty: 1,
                    currencysymbol: 1,
                    currencyposition: 1,
                    decimal: 1,
                    thousandseparator: 1,
                    decimalseparator: 1,
                }
            ).lean(),
            TransactionModel.find(txMatch).lean()
        ]);

        const branchRevenueSummary = {};

        if (orders.length === 0 && transactions.length === 0) {
            return res.status(200).json({ branchRevenueSummary: {}, currencyDetails: {} });
        }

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
        }

        const getOrCreateBranch = (branchName, businessName, cur) => {
            const bName = branchName || "Main Branch";
            if (!branchRevenueSummary[bName]) {
                branchRevenueSummary[bName] = {
                    businessname: businessName || owner.businessname || "",
                    branchname: bName,
                    totalTax: 0,
                    totalAmount: 0,
                    totalSubtotalAmount: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalLoyaltyDiscount: 0,
                    totalDiscount: 0,
                    totalOrderCount: 0,
                    totalExpense: 0,
                    totalOtherIncome: 0,
                    netBalance: 0,
                    currencySymbol: cur?.currencysymbol || currencyDetails.currencysymbol || "$",
                    currencyPosition: cur?.currencyposition || currencyDetails.currencyposition || "left",
                    decimal: cur?.decimal !== undefined ? cur.decimal : (currencyDetails.decimal ?? 2),
                    thousandSeparator: cur?.thousandseparator || currencyDetails.thousandseparator || ",",
                    decimalSeparator: cur?.decimalseparator || currencyDetails.decimalseparator || ".",
                };
            }
            return branchRevenueSummary[bName];
        };

        orders.forEach(order => {
            const { businessname, branchname, totalprice, totaltax, subtotalprice } = order;
            const branch = getOrCreateBranch(branchname, businessname, order);
            const fin = resolveOrderFinancialSummary(order);

            branch.totalTax += Number(totaltax) || 0;
            branch.totalAmount += Number(totalprice) || 0;
            branch.totalSubtotalAmount += Number(subtotalprice) || 0;
            branch.totalMembershipDiscount += fin.membershipDiscount;
            branch.totalCouponDiscount += fin.couponDiscount;
            branch.totalLoyaltyDiscount += fin.loyaltyDiscount;
            branch.totalDiscount += fin.totalDiscount;
            branch.totalOrderCount += 1;
        });

        transactions.forEach(tx => {
            const branch = getOrCreateBranch(tx.branchname, "", tx);
            const amt = Number(tx.amount) || 0;

            if (tx.type === "expense") {
                branch.totalExpense += amt;
            } else if (tx.type === "income") {
                branch.totalOtherIncome += amt;
            }
        });

        Object.values(branchRevenueSummary).forEach(branch => {
            branch.totalTax = Number(branch.totalTax.toFixed(2));
            branch.totalAmount = Number(branch.totalAmount.toFixed(2));
            branch.totalSubtotalAmount = Number(branch.totalSubtotalAmount.toFixed(2));
            branch.totalMembershipDiscount = Number(branch.totalMembershipDiscount.toFixed(2));
            branch.totalCouponDiscount = Number(branch.totalCouponDiscount.toFixed(2));
            branch.totalLoyaltyDiscount = Number(branch.totalLoyaltyDiscount.toFixed(2));
            branch.totalDiscount = Number(branch.totalDiscount.toFixed(2));
            branch.totalExpense = Number(branch.totalExpense.toFixed(2));
            branch.totalOtherIncome = Number(branch.totalOtherIncome.toFixed(2));
            branch.netBalance = Number(((branch.totalAmount + branch.totalOtherIncome) - branch.totalExpense).toFixed(2));
        });

        let branchList = Object.values(branchRevenueSummary);
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            branchList = branchList.filter(b =>
                (b.branchname && b.branchname.toLowerCase().includes(q)) ||
                (b.businessname && b.businessname.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            branchList.sort((a, b) => {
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
            const totalRecords = branchList.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = branchList.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                branchRevenueSummary,
                branchList: paged,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ branchRevenueSummary, branchList, currencyDetails });
    } catch (error) {
        console.log("Error in getBranchWiseRevenueSummary:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getBranchWiseRevenueSummary };