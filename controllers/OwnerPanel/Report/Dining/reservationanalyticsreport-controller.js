const TableReservationSchema = require("../../../../models/Owner/Home/tablereservation-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { computeReservationDepositSummary } = require("../../../../utils/reservationDepositHelper");
const moment = require("moment-timezone");

const getReservationAnalyticsReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const [generalSettings, branchDoc] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean(),
        ]);
        const timeZone = generalSettings?.timeZone || "UTC";
        const currencyDetails = {
            currencysymbol: branchDoc?.currencysymbol || "$",
            currencyposition: branchDoc?.currencyposition || "left",
            decimal: branchDoc?.decimal ?? 2,
            thousandseparator: branchDoc?.thousandseparator || ",",
            decimalseparator: branchDoc?.decimalseparator || ".",
        };

        const matchQuery = {
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch),
        };

        if (fromDate && toDate) {
            const start = moment.tz(fromDate, timeZone).startOf("day").format("YYYY-MM-DD");
            const end = moment.tz(toDate, timeZone).endOf("day").format("YYYY-MM-DD");
            matchQuery.reservationdate = { $gte: start, $lte: end };
        } else if (fromDate) {
            matchQuery.reservationdate = { $gte: moment.tz(fromDate, timeZone).startOf("day").format("YYYY-MM-DD") };
        } else if (toDate) {
            matchQuery.reservationdate = { $lte: moment.tz(toDate, timeZone).endOf("day").format("YYYY-MM-DD") };
        }

        const reservations = await ReservationModel.find(matchQuery).lean();
        const depositSummary = computeReservationDepositSummary({
            reservations,
            useEventTimestamps: false,
        });

        let totalReservations = reservations.length;
        let fulfilledCount = 0;
        let noShowCount = 0;
        let cancelledCount = 0;
        let pendingOrConfirmedCount = 0;
        let totalGuests = 0;
        let fulfilledGuests = 0;

        const typeMap = {};
        const areaMap = {};
        const reasonMap = {};
        const mealPeriodMap = { Lunch: 0, Afternoon: 0, Dinner: 0, LateNight: 0 };

        const formattedReservations = reservations.map((resv) => {
            const statusLower = (resv.status || "").toLowerCase().trim();
            const guestCount = Number(resv.guest) || 1;
            totalGuests += guestCount;

            const isFulfilled = statusLower === "completed" || statusLower === "fulfilled" || statusLower === "seated";
            const statusNormalized = statusLower.replace(/[-\s]+/g, "");
            const isNoShow = statusNormalized === "noshow";
            const isCancelled = statusLower === "cancelled" || statusLower === "canceled";

            if (isFulfilled) {
                fulfilledCount += 1;
                fulfilledGuests += guestCount;
            } else if (isNoShow) {
                noShowCount += 1;
            } else if (isCancelled) {
                cancelledCount += 1;
                const reason = (resv.cancelreason || "No reason specified").trim();
                reasonMap[reason] = (reasonMap[reason] || 0) + 1;
            } else {
                pendingOrConfirmedCount += 1;
            }

            // Type Breakdown
            const resType = resv.reservationtype || "Standard";
            typeMap[resType] = (typeMap[resType] || 0) + 1;

            // Area Breakdown
            const area = resv.areaname || "Main Dining";
            if (!areaMap[area]) {
                areaMap[area] = { areaName: area, total: 0, fulfilled: 0, noShow: 0, cancelled: 0 };
            }
            areaMap[area].total += 1;
            if (isFulfilled) areaMap[area].fulfilled += 1;
            if (isNoShow) areaMap[area].noShow += 1;
            if (isCancelled) areaMap[area].cancelled += 1;

            // Meal Period based on reservationtime (e.g., "13:30" or "1:30 PM")
            if (resv.reservationtime) {
                const parsedTime = moment(resv.reservationtime, ["HH:mm", "hh:mm A", "h:mm A"]);
                if (parsedTime.isValid()) {
                    const hour = parsedTime.hour();
                    if (hour >= 11 && hour < 15) mealPeriodMap.Lunch += 1;
                    else if (hour >= 15 && hour < 18) mealPeriodMap.Afternoon += 1;
                    else if (hour >= 18 && hour < 23) mealPeriodMap.Dinner += 1;
                    else mealPeriodMap.LateNight += 1;
                }
            }

            return {
                _id: resv._id,
                reservationid: resv.reservationid,
                customername: resv.customername,
                phone: resv.phone || "—",
                reservationdate: resv.reservationdate,
                reservationtime: resv.reservationtime,
                guest: guestCount,
                areaname: resv.areaname || "—",
                tableno: resv.tableno || "—",
                status: resv.status,
                reservationtype: resv.reservationtype || "Standard",
                specialnotes: resv.specialnotes || "",
                cancelreason: resv.cancelreason || "",
                depositAmount: resv.deposit?.required ? Number(resv.deposit?.amount || 0) : 0,
                depositStatus: resv.deposit?.status || "not_required",
                refundedAmount: Number(resv.deposit?.refundedAmount || 0),
                createdAt: resv.createdAt,
            };
        });

        const fulfillmentRate = totalReservations > 0 ? Number(((fulfilledCount / totalReservations) * 100).toFixed(1)) : 0;
        const noShowRate = totalReservations > 0 ? Number(((noShowCount / totalReservations) * 100).toFixed(1)) : 0;
        const cancellationRate = totalReservations > 0 ? Number(((cancelledCount / totalReservations) * 100).toFixed(1)) : 0;
        const avgPartySize = totalReservations > 0 ? Number((totalGuests / totalReservations).toFixed(1)) : 0;

        const cancellationReasons = Object.entries(reasonMap).map(([reason, count]) => ({
            reason,
            count,
            percentage: cancelledCount > 0 ? Number(((count / cancelledCount) * 100).toFixed(1)) : 0,
        })).sort((a, b) => b.count - a.count);

        const areaBreakdown = Object.values(areaMap).map((a) => ({
            ...a,
            fulfillmentRate: a.total > 0 ? Number(((a.fulfilled / a.total) * 100).toFixed(1)) : 0,
        })).sort((a, b) => b.total - a.total);

        let pagedReservations = formattedReservations.sort((a, b) => new Date(b.reservationdate) - new Date(a.reservationdate));
        const { search, sortBy, order, page, limit, all, statusFilter } = req.query;

        if (statusFilter && statusFilter !== "All") {
            pagedReservations = pagedReservations.filter((r) => r.status === statusFilter);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedReservations = pagedReservations.filter((r) =>
                (r.customername && r.customername.toLowerCase().includes(q)) ||
                (r.phone && r.phone.toLowerCase().includes(q)) ||
                (r.areaname && r.areaname.toLowerCase().includes(q)) ||
                (r.tableno && String(r.tableno).toLowerCase().includes(q)) ||
                (r.status && r.status.toLowerCase().includes(q)) ||
                (r.reservationtype && r.reservationtype.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedReservations.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (statusFilter && statusFilter !== "All"))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedReservations.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedReservations.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                reservations: sliced,
                kpis: {
                    totalReservations,
                    fulfilledCount,
                    noShowCount,
                    cancelledCount,
                    pendingOrConfirmedCount,
                    fulfillmentRate,
                    noShowRate,
                    cancellationRate,
                    totalGuests,
                    fulfilledGuests,
                    avgPartySize,
                },
                cancellationReasons,
                areaBreakdown,
                mealPeriodBreakdown: [
                    { period: "Lunch (11AM - 3PM)", count: mealPeriodMap.Lunch },
                    { period: "Afternoon (3PM - 6PM)", count: mealPeriodMap.Afternoon },
                    { period: "Dinner (6PM - 11PM)", count: mealPeriodMap.Dinner },
                    { period: "Late Night (11PM+)", count: mealPeriodMap.LateNight },
                ],
                depositSummary,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            reservations: pagedReservations,
            kpis: {
                totalReservations,
                fulfilledCount,
                noShowCount,
                cancelledCount,
                pendingOrConfirmedCount,
                fulfillmentRate,
                noShowRate,
                cancellationRate,
                totalGuests,
                fulfilledGuests,
                avgPartySize,
            },
            cancellationReasons,
            areaBreakdown,
            mealPeriodBreakdown: [
                { period: "Lunch (11AM - 3PM)", count: mealPeriodMap.Lunch },
                { period: "Afternoon (3PM - 6PM)", count: mealPeriodMap.Afternoon },
                { period: "Dinner (6PM - 11PM)", count: mealPeriodMap.Dinner },
                { period: "Late Night (11PM+)", count: mealPeriodMap.LateNight },
            ],
            depositSummary,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getReservationAnalyticsReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getReservationAnalyticsReport };
