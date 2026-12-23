const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { resolveOrderFinancialSummary } = require("../../../../utils/orderDiscountSummary");
const moment = require("moment-timezone");

const getOrderCancellationReport = async (req, res) => {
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
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        const baseMatch = {
            fiscalyearid: parseInt(selectedFiscalYear, 10),
            branchid: parseInt(selectedBranch, 10),
        };

        // Date filter using timezone like Revenue Report
        if (fromDate && toDate) {
            baseMatch.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf('day').toISOString(),
            };
        } else if (fromDate) {
            baseMatch.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString() };
        } else if (toDate) {
            baseMatch.createdAt = { $lte: moment.tz(toDate, timeZone).endOf('day').toISOString() };
        }

        // Fetch all orders for this period to compute cancellation rate
        const allOrders = await OrderModel.find(baseMatch, {
            orderno: 1,
            orderstatus: 1,
            paymentstatus: 1,
            paymentmethod: 1,
            ordertype: 1,
            subtotalprice: 1,
            totalprice: 1,
            discountAmount: 1,
            coupon: 1,
            membershipDiscountAmount: 1,
            membership: 1,
            loyaltyPointsDiscount: 1,
            loyalty: 1,
            customername: 1,
            employeename: 1,
            cancelreason: 1,
            cancelledby: 1,
            cancelledat: 1,
            createdAt: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
            "kotDetails.kotItems": 1,
        }).lean();

        let currencyDetails = {};
        if (allOrders.length > 0) {
            const first = allOrders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || "$",
                currencyposition: first.currencyposition || "left",
                decimal: first.decimal ?? 2,
                thousandseparator: first.thousandseparator || ",",
                decimalseparator: first.decimalseparator || ".",
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch, 10) }).lean();
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        const totalOrdersCount = allOrders.length;
        const cancelledOrders = allOrders.filter(o => o.orderstatus === "Cancelled");
        const completedOrders = allOrders.filter(o => o.orderstatus === "Completed" || o.orderstatus === "Delivered");

        let totalLostRevenue = 0;
        let totalRefundedAmount = 0;
        let totalVoidedAmount = 0;

        const reasonMap = {};
        const actorMap = {};
        const orderTypeMap = {};

        let cancelledList = cancelledOrders.map(order => {
            const amount = Number(order.totalprice) || 0;
            totalLostRevenue += amount;

            const isRefunded = order.paymentstatus === "Refunded" || order.paymentstatus === "Paid";
            if (isRefunded) {
                totalRefundedAmount += amount;
            } else {
                totalVoidedAmount += amount;
            }

            const rawReason = (order.cancelreason || "Not Specified").trim();
            reasonMap[rawReason] = (reasonMap[rawReason] || 0) + 1;

            const rawActor = (order.cancelledby || "Management").trim();
            actorMap[rawActor] = (actorMap[rawActor] || 0) + 1;

            const rawType = (order.ordertype || "Other").trim();
            orderTypeMap[rawType] = (orderTypeMap[rawType] || 0) + 1;

            let itemsCount = 0;
            if (Array.isArray(order.kotDetails)) {
                order.kotDetails.forEach(kot => {
                    itemsCount += (kot.kotItems || []).length;
                });
            }

            const orderDateFormatted = moment.tz(order.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`);
            const cancelledAtFormatted = order.cancelledat
                ? moment.tz(order.cancelledat, timeZone).format(`${dateFormat} ${timeFormat}`)
                : orderDateFormatted;

            const fin = resolveOrderFinancialSummary(order);

            return {
                _id: order._id,
                orderno: order.orderno,
                customername: order.customername || "Walk-in Customer",
                employeename: order.employeename || "-",
                ordertype: order.ordertype || "-",
                itemsCount: itemsCount || 1,
                totalprice: amount,
                membershipDiscount: fin.membershipDiscount,
                membershipPlanDiscount: fin.membershipPlanDiscount,
                membershipAllowanceSavings: fin.membershipAllowanceSavings,
                couponDiscount: fin.couponDiscount,
                loyaltyDiscount: fin.loyaltyDiscount,
                totalDiscount: fin.totalDiscount,
                membership: order.membership || null,
                coupon: order.coupon || null,
                loyalty: order.loyalty || null,
                paymentstatus: isRefunded ? "Refunded" : "Void",
                cancelreason: rawReason,
                cancelledby: rawActor,
                cancelledat: cancelledAtFormatted,
                orderdate: orderDateFormatted,
                rawDate: order.cancelledat ? new Date(order.cancelledat).getTime() : new Date(order.createdAt).getTime(),
            };
        });

        cancelledList.sort((a, b) => b.rawDate - a.rawDate);

        const cancellationRate = totalOrdersCount > 0
            ? Number(((cancelledOrders.length / totalOrdersCount) * 100).toFixed(1))
            : 0;

        const reasonBreakdown = Object.entries(reasonMap).map(([reason, count]) => ({
            reason,
            count,
            percentage: cancelledOrders.length > 0 ? Number(((count / cancelledOrders.length) * 100).toFixed(1)) : 0,
        })).sort((a, b) => b.count - a.count);

        const actorBreakdown = Object.entries(actorMap).map(([actor, count]) => ({
            actor,
            count,
            percentage: cancelledOrders.length > 0 ? Number(((count / cancelledOrders.length) * 100).toFixed(1)) : 0,
        })).sort((a, b) => b.count - a.count);

        const orderTypeBreakdown = Object.entries(orderTypeMap).map(([ordertype, count]) => ({
            ordertype,
            count,
            percentage: cancelledOrders.length > 0 ? Number(((count / cancelledOrders.length) * 100).toFixed(1)) : 0,
        })).sort((a, b) => b.count - a.count);

        const kpisObj = {
            totalOrders: totalOrdersCount,
            cancelledCount: cancelledOrders.length,
            completedCount: completedOrders.length,
            cancellationRate,
            totalLostRevenue: Number(totalLostRevenue.toFixed(2)),
            totalRefundedAmount: Number(totalRefundedAmount.toFixed(2)),
            totalVoidedAmount: Number(totalVoidedAmount.toFixed(2)),
        };

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            cancelledList = cancelledList.filter(o =>
                (o.orderno && String(o.orderno).toLowerCase().includes(q)) ||
                (o.customername && o.customername.toLowerCase().includes(q)) ||
                (o.employeename && o.employeename.toLowerCase().includes(q)) ||
                (o.cancelreason && o.cancelreason.toLowerCase().includes(q)) ||
                (o.cancelledby && o.cancelledby.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            cancelledList.sort((a, b) => {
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
            const totalRecords = cancelledList.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = cancelledList.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                kpis: kpisObj,
                reasonBreakdown,
                actorBreakdown,
                orderTypeBreakdown,
                cancelledOrders: paged,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            kpis: kpisObj,
            reasonBreakdown,
            actorBreakdown,
            orderTypeBreakdown,
            cancelledOrders: cancelledList,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getOrderCancellationReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getOrderCancellationReport
};