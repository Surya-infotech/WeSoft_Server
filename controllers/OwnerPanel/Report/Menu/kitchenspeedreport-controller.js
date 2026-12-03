const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getKitchenSpeedReport = async (req, res) => {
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
        const timeZone = generalSettings?.timeZone || "UTC";
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";

        const matchQuery = {
            fiscalyearid: parseInt(selectedFiscalYear),
            orderstatus: { $ne: "Cancelled" },
            branchid: parseInt(selectedBranch)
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

        const orders = await OrderModel.find(matchQuery, {
            orderno: 1,
            ordertype: 1,
            orderstatus: 1,
            kotDetails: 1,
            createdAt: 1,
            updatedAt: 1,
        }).lean();

        const kotList = [];
        let totalPrepMinutes = 0;
        let onTimeCount = 0;
        let delayedCount = 0;
        const hourlyMap = {};

        // Benchmark threshold: 20 minutes
        const THRESHOLD_MINUTES = 20;

        orders.forEach((o) => {
            if (o.orderstatus === "Cancelled") return;
            if (!Array.isArray(o.kotDetails) || o.kotDetails.length === 0) return;

            o.kotDetails.forEach((k) => {
                if (k.kotStatus === "Cancelled") return;
                const kotGenerated = k.kotGeneratedAt || o.createdAt;
                const genMoment = moment.tz(kotGenerated, timeZone);

                // Find completion time from logs or fallback
                let completedMoment = null;
                if (Array.isArray(k.kotstatusLogs) && k.kotstatusLogs.length > 0) {
                    const readyLog = k.kotstatusLogs.find((l) =>
                        ["Ready to Serve", "Served", "Completed"].includes(l.newkotStatus)
                    );
                    if (readyLog && readyLog.updatedAt) {
                        completedMoment = moment.tz(readyLog.updatedAt, timeZone);
                    } else {
                        const lastLog = k.kotstatusLogs[k.kotstatusLogs.length - 1];
                        if (lastLog && lastLog.updatedAt) {
                            completedMoment = moment.tz(lastLog.updatedAt, timeZone);
                        }
                    }
                }

                if (!completedMoment || !completedMoment.isValid()) {
                    if (o.orderstatus === "Completed" && o.updatedAt) {
                        completedMoment = moment.tz(o.updatedAt, timeZone);
                    } else {
                        completedMoment = genMoment.clone().add(15, "minutes"); // estimated fallback
                    }
                }

                let durationMinutes = Math.round(completedMoment.diff(genMoment, "minutes", true));
                if (isNaN(durationMinutes) || durationMinutes < 0) durationMinutes = 0;

                totalPrepMinutes += durationMinutes;
                const isDelayed = durationMinutes > THRESHOLD_MINUTES;
                if (isDelayed) delayedCount++;
                else onTimeCount++;

                const hourKey = genMoment.isValid() ? genMoment.format("HH:00") : "12:00";
                if (!hourlyMap[hourKey]) {
                    hourlyMap[hourKey] = { hour: hourKey, totalDuration: 0, count: 0 };
                }
                hourlyMap[hourKey].totalDuration += durationMinutes;
                hourlyMap[hourKey].count += 1;

                let itemsCount = 0;
                const detailedItems = [];
                if (Array.isArray(k.kotItems)) {
                    k.kotItems.forEach((it) => {
                        const qty = Number(it.qty) || 1;
                        itemsCount += qty;
                        detailedItems.push({
                            itemname: it.itemname || "Unknown Item",
                            qty,
                            chef: it.assignedToEmployeeName || "Kitchen Staff",
                            itemStatus: it.itemStatus || "Completed",
                            specialInstructions: it.specialInstructions || "",
                            itemtype: it.itemtype || "Veg",
                        });
                    });
                }

                kotList.push({
                    kotNo: k.kotNo,
                    orderNo: o.orderno,
                    orderType: o.ordertype || "Dine-in",
                    itemsCount,
                    kotStatus: k.kotStatus || o.orderstatus,
                    generatedAt: genMoment.isValid() ? genMoment.format(`${dateFormat} hh:mm A`) : String(kotGenerated),
                    rawDate: genMoment.isValid() ? genMoment.valueOf() : 0,
                    completedAt: completedMoment.isValid() ? completedMoment.format(`${dateFormat} hh:mm A`) : "-",
                    durationMinutes,
                    isDelayed,
                    items: detailedItems,
                });
            });
        });

        kotList.sort((a, b) => b.rawDate - a.rawDate);

        const totalKots = kotList.length;
        const avgPrepTime = totalKots > 0 ? Number((totalPrepMinutes / totalKots).toFixed(1)) : 0;
        const onTimePercentage = totalKots > 0 ? Number(((onTimeCount / totalKots) * 100).toFixed(1)) : 0;

        const hourlyTrend = Object.values(hourlyMap)
            .sort((a, b) => a.hour.localeCompare(b.hour))
            .map((h) => ({
                hour: h.hour,
                avgMinutes: Number((h.totalDuration / h.count).toFixed(1)),
                kotsCount: h.count,
            }));

        let pagedKots = [...kotList];
        const { search, sortBy, order, page, limit, all, delayedFilter } = req.query;

        if (delayedFilter && delayedFilter !== 'all') {
            if (delayedFilter === 'ontime') pagedKots = pagedKots.filter(k => !k.isDelayed);
            else if (delayedFilter === 'delayed') pagedKots = pagedKots.filter(k => k.isDelayed);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedKots = pagedKots.filter((k) =>
                String(k.kotNo).toLowerCase().includes(q) ||
                String(k.orderNo).toLowerCase().includes(q) ||
                (k.orderType && k.orderType.toLowerCase().includes(q)) ||
                (k.kotStatus && k.kotStatus.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedKots.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (delayedFilter && delayedFilter !== 'all'))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedKots.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedKots.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                kpis: {
                    totalKots,
                    avgPrepTime,
                    onTimeCount,
                    delayedCount,
                    onTimePercentage,
                },
                hourlyTrend,
                kotList: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            kpis: {
                totalKots,
                avgPrepTime,
                onTimeCount,
                delayedCount,
                onTimePercentage,
            },
            hourlyTrend,
            kotList: pagedKots,
        });
    } catch (error) {
        console.error("Error generating Kitchen Speed report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getKitchenSpeedReport };