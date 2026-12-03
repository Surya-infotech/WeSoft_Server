const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getDriverPerformanceReport = async (req, res) => {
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

        const matchQuery = {
            ordertype: "Delivery",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch),
        };

        if (fromDate && toDate) {
            matchQuery.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            matchQuery.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            matchQuery.createdAt = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        const orders = await OrderModel.find(matchQuery).lean();

        let currencyDetails = {};
        if (orders.length > 0) {
            const first = orders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || "$",
                currencyposition: first.currencyposition || "left",
                decimal: first.decimal ?? 2,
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

        const driverMap = {};
        let totalTransitMinutes = 0;
        let completedDeliveriesCount = 0;
        let onTimeDeliveriesCount = 0;
        const TARGET_DELIVERY_MINS = 45; // benchmark threshold for on-time delivery

        const deliveryOrdersList = [];

        orders.forEach((order) => {
            const driverId = order.assignedDriverId || 0;
            const driverName = (order.assignedDriverName || "Unassigned").trim();
            const driverKey = driverId ? `id_${driverId}` : `name_${driverName}`;

            if (!driverMap[driverKey]) {
                driverMap[driverKey] = {
                    driverId,
                    driverName,
                    totalAssigned: 0,
                    deliveredCount: 0,
                    cancelledCount: 0,
                    pendingCount: 0,
                    totalDeliveryRevenue: 0,
                    totalTransitMinutes: 0,
                    completedWithDurationCount: 0,
                    onTimeCount: 0,
                };
            }

            const driver = driverMap[driverKey];
            driver.totalAssigned += 1;

            const isDelivered = order.orderstatus === "Completed" || order.orderstatus === "Delivered";
            const isCancelled = order.orderstatus === "Cancelled";

            // Calculate transit time
            let transitMins = null;
            const assignedTime = order.driverAssignedAt || order.createdAt;

            if (isDelivered) {
                driver.deliveredCount += 1;
                driver.totalDeliveryRevenue += Number(order.totalprice) || 0;

                // Find completion log or fallback to updatedAt
                let completionTime = order.updatedAt;
                if (order.statusLogs && order.statusLogs.length > 0) {
                    const deliveredLog = order.statusLogs.find(
                        (l) => l.newStatus === "Delivered" || l.newStatus === "Completed"
                    );
                    if (deliveredLog && deliveredLog.updatedAt) {
                        completionTime = deliveredLog.updatedAt;
                    }
                }

                if (assignedTime && completionTime) {
                    const diffMins = Math.round(moment(completionTime).diff(moment(assignedTime), "minutes", true));
                    if (!isNaN(diffMins) && diffMins >= 0 && diffMins < 600) {
                        transitMins = diffMins;
                        driver.totalTransitMinutes += diffMins;
                        driver.completedWithDurationCount += 1;
                        totalTransitMinutes += diffMins;
                        completedDeliveriesCount += 1;

                        if (diffMins <= TARGET_DELIVERY_MINS) {
                            driver.onTimeCount += 1;
                            onTimeDeliveriesCount += 1;
                        }
                    }
                }
            } else if (isCancelled) {
                driver.cancelledCount += 1;
            } else {
                driver.pendingCount += 1;
            }

            const orderDate = order.createdAt
                ? moment.tz(order.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "-";

            deliveryOrdersList.push({
                _id: order._id,
                orderno: order.orderno,
                driverName,
                customername: order.customername || "Walk-In",
                address: order.locationdetails?.address || order.locationdetails?.city || "—",
                orderstatus: order.orderstatus,
                paymentstatus: order.paymentstatus,
                totalprice: Number(order.totalprice) || 0,
                transitMinutes: transitMins !== null ? `${transitMins} mins` : "—",
                orderDate,
                rawDate: order.createdAt,
            });
        });

        // Compute Driver table rows
        const driverPerformanceList = Object.values(driverMap).map((d) => {
            const avgTransit =
                d.completedWithDurationCount > 0
                    ? Math.round(d.totalTransitMinutes / d.completedWithDurationCount)
                    : 0;
            const completionRate =
                d.totalAssigned > 0 ? Number(((d.deliveredCount / d.totalAssigned) * 100).toFixed(1)) : 0;
            const onTimeRate =
                d.deliveredCount > 0 ? Number(((d.onTimeCount / d.deliveredCount) * 100).toFixed(1)) : 0;

            return {
                driverId: d.driverId,
                driverName: d.driverName,
                totalAssigned: d.totalAssigned,
                deliveredCount: d.deliveredCount,
                cancelledCount: d.cancelledCount,
                pendingCount: d.pendingCount,
                completionRate,
                onTimeRate,
                avgTransitMinutes: avgTransit,
                totalRevenue: Number(d.totalDeliveryRevenue.toFixed(2)),
            };
        }).sort((a, b) => b.deliveredCount - a.deliveredCount);

        const totalOrders = orders.length;
        const totalDelivered = driverPerformanceList.reduce((sum, d) => sum + d.deliveredCount, 0);
        const overallCompletionRate =
            totalOrders > 0 ? Number(((totalDelivered / totalOrders) * 100).toFixed(1)) : 0;
        const fleetAvgTransit =
            completedDeliveriesCount > 0 ? Math.round(totalTransitMinutes / completedDeliveriesCount) : 0;
        const overallOnTimeRate =
            completedDeliveriesCount > 0
                ? Number(((onTimeDeliveriesCount / completedDeliveriesCount) * 100).toFixed(1))
                : 0;

        let sortedOrders = deliveryOrdersList.sort((a, b) => new Date(b.rawDate) - new Date(a.rawDate));
        let sortedDrivers = [...driverPerformanceList];

        const { search, sortBy, order, page, limit, all, activeTab = 'drivers' } = req.query;

        if (activeTab === 'orders') {
            if (search && search.trim()) {
                const q = search.trim().toLowerCase();
                sortedOrders = sortedOrders.filter(
                    (o) =>
                        String(o.orderno).toLowerCase().includes(q) ||
                        (o.driverName && o.driverName.toLowerCase().includes(q)) ||
                        (o.customername && o.customername.toLowerCase().includes(q)) ||
                        (o.address && o.address.toLowerCase().includes(q))
                );
            }
            if (sortBy) {
                const isAsc = order === "asc";
                sortedOrders.sort((a, b) => {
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
        } else {
            if (search && search.trim()) {
                const q = search.trim().toLowerCase();
                sortedDrivers = sortedDrivers.filter((d) => d.driverName && d.driverName.toLowerCase().includes(q));
            }
            if (sortBy) {
                const isAsc = order === "asc";
                sortedDrivers.sort((a, b) => {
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
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const activeDataset = activeTab === 'orders' ? sortedOrders : sortedDrivers;
            const totalRecords = activeDataset.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = activeDataset.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                driverPerformance: activeTab === 'orders' ? sortedDrivers : sliced,
                deliveryOrders: activeTab === 'orders' ? sliced : sortedOrders,
                kpis: {
                    totalDeliveryOrders: totalOrders,
                    totalDelivered,
                    activeDriversCount: driverPerformanceList.filter((d) => d.driverName !== "Unassigned").length,
                    fleetAvgTransitMinutes: fleetAvgTransit,
                    overallCompletionRate,
                    overallOnTimeRate,
                },
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            driverPerformance: sortedDrivers,
            deliveryOrders: sortedOrders,
            kpis: {
                totalDeliveryOrders: totalOrders,
                totalDelivered,
                activeDriversCount: driverPerformanceList.filter((d) => d.driverName !== "Unassigned").length,
                fleetAvgTransitMinutes: fleetAvgTransit,
                overallCompletionRate,
                overallOnTimeRate,
            },
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getDriverPerformanceReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getDriverPerformanceReport };
