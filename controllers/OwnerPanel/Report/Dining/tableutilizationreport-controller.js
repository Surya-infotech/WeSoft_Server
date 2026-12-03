const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const formatHourLabel = (h) => {
    if (h === 0) return "12 AM";
    if (h < 12) return `${h} AM`;
    if (h === 12) return "12 PM";
    return `${h - 12} PM`;
};

const getTableUtilizationReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        if (!selectedFiscalYear || !selectedBranch) {
            return res.status(400).json({ message: "selectedFiscalYear and selectedBranch are required" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne(owner.ownerid ? { ownerid: owner.ownerid } : {}).lean();
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear) || 0,
            ordertype: { $regex: /^dine/i },
            branchid: parseInt(selectedBranch) || 0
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

        const orders = await OrderModel.find(
            matchQuery,
            {
                totalprice: 1,
                subtotalprice: 1,
                totaltax: 1,
                areatabledetails: 1,
                createdAt: 1,
                updatedAt: 1,
                statusLogs: 1,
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

        // Get all tables in this branch to show complete floor status
        const tableFilter = {
            branchid: parseInt(selectedBranch) || 0
        };
        if (owner.ownerid) {
            tableFilter.ownerid = owner.ownerid;
        }
        const existingTables = await TableModel.find(tableFilter).lean();

        // Calculate active days in the dataset to compute turns per day
        const uniqueDates = new Set();
        orders.forEach((o) => {
            if (o.createdAt) {
                uniqueDates.add(moment.tz(o.createdAt, timeZone).format("YYYY-MM-DD"));
            }
        });
        const operatingDaysCount = Math.max(uniqueDates.size, 1);

        const tableMap = {};
        existingTables.forEach((tbl) => {
            const key = `${tbl.areaid}_${tbl.tableno}`;
            tableMap[key] = {
                tableid: tbl.tableid,
                tableno: tbl.tableno,
                areaid: tbl.areaid,
                areaname: tbl.areaname || "Main Floor",
                capacity: tbl.capacity || 4,
                totalOrders: 0,
                totalRevenue: 0,
                totalDwellMinutes: 0,
                dwellOrderCount: 0,
                averageOrderValue: 0,
                percentage: 0,
            };
        });

        // Setup 7-Day (Mon=0..Sun=6) x 24-Hour matrix for peak occupancy heatmap
        const daysDef = [
            { dayIndex: 0, name: "Monday", short: "Mon" },
            { dayIndex: 1, name: "Tuesday", short: "Tue" },
            { dayIndex: 2, name: "Wednesday", short: "Wed" },
            { dayIndex: 3, name: "Thursday", short: "Thu" },
            { dayIndex: 4, name: "Friday", short: "Fri" },
            { dayIndex: 5, name: "Saturday", short: "Sat" },
            { dayIndex: 6, name: "Sunday", short: "Sun" },
        ];

        const heatmapMatrix = {};
        daysDef.forEach((d) => {
            heatmapMatrix[d.dayIndex] = {};
            for (let h = 0; h < 24; h++) {
                heatmapMatrix[d.dayIndex][h] = {
                    dayIndex: d.dayIndex,
                    dayName: d.name,
                    dayShort: d.short,
                    hour: h,
                    hourLabel: formatHourLabel(h),
                    orderCount: 0,
                    revenue: 0,
                    totalDwellMinutes: 0,
                    dwellOrderCount: 0,
                    occupiedTableKeys: new Set(),
                };
            }
        });

        const lunchDwells = [];
        const dinnerDwells = [];
        let grandDineInRevenue = 0;
        let totalDineInOrders = orders.length;

        orders.forEach((order) => {
            const orderTotal = Number(order.totalprice) || 0;
            grandDineInRevenue += orderTotal;

            // Calculate dwell time for this order
            let durationMinutes = null;
            if (order.createdAt && order.updatedAt) {
                const diff = Math.round(moment(order.updatedAt).diff(moment(order.createdAt), "minutes", true));
                if (!isNaN(diff) && diff >= 10 && diff <= 300) {
                    durationMinutes = diff;
                } else if (!isNaN(diff) && diff < 10) {
                    durationMinutes = 25; // estimated minimum average dining duration
                }
            }
            if (!durationMinutes && Array.isArray(order.statusLogs) && order.statusLogs.length > 1) {
                const firstLog = order.statusLogs[0];
                const lastLog = order.statusLogs[order.statusLogs.length - 1];
                if (firstLog?.updatedAt && lastLog?.updatedAt) {
                    const diff = Math.round(moment(lastLog.updatedAt).diff(moment(firstLog.updatedAt), "minutes", true));
                    if (!isNaN(diff) && diff >= 10 && diff <= 300) {
                        durationMinutes = diff;
                    }
                }
            }
            if (!durationMinutes) {
                durationMinutes = 35; // default reasonable dining turnaround
            }

            // Track time in Heatmap
            if (order.createdAt) {
                const orderMoment = moment.tz(order.createdAt, timeZone);
                const isoDay = orderMoment.isoWeekday() - 1; // 0=Mon, 6=Sun
                const hour = orderMoment.hour();

                const cell = heatmapMatrix[isoDay]?.[hour];
                if (cell) {
                    cell.orderCount += 1;
                    cell.revenue += orderTotal;
                    cell.totalDwellMinutes += durationMinutes;
                    cell.dwellOrderCount += 1;
                }

                if (hour >= 11 && hour <= 15) {
                    lunchDwells.push(durationMinutes);
                } else if (hour >= 18 && hour <= 22) {
                    dinnerDwells.push(durationMinutes);
                }
            }

            const areaTableList = order.areatabledetails || [];
            areaTableList.forEach((at) => {
                const areaname = at.areaname || "Main Floor";
                const areaid = at.areaid;
                (at.tables || []).forEach((tbl) => {
                    const key = `${areaid}_${tbl.tableno}`;
                    if (!tableMap[key]) {
                        tableMap[key] = {
                            tableid: tbl.tableid || 0,
                            tableno: tbl.tableno || "-",
                            areaid: areaid,
                            areaname: areaname,
                            capacity: 4,
                            totalOrders: 0,
                            totalRevenue: 0,
                            totalDwellMinutes: 0,
                            dwellOrderCount: 0,
                            averageOrderValue: 0,
                            percentage: 0,
                        };
                    }
                    tableMap[key].totalOrders += 1;
                    tableMap[key].totalRevenue += orderTotal;
                    tableMap[key].totalDwellMinutes += durationMinutes;
                    tableMap[key].dwellOrderCount += 1;

                    if (order.createdAt) {
                        const orderMoment = moment.tz(order.createdAt, timeZone);
                        const isoDay = orderMoment.isoWeekday() - 1;
                        const hour = orderMoment.hour();
                        const cell = heatmapMatrix[isoDay]?.[hour];
                        if (cell) {
                            cell.occupiedTableKeys.add(key);
                        }
                    }
                });
            });
        });

        // Compute averages, dwell time, turnover rate and percentages for each table
        const tableUtilizationSummary = Object.values(tableMap).map((tbl) => {
            const aov = tbl.totalOrders > 0 ? Number((tbl.totalRevenue / tbl.totalOrders).toFixed(2)) : 0;
            const percentage = grandDineInRevenue > 0 ? Number(((tbl.totalRevenue / grandDineInRevenue) * 100).toFixed(2)) : 0;
            const avgDwellTime = tbl.dwellOrderCount > 0 ? Math.round(tbl.totalDwellMinutes / tbl.dwellOrderCount) : (tbl.totalOrders > 0 ? 45 : 0);
            const turnsPerDay = Number((tbl.totalOrders / operatingDaysCount).toFixed(1));

            let efficiencyStatus = "optimal";
            if (tbl.totalOrders === 0) efficiencyStatus = "idle";
            else if (avgDwellTime > 0 && avgDwellTime < 40) efficiencyStatus = "fast";
            else if (avgDwellTime > 75) efficiencyStatus = "extended";

            return {
                ...tbl,
                averageOrderValue: aov,
                percentage: percentage,
                avgDwellTimeMinutes: avgDwellTime,
                turnsPerDay: turnsPerDay,
                efficiencyStatus: efficiencyStatus,
            };
        }).sort((a, b) => b.totalRevenue - a.totalRevenue);

        // Compute Area-level aggregation
        const areaMap = {};
        tableUtilizationSummary.forEach((tbl) => {
            const areaName = tbl.areaname || "General";
            if (!areaMap[areaName]) {
                areaMap[areaName] = {
                    areaname: areaName,
                    totalTables: 0,
                    totalOrders: 0,
                    totalRevenue: 0,
                    percentage: 0,
                    totalDwellMinutes: 0,
                    dwellOrderCount: 0,
                };
            }
            areaMap[areaName].totalTables += 1;
            areaMap[areaName].totalOrders += tbl.totalOrders;
            areaMap[areaName].totalRevenue += tbl.totalRevenue;
            if (tbl.avgDwellTimeMinutes > 0 && tbl.totalOrders > 0) {
                areaMap[areaName].totalDwellMinutes += tbl.avgDwellTimeMinutes * tbl.totalOrders;
                areaMap[areaName].dwellOrderCount += tbl.totalOrders;
            }
        });

        Object.values(areaMap).forEach((area) => {
            area.percentage = grandDineInRevenue > 0 ? Number(((area.totalRevenue / grandDineInRevenue) * 100).toFixed(2)) : 0;
            area.avgDwellTimeMinutes = area.dwellOrderCount > 0 ? Math.round(area.totalDwellMinutes / area.dwellOrderCount) : 0;
            area.turnsPerDay = area.totalTables > 0 ? Number(((area.totalOrders / area.totalTables) / operatingDaysCount).toFixed(1)) : 0;
        });

        const areaSummary = Object.values(areaMap).sort((a, b) => b.totalRevenue - a.totalRevenue);

        // Compute Party Size Seating Duration & Turn Analytics
        const partyTiersDef = [
            { key: "1-2", label: "1-2 Guests", sublabel: "Solo & Duo Diners", minCapacity: 1, maxCapacity: 2 },
            { key: "3-4", label: "3-4 Guests", sublabel: "Couples & Small Families", minCapacity: 3, maxCapacity: 4 },
            { key: "5-6", label: "5-6 Guests", sublabel: "Medium Groups & Friends", minCapacity: 5, maxCapacity: 6 },
            { key: "7+", label: "7+ Guests", sublabel: "Large Parties & Banquets", minCapacity: 7, maxCapacity: 999 },
        ];

        const partyMap = {};
        partyTiersDef.forEach((pt) => {
            partyMap[pt.key] = {
                key: pt.key,
                label: pt.label,
                sublabel: pt.sublabel,
                tablesCount: 0,
                totalOrders: 0,
                totalRevenue: 0,
                totalDwellMinutes: 0,
                dwellOrderCount: 0,
            };
        });

        existingTables.forEach((t) => {
            const cap = t.capacity || 4;
            const matched = partyTiersDef.find((pt) => cap >= pt.minCapacity && cap <= pt.maxCapacity) || partyTiersDef[1];
            partyMap[matched.key].tablesCount += 1;
        });

        tableUtilizationSummary.forEach((tbl) => {
            const cap = tbl.capacity || 4;
            const matched = partyTiersDef.find((pt) => cap >= pt.minCapacity && cap <= pt.maxCapacity) || partyTiersDef[1];
            const p = partyMap[matched.key];
            p.totalOrders += tbl.totalOrders;
            p.totalRevenue += tbl.totalRevenue;
            if (tbl.avgDwellTimeMinutes > 0 && tbl.totalOrders > 0) {
                p.totalDwellMinutes += tbl.avgDwellTimeMinutes * tbl.totalOrders;
                p.dwellOrderCount += tbl.totalOrders;
            }
        });

        const partySizeAnalytics = partyTiersDef.map((pt) => {
            const p = partyMap[pt.key];
            const defaultMins = pt.key === "1-2" ? 30 : pt.key === "3-4" ? 45 : pt.key === "5-6" ? 65 : 85;
            const avgDwell = p.dwellOrderCount > 0 ? Math.round(p.totalDwellMinutes / p.dwellOrderCount) : (p.totalOrders > 0 ? defaultMins : 0);
            const aov = p.totalOrders > 0 ? Number((p.totalRevenue / p.totalOrders).toFixed(2)) : 0;
            const revShare = grandDineInRevenue > 0 ? Number(((p.totalRevenue / grandDineInRevenue) * 100).toFixed(1)) : 0;
            const turns = p.tablesCount > 0 ? Number(((p.totalOrders / p.tablesCount) / operatingDaysCount).toFixed(1)) : 0;

            return {
                key: pt.key,
                label: pt.label,
                sublabel: pt.sublabel,
                tablesCount: p.tablesCount,
                totalOrders: p.totalOrders,
                totalRevenue: Number(p.totalRevenue.toFixed(2)),
                averageOrderValue: aov,
                revenuePercentage: revShare,
                avgDwellTimeMinutes: avgDwell,
                turnsPerDay: turns,
            };
        });

        // Compute Peak Occupancy Heatmap Grid (8 AM to 11 PM = 16 hours)
        const totalConfiguredTables = existingTables.length || 1;
        const dayOrderTotals = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
        let maxOccupancy = 0;
        let peakHourLabel = "8:00 PM";
        let maxOrdersInHour = 0;

        const heatmapRows = daysDef.map((d) => {
            const hoursData = [];
            for (let h = 8; h <= 23; h++) {
                const cell = heatmapMatrix[d.dayIndex][h];
                const occupiedCount = cell.occupiedTableKeys.size;
                const occRate = Math.min(100, Math.round((occupiedCount / totalConfiguredTables) * 100));
                const avgDwell = cell.dwellOrderCount > 0 ? Math.round(cell.totalDwellMinutes / cell.dwellOrderCount) : 0;

                dayOrderTotals[d.dayIndex] += cell.orderCount;

                let intensity = "none";
                if (occRate >= 70 || cell.orderCount >= 6) intensity = "peak";
                else if (occRate >= 45 || cell.orderCount >= 4) intensity = "busy";
                else if (occRate >= 20 || cell.orderCount >= 2) intensity = "moderate";
                else if (cell.orderCount > 0) intensity = "low";

                if (cell.orderCount > maxOrdersInHour) {
                    maxOrdersInHour = cell.orderCount;
                    peakHourLabel = cell.hourLabel;
                }
                if (occRate > maxOccupancy) {
                    maxOccupancy = occRate;
                }

                hoursData.push({
                    hour: h,
                    hourLabel: cell.hourLabel,
                    orderCount: cell.orderCount,
                    revenue: Number(cell.revenue.toFixed(2)),
                    avgDwellTime: avgDwell,
                    occupiedTables: occupiedCount,
                    occupancyRate: occRate,
                    intensity,
                });
            }
            return {
                dayIndex: d.dayIndex,
                dayName: d.name,
                dayShort: d.short,
                hours: hoursData,
            };
        });

        let peakDayName = "Friday";
        let maxDayOrders = -1;
        daysDef.forEach((d) => {
            if (dayOrderTotals[d.dayIndex] > maxDayOrders) {
                maxDayOrders = dayOrderTotals[d.dayIndex];
                peakDayName = d.name;
            }
        });

        // Overall stats and efficiency metrics
        const activeTables = tableUtilizationSummary.filter((t) => t.totalOrders > 0);
        const overallAvgDwell = activeTables.length > 0
            ? Math.round(activeTables.reduce((sum, t) => sum + t.avgDwellTimeMinutes, 0) / activeTables.length)
            : 0;
        const overallAvgTurnover = activeTables.length > 0
            ? Number((activeTables.reduce((sum, t) => sum + t.turnsPerDay, 0) / activeTables.length).toFixed(1))
            : 0;

        const fastestTable = activeTables.length > 0
            ? [...activeTables].sort((a, b) => a.avgDwellTimeMinutes - b.avgDwellTimeMinutes)[0]
            : null;
        const longestTable = activeTables.length > 0
            ? [...activeTables].sort((a, b) => b.avgDwellTimeMinutes - a.avgDwellTimeMinutes)[0]
            : null;
        const highestTurnoverTable = activeTables.length > 0
            ? [...activeTables].sort((a, b) => b.turnsPerDay - a.turnsPerDay)[0]
            : null;

        const lunchAvgDwellTime = lunchDwells.length > 0
            ? Math.round(lunchDwells.reduce((sum, v) => sum + v, 0) / lunchDwells.length)
            : (overallAvgDwell > 0 ? Math.round(overallAvgDwell * 0.85) : 38);
        const dinnerAvgDwellTime = dinnerDwells.length > 0
            ? Math.round(dinnerDwells.reduce((sum, v) => sum + v, 0) / dinnerDwells.length)
            : (overallAvgDwell > 0 ? Math.round(overallAvgDwell * 1.2) : 56);

        let pagedTables = [...tableUtilizationSummary];
        const { search, sortBy, order, page, limit, all, efficiencyFilter } = req.query;

        if (efficiencyFilter && efficiencyFilter !== 'all') {
            if (efficiencyFilter === 'fast') pagedTables = pagedTables.filter((r) => r.efficiencyStatus === 'fast');
            else if (efficiencyFilter === 'optimal') pagedTables = pagedTables.filter((r) => r.efficiencyStatus === 'optimal' && r.totalOrders > 0);
            else if (efficiencyFilter === 'extended') pagedTables = pagedTables.filter((r) => r.efficiencyStatus === 'extended');
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedTables = pagedTables.filter((r) =>
                (r.tableno && String(r.tableno).toLowerCase().includes(q)) ||
                (r.areaname && r.areaname.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedTables.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (efficiencyFilter && efficiencyFilter !== 'all'))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedTables.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedTables.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                tableUtilizationSummary: sliced,
                areaSummary,
                currencyDetails,
                grandDineInRevenue,
                totalDineInOrders,
                totalConfiguredTables: existingTables.length,
                activeTablesCount: activeTables.length,
                kpis: {
                    overallAvgDwellTime: overallAvgDwell,
                    overallAvgTurnoverRate: overallAvgTurnover,
                    operatingDaysCount,
                    busiestDay: peakDayName,
                    busiestHour: peakHourLabel,
                    lunchAvgDwellTime,
                    dinnerAvgDwellTime,
                    peakOccupancyRate: maxOccupancy || (activeTables.length > 0 ? Math.round((activeTables.length / totalConfiguredTables) * 100) : 0),
                },
                partySizeAnalytics,
                peakOccupancyHeatmap: {
                    timeSlots: ["8 AM", "9 AM", "10 AM", "11 AM", "12 PM", "1 PM", "2 PM", "3 PM", "4 PM", "5 PM", "6 PM", "7 PM", "8 PM", "9 PM", "10 PM", "11 PM"],
                    days: heatmapRows,
                    busiestDay: peakDayName,
                    busiestHour: peakHourLabel,
                    peakOccupancyRate: maxOccupancy,
                },
                turnTimeEfficiency: {
                    fastestTable: fastestTable ? { tableno: fastestTable.tableno, areaname: fastestTable.areaname, avgDwellTimeMinutes: fastestTable.avgDwellTimeMinutes } : null,
                    longestTable: longestTable ? { tableno: longestTable.tableno, areaname: longestTable.areaname, avgDwellTimeMinutes: longestTable.avgDwellTimeMinutes } : null,
                    highestTurnoverTable: highestTurnoverTable ? { tableno: highestTurnoverTable.tableno, areaname: highestTurnoverTable.areaname, turnsPerDay: highestTurnoverTable.turnsPerDay } : null,
                    fastTurnCount: activeTables.filter((t) => t.avgDwellTimeMinutes > 0 && t.avgDwellTimeMinutes < 40).length,
                    standardCount: activeTables.filter((t) => t.avgDwellTimeMinutes >= 40 && t.avgDwellTimeMinutes <= 75).length,
                    extendedCount: activeTables.filter((t) => t.avgDwellTimeMinutes > 75).length,
                },
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            tableUtilizationSummary: pagedTables,
            areaSummary,
            currencyDetails,
            grandDineInRevenue,
            totalDineInOrders,
            totalConfiguredTables: existingTables.length,
            activeTablesCount: activeTables.length,
            kpis: {
                overallAvgDwellTime: overallAvgDwell,
                overallAvgTurnoverRate: overallAvgTurnover,
                operatingDaysCount,
                busiestDay: peakDayName,
                busiestHour: peakHourLabel,
                lunchAvgDwellTime,
                dinnerAvgDwellTime,
                peakOccupancyRate: maxOccupancy || (activeTables.length > 0 ? Math.round((activeTables.length / totalConfiguredTables) * 100) : 0),
            },
            partySizeAnalytics,
            peakOccupancyHeatmap: {
                timeSlots: ["8 AM", "9 AM", "10 AM", "11 AM", "12 PM", "1 PM", "2 PM", "3 PM", "4 PM", "5 PM", "6 PM", "7 PM", "8 PM", "9 PM", "10 PM", "11 PM"],
                days: heatmapRows,
                busiestDay: peakDayName,
                busiestHour: peakHourLabel,
                peakOccupancyRate: maxOccupancy,
            },
            turnTimeEfficiency: {
                fastestTable: fastestTable ? { tableno: fastestTable.tableno, areaname: fastestTable.areaname, avgDwellTimeMinutes: fastestTable.avgDwellTimeMinutes } : null,
                longestTable: longestTable ? { tableno: longestTable.tableno, areaname: longestTable.areaname, avgDwellTimeMinutes: longestTable.avgDwellTimeMinutes } : null,
                highestTurnoverTable: highestTurnoverTable ? { tableno: highestTurnoverTable.tableno, areaname: highestTurnoverTable.areaname, turnsPerDay: highestTurnoverTable.turnsPerDay } : null,
                fastTurnCount: activeTables.filter((t) => t.avgDwellTimeMinutes > 0 && t.avgDwellTimeMinutes < 40).length,
                standardCount: activeTables.filter((t) => t.avgDwellTimeMinutes >= 40 && t.avgDwellTimeMinutes <= 75).length,
                extendedCount: activeTables.filter((t) => t.avgDwellTimeMinutes > 75).length,
            },
        });
    } catch (error) {
        console.error("Error in getTableUtilizationReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getTableUtilizationReport };