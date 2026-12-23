const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { paginateQuery } = require("../../../../utils/paginationHelper");
const moment = require('moment-timezone');

const {
    resolveOrderFinancialSummary,
    round2,
} = require("../../../../utils/orderDiscountSummary");

const getRevenueData = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || 'YYYY-MM-DD';
        const timeFormat = generalSettings?.timeFormat || 'hh:mm A';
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

        let currencyDetails = {};
        const sampleOrder = await OrderModel.findOne(matchQuery, {
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1
        }).lean();

        if (sampleOrder) {
            currencyDetails = {
                currencysymbol: sampleOrder.currencysymbol,
                currencyposition: sampleOrder.currencyposition,
                decimal: sampleOrder.decimal,
                thousandseparator: sampleOrder.thousandseparator,
                decimalseparator: sampleOrder.decimalseparator,
            };
        } else {
            const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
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

        // Summary KPI aggregation
        const kpiAggregation = await OrderModel.aggregate([
            { $match: matchQuery },
            {
                $addFields: {
                    _resolvedMemberDiscount: {
                        $cond: [
                            { $gt: [{ $toDouble: { $ifNull: ["$membershipDiscountAmount", 0] } }, 0] },
                            { $toDouble: { $ifNull: ["$membershipDiscountAmount", 0] } },
                            {
                                $add: [
                                    { $toDouble: { $ifNull: ["$membership.discountamount", 0] } },
                                    { $toDouble: { $ifNull: ["$membership.allowanceSavings", 0] } }
                                ]
                            }
                        ]
                    },
                    _resolvedCouponDiscount: {
                        $toDouble: { $ifNull: ["$discountAmount", { $ifNull: ["$coupon.discountamount", 0] }] }
                    },
                    _resolvedLoyaltyDiscount: {
                        $toDouble: { $ifNull: ["$loyaltyPointsDiscount", { $ifNull: ["$loyalty.discountAmount", 0] }] }
                    }
                }
            },
            {
                $group: {
                    _id: null,
                    totalRevenue: { $sum: { $toDouble: "$totalprice" } },
                    totalSubtotal: { $sum: { $toDouble: { $ifNull: ["$subtotalprice", 0] } } },
                    totalTax: { $sum: { $toDouble: "$totaltax" } },
                    totalCouponDiscount: { $sum: "$_resolvedCouponDiscount" },
                    totalMembershipDiscount: { $sum: "$_resolvedMemberDiscount" },
                    totalLoyaltyDiscount: { $sum: "$_resolvedLoyaltyDiscount" },
                    totalOrders: { $sum: 1 }
                }
            }
        ]);
        const totalRevenue = kpiAggregation[0]?.totalRevenue || 0;
        const totalSubtotal = kpiAggregation[0]?.totalSubtotal || 0;
        const totalTax = kpiAggregation[0]?.totalTax || 0;
        const totalCouponDiscount = kpiAggregation[0]?.totalCouponDiscount || 0;
        const totalMembershipDiscount = kpiAggregation[0]?.totalMembershipDiscount || 0;
        const totalLoyaltyDiscount = kpiAggregation[0]?.totalLoyaltyDiscount || 0;
        const totalDiscount = totalCouponDiscount + totalMembershipDiscount + totalLoyaltyDiscount;
        const totalOrders = kpiAggregation[0]?.totalOrders || 0;
        const avgOrderValue = totalOrders > 0 ? Number((totalRevenue / totalOrders).toFixed(2)) : 0;
        const summary = {
            totalRevenue: round2(totalRevenue),
            totalSubtotal: round2(totalSubtotal),
            totalTax: round2(totalTax),
            totalCouponDiscount: round2(totalCouponDiscount),
            totalMembershipDiscount: round2(totalMembershipDiscount),
            totalLoyaltyDiscount: round2(totalLoyaltyDiscount),
            totalDiscount: round2(totalDiscount),
            totalOrders,
            avgOrderValue
        };

        const result = await paginateQuery(OrderModel, req.query, {
            baseFilter: matchQuery,
            searchFields: ['orderno', 'customername', 'branchname', 'businessname', 'membership.memberCode', 'coupon.couponcode'],
            defaultSort: { createdAt: -1 },
            projection: {
                orderno: 1,
                customername: 1,
                branchname: 1,
                businessname: 1,
                totalprice: 1,
                totaltax: 1,
                subtotalprice: 1,
                discountAmount: 1,
                coupon: 1,
                membershipDiscountAmount: 1,
                membership: 1,
                loyaltyPointsDiscount: 1,
                loyalty: 1,
                additionalCharges: 1,
                specialDayCharges: 1,
                roundoff: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
                createdAt: 1,
            },
            transform: (order) => {
                const formattedOrderDate = moment.tz(order.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`);
                const fin = resolveOrderFinancialSummary(order);
                return {
                    _id: order._id,
                    orderno: order.orderno,
                    customername: order.customername,
                    branchname: order.branchname,
                    businessname: order.businessname,
                    totalprice: order.totalprice,
                    totaltax: order.totaltax,
                    subtotalprice: order.subtotalprice,
                    discountAmount: fin.couponDiscount,
                    couponDiscount: fin.couponDiscount,
                    membershipDiscountAmount: fin.membershipDiscount,
                    membershipDiscount: fin.membershipDiscount,
                    membershipPlanDiscount: fin.membershipPlanDiscount,
                    membershipAllowanceSavings: fin.membershipAllowanceSavings,
                    loyaltyDiscount: fin.loyaltyDiscount,
                    loyaltyPointsDiscount: fin.loyaltyDiscount,
                    totalDiscount: fin.totalDiscount,
                    netSubtotal: fin.netSubtotal,
                    chargesTotal: fin.chargesTotal,
                    roundoffAmount: fin.roundoffAmount,
                    coupon: order.coupon || null,
                    membership: order.membership || null,
                    loyalty: order.loyalty || null,
                    createdAt: order.createdAt,
                    orderDateFormatted: formattedOrderDate,
                };
            }
        });

        if (result.isPaginated) {
            return res.status(200).json({
                orders: result.data,
                currencyDetails,
                summary,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ orders: result.data, currencyDetails, summary });
    } catch (error) {
        console.log("Error fetching revenue data:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getRevenueData };