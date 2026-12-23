const moment = require("moment-timezone");
const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getOrderTypeWiseReport = async (req, res) => {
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

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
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

        const orders = await OrderModel.find(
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
                ordertype: 1,
                kotDetails: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
            }
        ).lean();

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

        const standardTypes = ["Dine-in", "Takeaway", "Delivery", "Quick Order", "Pickup"];
        const orderTypeMap = {};
        standardTypes.forEach(type => {
            orderTypeMap[type] = {
                ordertype: type,
                totalOrders: 0,
                totalItemsSold: 0,
                totalSubtotalAmount: 0,
                totalMembershipDiscount: 0,
                totalCouponDiscount: 0,
                totalLoyaltyDiscount: 0,
                totalDiscount: 0,
                totalTax: 0,
                totalAmount: 0,
                averageOrderValue: 0,
                percentage: 0
            };
        });

        let grandTotalRevenue = 0;

        orders.forEach(order => {
            const type = order.ordertype || "Dine-in";
            if (!orderTypeMap[type]) {
                orderTypeMap[type] = {
                    ordertype: type,
                    totalOrders: 0,
                    totalItemsSold: 0,
                    totalSubtotalAmount: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalDiscount: 0,
                    totalTax: 0,
                    totalAmount: 0,
                    averageOrderValue: 0,
                    percentage: 0
                };
            }

            const fin = resolveOrderFinancialSummary(order);
            const total = Number(order.totalprice) || 0;
            const subtotal = Number(order.subtotalprice) || 0;
            const tax = Number(order.totaltax) || 0;

            let itemsCount = 0;
            (order.kotDetails || []).forEach(kot => {
                (kot.kotItems || []).forEach(item => {
                    itemsCount += Number(item.qty) || 0;
                });
            });

            orderTypeMap[type].totalOrders += 1;
            orderTypeMap[type].totalItemsSold += itemsCount;
            orderTypeMap[type].totalSubtotalAmount += subtotal;
            orderTypeMap[type].totalMembershipDiscount += fin.membershipDiscount;
            orderTypeMap[type].totalCouponDiscount += fin.couponDiscount;
            orderTypeMap[type].totalLoyaltyDiscount += fin.loyaltyDiscount;
            orderTypeMap[type].totalDiscount += fin.totalDiscount;
            orderTypeMap[type].totalTax += tax;
            orderTypeMap[type].totalAmount += total;

            grandTotalRevenue += total;
        });

        Object.values(orderTypeMap).forEach(item => {
            item.totalSubtotalAmount = Number(item.totalSubtotalAmount.toFixed(2));
            item.totalMembershipDiscount = Number(item.totalMembershipDiscount.toFixed(2));
            item.totalCouponDiscount = Number(item.totalCouponDiscount.toFixed(2));
            item.totalLoyaltyDiscount = Number(item.totalLoyaltyDiscount.toFixed(2));
            item.totalDiscount = Number(item.totalDiscount.toFixed(2));
            item.totalTax = Number(item.totalTax.toFixed(2));
            item.totalAmount = Number(item.totalAmount.toFixed(2));
            item.averageOrderValue = item.totalOrders > 0 ? Number((item.totalAmount / item.totalOrders).toFixed(2)) : 0;
            item.percentage = grandTotalRevenue > 0 ? Number(((item.totalAmount / grandTotalRevenue) * 100).toFixed(2)) : 0;
        });

        const orderTypeSummary = Object.values(orderTypeMap);

        let pagedSummary = [...orderTypeSummary];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedSummary = pagedSummary.filter(item => item.ordertype && item.ordertype.toLowerCase().includes(q));
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedSummary.sort((a, b) => {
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
            const totalRecords = pagedSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                orderTypeSummary: sliced,
                currencyDetails,
                grandTotalRevenue,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ orderTypeSummary: pagedSummary, currencyDetails, grandTotalRevenue });
    } catch (error) {
        console.error("Error in getOrderTypeWiseReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getOrderTypeWiseReport };