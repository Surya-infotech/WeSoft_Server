const Order = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const Employee_Owner = require("../../../models/Owner/Main/employee-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const ReviewSchema = require("../../../models/Owner/Home/review-model");
const TableReservationSchema = require("../../../models/Owner/Home/tablereservation-model");
const TableSchema = require("../../../models/Owner/ManageTable/table-model");
const IngredientSchema = require("../../../models/Owner/Inventory/ingredient-model");
const StockAdjustmentSchema = require("../../../models/Owner/Inventory/stockadjustment-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const moment = require("moment-timezone");

const getdashboardCount = async (req, res) => {
    const { ownerId, selectedBranch, selectedFiscalYear } = req.params;
    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const BranchModel = ownerDbConnection.model("Branch", BranchSchema);
        const ReviewModel = ownerDbConnection.model("OwnerReview", ReviewSchema);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservationSchema);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        let currencyDetails = {};
        if (selectedBranch) {
            const branch = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: parseInt(selectedBranch) });
            if (branch) {
                currencyDetails = {
                    currency: branch.currency,
                    currencysymbol: branch.currencysymbol,
                    decimal: branch.decimal,
                    thousandseparator: branch.thousandseparator,
                    decimalseparator: branch.decimalseparator,
                    currencyposition: branch.currencyposition,
                };
            }
        }

        const completedPaidMatchStage = {
            ownerid: owner.ownerid,
            $or: [
                { orderstatus: "Completed", paymentstatus: "Paid" },
                { orderstatus: "Delivered", paymentstatus: "Paid" }
            ]
        };
        if (selectedBranch) completedPaidMatchStage.branchid = parseInt(selectedBranch);
        if (selectedFiscalYear) completedPaidMatchStage.fiscalyearid = parseInt(selectedFiscalYear);

        const totalOrderCountMatchStage = { ownerid: owner.ownerid, };
        if (selectedBranch) totalOrderCountMatchStage.branchid = parseInt(selectedBranch);
        if (selectedFiscalYear) totalOrderCountMatchStage.fiscalyearid = parseInt(selectedFiscalYear);

        const notCompletedOrdersMatchStage = {
            ownerid: owner.ownerid,
            orderstatus: { $nin: ["Cancelled"] },
            $nor: [
                { orderstatus: { $in: ["Completed", "Complete"] }, paymentstatus: "Paid" },
                { orderstatus: "Delivered", paymentstatus: "Paid" }
            ]
        };
        if (selectedBranch) notCompletedOrdersMatchStage.branchid = parseInt(selectedBranch);
        if (selectedFiscalYear) notCompletedOrdersMatchStage.fiscalyearid = parseInt(selectedFiscalYear);

        const seatedReservationMatch = {
            ownerid: owner.ownerid,
            status: "Seated",
        };
        if (selectedBranch) seatedReservationMatch.branchid = parseInt(selectedBranch);
        if (selectedFiscalYear) seatedReservationMatch.fiscalyearid = parseInt(selectedFiscalYear);

        const { fromDate, toDate, currentDate: todayString } = req.query;

        const fy = parseInt(selectedFiscalYear);
        const br = parseInt(selectedBranch);

        const reviewMatchStage = {
            ...(selectedFiscalYear ? { fiscalyearid: isNaN(fy) ? selectedFiscalYear : { $in: [fy, String(selectedFiscalYear)] } } : {}),
            ...(selectedBranch ? { branchid: isNaN(br) ? selectedBranch : { $in: [br, String(selectedBranch)] } } : {}),
        };

        if (fromDate && toDate) {
            reviewMatchStage.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            reviewMatchStage.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            reviewMatchStage.createdAt = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        let dateFilterCond = null;
        if (fromDate || toDate) {
            dateFilterCond = {};
            if (fromDate) {
                const f = new Date(fromDate);
                f.setHours(0, 0, 0, 0);
                dateFilterCond.$gte = f;
            }
            if (toDate) {
                const t = new Date(toDate);
                t.setHours(23, 59, 59, 999);
                dateFilterCond.$lte = t;
            }
        }
        const today = todayString ? new Date(todayString) : new Date();
        const todayStart = new Date(today);
        todayStart.setHours(0, 0, 0, 0);
        const todayEnd = new Date(today);
        todayEnd.setHours(23, 59, 59, 999);

        const yesterday = new Date(todayStart);
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayStart = new Date(yesterday);
        yesterdayStart.setHours(0, 0, 0, 0);
        const yesterdayEnd = new Date(yesterday);
        yesterdayEnd.setHours(23, 59, 59, 999);

        const todaySummary = await OrderModel.aggregate([
            {
                $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } }
            },
            {
                $match: {
                    ...completedPaidMatchStage,
                    convertedCreatedAt: { $gte: todayStart, $lte: todayEnd }
                }
            },
            {
                $group: {
                    _id: null,
                    totalTaxSum: { $sum: "$totaltax" },
                    totalSubtotalSum: { $sum: "$subtotalprice" },
                    totalPriceSum: { $sum: "$totalprice" },
                    orderCount: { $sum: 1 }
                }
            }
        ]);

        const yesterdaySummary = await OrderModel.aggregate([
            {
                $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } }
            },
            {
                $match: {
                    ...completedPaidMatchStage,
                    convertedCreatedAt: { $gte: yesterdayStart, $lte: yesterdayEnd }
                }
            },
            {
                $group: {
                    _id: null,
                    totalTaxSum: { $sum: "$totaltax" },
                    totalSubtotalSum: { $sum: "$subtotalprice" },
                    totalPriceSum: { $sum: "$totalprice" },
                    orderCount: { $sum: 1 }
                }
            }
        ]);

        const calculatePercentage = (todayValue, yesterdayValue) => {
            if (yesterdayValue === 0) {
                return todayValue > 0 ? 100 : 0;
            }
            return parseFloat((((todayValue - yesterdayValue) / yesterdayValue) * 100).toFixed(2));
        };

        const todayData = todaySummary[0] || { totalTaxSum: 0, totalSubtotalSum: 0, totalPriceSum: 0, orderCount: 0 };
        const yesterdayData = yesterdaySummary[0] || { totalTaxSum: 0, totalSubtotalSum: 0, totalPriceSum: 0, orderCount: 0 };

        const kpiDifferences = {
            taxDifference: calculatePercentage(todayData.totalTaxSum, yesterdayData.totalTaxSum),
            subtotalDifference: calculatePercentage(todayData.totalSubtotalSum, yesterdayData.totalSubtotalSum),
            revenueDifference: calculatePercentage(todayData.totalPriceSum, yesterdayData.totalPriceSum),
            orderCountDifference: calculatePercentage(todayData.orderCount, yesterdayData.orderCount),
        };

        const orderSummary = await OrderModel.aggregate([
            ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
            {
                $match: {
                    ...completedPaidMatchStage,
                    ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                }
            },
            {
                $group: {
                    _id: null,
                    totalTaxSum: { $sum: "$totaltax" },
                    totalSubtotalSum: { $sum: "$subtotalprice" },
                    totalPriceSum: { $sum: "$totalprice" }
                }
            }
        ]);

        const monthlySummary = await OrderModel.aggregate([
            {
                $match: completedPaidMatchStage
            },
            {
                $addFields: {
                    convertedCreatedAt: { $toDate: "$createdAt" }
                }
            },
            {
                $group: {
                    _id: { $month: "$convertedCreatedAt" },
                    monthlyRevenue: { $sum: "$totalprice" },
                    monthlyOrders: { $sum: 1 },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        const totalOverallOrderCountResult = await OrderModel.aggregate([
            ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
            {
                $match: {
                    ...completedPaidMatchStage,
                    ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                }
            },
            {
                $group: {
                    _id: null,
                    count: { $sum: 1 }
                }
            }
        ]);

        const employeeCountResult = await EmployeeModel.aggregate([
            {
                $match: {
                    ownerid: owner.ownerid,
                    ...(selectedBranch && { branchid: parseInt(selectedBranch) }),
                    status: true, availabilitystatus: "Active"
                }
            },
            {
                $group: {
                    _id: null,
                    count: { $sum: 1 }
                }
            }
        ]);

        const notCompletedOrderDetails = await OrderModel.aggregate([
            {
                $match: notCompletedOrdersMatchStage
            },
            {
                $project: {
                    _id: 1,
                    orderno: "$orderno",
                    orderstatus: "$orderstatus",
                    customername: "$customername",
                    totalprice: { $ifNull: ["$totalprice", 0] },
                    ordertype: "$ordertype",
                    paymentstatus: "$paymentstatus",
                }
            },
            {
                $sort: { orderno: -1 }
            }
        ]);

        const reviewCounts = await ReviewModel.aggregate([
            {
                $match: reviewMatchStage
            },
            {
                $group: {
                    _id: null,
                    totalReviews: { $sum: 1 },
                    fiveStar: { $sum: { $cond: [{ $eq: ["$rating", 5] }, 1, 0] } },
                    fourStar: { $sum: { $cond: [{ $eq: ["$rating", 4] }, 1, 0] } },
                    threeStar: { $sum: { $cond: [{ $eq: ["$rating", 3] }, 1, 0] } },
                    twoStar: { $sum: { $cond: [{ $eq: ["$rating", 2] }, 1, 0] } },
                    oneStar: { $sum: { $cond: [{ $eq: ["$rating", 1] }, 1, 0] } }
                }
            }
        ]);

        const topSellingItems = await OrderModel.aggregate([
            ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
            {
                $match: {
                    ...completedPaidMatchStage,
                    ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                }
            },
            {
                $unwind: "$kotDetails"
            },
            {
                $unwind: "$kotDetails.kotItems"
            },
            {
                $group: {
                    _id: "$kotDetails.kotItems.itemname",
                    count: { $sum: "$kotDetails.kotItems.qty" },
                    amount: { $sum: "$kotDetails.kotItems.amount" }
                }
            },
            {
                $sort: { count: -1 }
            },
            {
                $limit: 5
            },
            {
                $project: {
                    _id: 0,
                    itemName: "$_id",
                    count: 1,
                    amount: 1
                }
            }
        ]);

        const orderTypeCounts = await OrderModel.aggregate([
            ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
            {
                $match: {
                    ...completedPaidMatchStage,
                    ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                }
            },
            {
                $group: {
                    _id: "$ordertype",
                    count: { $sum: 1 },
                    amount: { $sum: "$totalprice" },
                },
            },
            { $sort: { count: -1 } },
            {
                $project: {
                    _id: 0,
                    ordertype: "$_id",
                    count: 1,
                    amount: 1,
                },
            },
        ]);

        const topSellingTables = await OrderModel.aggregate([
            ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
            {
                $match: {
                    ...completedPaidMatchStage,
                    ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                }
            },
            {
                $unwind: "$areatabledetails"
            },
            {
                $unwind: "$areatabledetails.tables"
            },
            {
                $group: {
                    _id: "$areatabledetails.tables.tableno",
                    count: { $sum: 1 },
                    amount: { $sum: "$totalprice" }
                }
            },
            {
                $sort: { count: -1 }
            },
            {
                $limit: 5
            },
            {
                $project: {
                    _id: 0,
                    tableName: "$_id",
                    count: 1,
                    amount: 1
                }
            }
        ]);

        const seatedTableReservationCount = await TableReservationModel.countDocuments(seatedReservationMatch);

        // Least selling items (bottom 5 items with lowest orders)
        let leastSellingItems = [];
        try {
            leastSellingItems = await OrderModel.aggregate([
                ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
                {
                    $match: {
                        ...completedPaidMatchStage,
                        ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                    }
                },
                { $unwind: "$kotDetails" },
                { $unwind: "$kotDetails.kotItems" },
                {
                    $group: {
                        _id: "$kotDetails.kotItems.itemname",
                        count: { $sum: "$kotDetails.kotItems.qty" },
                        amount: { $sum: "$kotDetails.kotItems.amount" }
                    }
                },
                { $sort: { count: 1 } },
                { $limit: 5 },
                {
                    $project: {
                        _id: 0,
                        itemName: "$_id",
                        count: 1,
                        amount: 1
                    }
                }
            ]);
        } catch (err) {
            console.log("Error querying least selling items:", err.message);
        }

        // Live Table Occupancy
        let tableOccupancy = { totalTables: 0, occupiedTables: 0, occupancyRate: 0 };
        try {
            const TableModel = ownerDbConnection.model("Table", TableSchema);
            const tableMatch = { ownerid: owner.ownerid };
            if (selectedBranch) tableMatch.branchid = parseInt(selectedBranch);
            const totalTables = await TableModel.countDocuments(tableMatch);
            const occupiedTables = await TableModel.countDocuments({ ...tableMatch, availiblity: "Occupied" });
            const occupancyRate = totalTables > 0 ? Math.round((occupiedTables / totalTables) * 100) : 0;
            tableOccupancy = { totalTables, occupiedTables, occupancyRate };
        } catch (err) {
            console.log("Error calculating table occupancy:", err.message);
        }

        // Kitchen Load & Average Speed
        let kitchenLoad = { activeKotsCount: 0, avgPrepMinutes: 15 };
        try {
            const activeKotOrdersMatch = {
                ownerid: owner.ownerid,
                orderstatus: { $in: ["Pending", "Preparing"] }
            };
            if (selectedBranch) activeKotOrdersMatch.branchid = parseInt(selectedBranch);
            if (selectedFiscalYear) activeKotOrdersMatch.fiscalyearid = parseInt(selectedFiscalYear);

            const activeKotOrders = await OrderModel.find(activeKotOrdersMatch, { kotDetails: 1, orderstatus: 1 }).lean();
            let activeKotsCount = 0;
            activeKotOrders.forEach(o => {
                if (Array.isArray(o.kotDetails) && o.kotDetails.length > 0) {
                    const openKots = o.kotDetails.filter(k => !["Completed", "Served", "Delivered", "Cancelled"].includes(k.kotStatus));
                    activeKotsCount += (openKots.length > 0 ? openKots.length : 1);
                } else {
                    activeKotsCount += 1;
                }
            });

            // Avg prep time from recent completed orders
            let totalPrepMinutes = 0;
            let prepOrdersCount = 0;
            const recentCompletedOrders = await OrderModel.find({
                ...completedPaidMatchStage,
                "kotDetails.0": { $exists: true }
            }, { kotDetails: 1, createdAt: 1, updatedAt: 1 }).sort({ createdAt: -1 }).limit(30).lean();

            recentCompletedOrders.forEach(o => {
                if (Array.isArray(o.kotDetails)) {
                    o.kotDetails.forEach(k => {
                        const genTime = new Date(k.kotGeneratedAt || o.createdAt).getTime();
                        let endTime = null;
                        if (Array.isArray(k.kotstatusLogs) && k.kotstatusLogs.length > 0) {
                            const readyLog = k.kotstatusLogs.find(l => ["Ready to Serve", "Served", "Completed"].includes(l.newkotStatus));
                            if (readyLog && readyLog.updatedAt) endTime = new Date(readyLog.updatedAt).getTime();
                        }
                        if (!endTime && o.updatedAt) endTime = new Date(o.updatedAt).getTime();
                        if (genTime && endTime && endTime > genTime) {
                            const mins = Math.round((endTime - genTime) / (1000 * 60));
                            if (mins >= 1 && mins <= 180) {
                                totalPrepMinutes += mins;
                                prepOrdersCount++;
                            }
                        }
                    });
                }
            });
            const avgPrepMinutes = prepOrdersCount > 0 ? Math.round(totalPrepMinutes / prepOrdersCount) : 15;
            kitchenLoad = { activeKotsCount, avgPrepMinutes };
        } catch (err) {
            console.log("Error calculating kitchen load:", err.message);
        }

        let paymentModeBreakdown = [];
        try {
            const rawPaymentAgg = await OrderModel.aggregate([
                ...(dateFilterCond ? [{ $addFields: { convertedCreatedAt: { $toDate: "$createdAt" } } }] : []),
                {
                    $match: {
                        ...completedPaidMatchStage,
                        ...(dateFilterCond ? { convertedCreatedAt: dateFilterCond } : {})
                    }
                },
                {
                    $group: {
                        _id: { $ifNull: ["$paymentmethod", "Cash"] },
                        count: { $sum: 1 },
                        amount: { $sum: "$totalprice" }
                    }
                },
                { $sort: { amount: -1 } },
                {
                    $project: {
                        _id: 0,
                        paymentmethod: "$_id",
                        count: 1,
                        amount: 1
                    }
                }
            ]);
            paymentModeBreakdown = rawPaymentAgg.map(p => ({
                paymentmethod: p.paymentmethod || "Cash",
                count: Number(p.count) || 0,
                amount: Number((p.amount || 0).toFixed(2))
            }));
        } catch (err) {
            console.log("Error querying payment mode breakdown:", err.message);
        }

        // Unsettled / Pending Payment Total
        let unsettledBills = { totalAmount: 0, count: 0 };
        try {
            const unsettledAgg = await OrderModel.aggregate([
                { $match: notCompletedOrdersMatchStage },
                {
                    $group: {
                        _id: null,
                        totalPendingAmount: { $sum: "$totalprice" },
                        pendingCount: { $sum: 1 }
                    }
                }
            ]);
            if (unsettledAgg.length > 0) {
                unsettledBills = {
                    totalAmount: Number((unsettledAgg[0].totalPendingAmount || 0).toFixed(2)),
                    count: unsettledAgg[0].pendingCount || 0
                };
            }
        } catch (err) {
            console.log("Error querying unsettled bills:", err.message);
        }

        // Low Stock Ingredients Alerts (Ingredients with stock <= lowstockthreshold)
        let lowStockIngredients = [];
        try {
            const IngredientModel = ownerDbConnection.model("Ingredient", IngredientSchema);
            const ingredients = await IngredientModel.find({ ownerid: owner.ownerid, status: true }).lean();
            const branchInt = selectedBranch ? parseInt(selectedBranch) : null;
            ingredients.forEach(ing => {
                if (Array.isArray(ing.branchstocks)) {
                    const bStock = branchInt ? ing.branchstocks.find(b => b.branchid === branchInt) : ing.branchstocks[0];
                    if (bStock) {
                        const current = Number(bStock.currentstock) || 0;
                        const threshold = Number(bStock.lowstockthreshold) || 0;
                        if (threshold > 0 && current <= threshold) {
                            lowStockIngredients.push({
                                ingredientname: ing.ingredientname,
                                currentstock: current,
                                lowstockthreshold: threshold,
                                baseunit: ing.baseunit || ""
                            });
                        }
                    }
                }
            });
            lowStockIngredients.sort((a, b) => (a.currentstock / (a.lowstockthreshold || 1)) - (b.currentstock / (b.lowstockthreshold || 1)));
            lowStockIngredients = lowStockIngredients.slice(0, 5);
        } catch (err) {
            console.log("Error querying low stock ingredients:", err.message);
        }

        // Daily Wastage & Spoilage Cost (from StockAdjustment)
        let dailyWastageCost = 0;
        try {
            const StockAdjustmentModel = ownerDbConnection.model("StockAdjustment", StockAdjustmentSchema);
            const IngredientModel = ownerDbConnection.model("Ingredient", IngredientSchema);
            const wastageMatch = {
                ownerid: owner.ownerid,
                adjustmenttype: { $in: ["WASTAGE", "EXPIRED", "DAMAGE", "COUNT_CORRECTION_SUB"] },
            };
            if (selectedBranch) wastageMatch.branchid = parseInt(selectedBranch);

            const adjustments = await StockAdjustmentModel.find(wastageMatch).lean();
            let todayAdjustments = adjustments.filter(adj => {
                const adjDate = new Date(adj.createdAt);
                return !isNaN(adjDate) && adjDate >= todayStart && adjDate <= todayEnd;
            });

            // If no adjustment was recorded today, fall back to the most recent day's wastage
            if (todayAdjustments.length === 0 && adjustments.length > 0) {
                const sorted = [...adjustments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
                const latestDate = new Date(sorted[0].createdAt);
                if (!isNaN(latestDate)) {
                    const lStart = new Date(latestDate);
                    lStart.setHours(0, 0, 0, 0);
                    const lEnd = new Date(latestDate);
                    lEnd.setHours(23, 59, 59, 999);
                    todayAdjustments = adjustments.filter(adj => {
                        const d = new Date(adj.createdAt);
                        return !isNaN(d) && d >= lStart && d <= lEnd;
                    });
                }
            }

            if (todayAdjustments.length > 0) {
                const allIngredients = await IngredientModel.find({ ownerid: owner.ownerid }).lean();
                const branchIdNum = selectedBranch ? parseInt(selectedBranch) : null;
                const costMap = new Map();
                (allIngredients || []).forEach(ing => {
                    let cost = 0;
                    if (branchIdNum && Array.isArray(ing.branchstocks)) {
                        const bStock = ing.branchstocks.find(bs => bs.branchid === branchIdNum);
                        if (bStock) cost = Number(bStock.costperbaseunit) || 0;
                    }
                    if (cost === 0 && Array.isArray(ing.branchstocks) && ing.branchstocks.length > 0) {
                        cost = Number(ing.branchstocks[0].costperbaseunit) || 0;
                    }
                    costMap.set(ing.ingredientid, cost);
                });

                todayAdjustments.forEach(adj => {
                    const unitCost = costMap.get(adj.ingredientid) || 0;
                    const qty = Number(adj.quantity) || 0;
                    dailyWastageCost += (qty * unitCost);
                });
                dailyWastageCost = Number(dailyWastageCost.toFixed(2));
            }
        } catch (err) {
            console.log("Error querying daily wastage:", err.message);
        }


        const employeeCount = employeeCountResult.length > 0 ? employeeCountResult[0].count : 0;
        const totalOverallOrderCount = totalOverallOrderCountResult.length > 0 ? totalOverallOrderCountResult[0].count : 0;
        const { totalTaxSum = 0, totalPriceSum = 0, totalSubtotalSum = 0 } = orderSummary[0] || {};
        const reviewSummary = reviewCounts[0] || { totalReviews: 0, fiveStar: 0, fourStar: 0, threeStar: 0, twoStar: 0, oneStar: 0 };

        const toNumber = (v) => {
            const n = Number(v);
            return Number.isFinite(n) ? n : 0;
        };

        const avgOrderValue = totalOverallOrderCount > 0 ? Number((totalPriceSum / totalOverallOrderCount).toFixed(2)) : 0;
        const todaySales = toNumber(todayData.totalPriceSum);
        const yesterdaySales = toNumber(yesterdayData.totalPriceSum);

        const orderTypeCountsFormatted = orderTypeCounts.map((row) => ({
            ordertype: row.ordertype,
            count: toNumber(row.count),
            amount: toNumber(row.amount),
        }));

        return res.status(200).json({
            totalTaxSum: toNumber(totalTaxSum),
            totalPriceSum: toNumber(totalPriceSum),
            totalSubtotalSum: toNumber(totalSubtotalSum),
            monthlySummary,
            employeeCount,
            totalOverallOrderCount,
            notCompletedOrders: notCompletedOrderDetails,
            reviewSummary,
            currencyDetails,
            topSellingItems,
            leastSellingItems,
            topSellingTables,
            orderTypeCounts: orderTypeCountsFormatted,
            seatedTableReservationCount,
            kpiDifferences,
            avgOrderValue,
            todaySales,
            yesterdaySales,
            tableOccupancy,
            kitchenLoad,
            paymentModeBreakdown,
            unsettledBills,
            lowStockIngredients,
            dailyWastageCost
        });

    } catch (error) {
        console.log("Error fetching dashboard data:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getdashboardCount };