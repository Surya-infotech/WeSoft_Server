const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const PosRegisterShiftSchema = require("../../../../models/Owner/Home/posregistershift-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getRegisterShiftReport = async (req, res) => {
    const { ownerId, selectedBranch } = req.params;
    const { fromDate, toDate, posStationId, status, search, limit } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const [generalSettings, branch] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean(),
        ]);

        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        const currencyDetails = {
            currencysymbol: branch?.currencysymbol || "$",
            currencyposition: branch?.currencyposition || "left",
            decimal: branch?.decimal !== undefined ? branch.decimal : 2,
            thousandseparator: branch?.thousandseparator || ",",
            decimalseparator: branch?.decimalseparator || ".",
        };

        const matchQuery = {
            ownerid: owner.ownerid,
            branchid: parseInt(selectedBranch),
        };

        if (posStationId && posStationId !== "all") {
            matchQuery.posstationid = parseInt(posStationId);
        }
        if (status && status !== "all") {
            matchQuery.status = { $regex: new RegExp(`^${status}$`, "i") };
        }

        const andConditions = [];
        if (fromDate && toDate) {
            const startIso = moment.tz(fromDate, timeZone).startOf("day").toISOString();
            const endIso = moment.tz(toDate, timeZone).endOf("day").toISOString();
            const startDate = moment.tz(fromDate, timeZone).startOf("day").toDate();
            const endDate = moment.tz(toDate, timeZone).endOf("day").toDate();
            andConditions.push({
                $or: [
                    { openedAt: { $gte: startIso, $lte: endIso } },
                    { openedAt: { $gte: startDate, $lte: endDate } },
                ],
            });
        } else if (fromDate) {
            const startIso = moment.tz(fromDate, timeZone).startOf("day").toISOString();
            const startDate = moment.tz(fromDate, timeZone).startOf("day").toDate();
            andConditions.push({
                $or: [
                    { openedAt: { $gte: startIso } },
                    { openedAt: { $gte: startDate } },
                ],
            });
        } else if (toDate) {
            const endIso = moment.tz(toDate, timeZone).endOf("day").toISOString();
            const endDate = moment.tz(toDate, timeZone).endOf("day").toDate();
            andConditions.push({
                $or: [
                    { openedAt: { $lte: endIso } },
                    { openedAt: { $lte: endDate } },
                ],
            });
        }

        if (search && String(search).trim()) {
            const regex = new RegExp(String(search).trim(), "i");
            andConditions.push({
                $or: [
                    { openedByEmployeeName: regex },
                    { closedByEmployeeName: regex },
                    { posstationname: regex },
                    { closingNotes: regex },
                ],
            });
        }

        if (andConditions.length > 0) {
            matchQuery.$and = andConditions;
        }

        const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
        let shifts;
        let totalRecords = 0;
        let totalPages = 1;
        let page = 1;
        let pageSize = 500;

        if (hasPagination && req.query.all !== "true") {
            page = Math.max(1, parseInt(req.query.page, 10) || 1);
            pageSize = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 10));
            totalRecords = await PosRegisterShiftModel.countDocuments(matchQuery);
            totalPages = Math.ceil(totalRecords / pageSize) || 1;
            shifts = await PosRegisterShiftModel.find(matchQuery)
                .sort({ openedAt: -1, shiftNo: -1 })
                .skip((page - 1) * pageSize)
                .limit(pageSize)
                .lean();
        } else {
            const maxRecords = parseInt(limit, 10) || 500;
            shifts = await PosRegisterShiftModel.find(matchQuery)
                .sort({ openedAt: -1, shiftNo: -1 })
                .limit(maxRecords)
                .lean();
            totalRecords = shifts.length;
            totalPages = 1;
        }

        let totalCashSales = 0;
        let totalCardSales = 0;
        let totalOnlineSales = 0;
        let totalGrossSales = 0;
        let totalRefunds = 0;
        let totalCashRefunds = 0;
        let totalOrdersCount = 0;
        let totalOpeningFloat = 0;
        let totalExpectedCash = 0;
        let totalActualCountedCash = 0;
        let totalDiscrepancy = 0;

        const formattedShifts = shifts.map((st) => {
            const cs = Number(st.totalCashSales) || 0;
            const crd = Number(st.totalCardSales) || 0;
            const onl = Number(st.totalOnlineSales) || 0;
            const oth = Number(st.totalOtherSales) || 0;
            const ref = Number(st.totalRefunds) || 0;
            const cashRef = Number(st.totalCashRefunds) || 0;
            const gross = cs + crd + onl + oth;

            totalCashSales += cs;
            totalCardSales += crd;
            totalOnlineSales += onl;
            totalGrossSales += gross;
            totalRefunds += ref;
            totalCashRefunds += cashRef;
            totalOrdersCount += Number(st.totalOrdersCount) || 0;
            totalOpeningFloat += Number(st.openingFloat) || 0;
            totalExpectedCash += Number(st.expectedCash) || 0;

            const isShiftClosed = String(st.status || "").toUpperCase() === "CLOSED";
            if (isShiftClosed) {
                totalActualCountedCash += Number(st.actualCountedCash) || 0;
                totalDiscrepancy += Number(st.discrepancy) || 0;
            }

            return {
                ...currencyDetails,
                ...st,
                totalGrossSales: Number(gross.toFixed(2)),
                formattedOpenedAt: st.openedAt
                    ? moment.tz(st.openedAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                    : "—",
                formattedClosedAt: st.closedAt
                    ? moment.tz(st.closedAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                    : "—",
            };
        });

        const overallTotals = {
            totalShifts: shifts.length,
            totalCashSales: Number(totalCashSales.toFixed(2)),
            totalCardSales: Number(totalCardSales.toFixed(2)),
            totalOnlineSales: Number(totalOnlineSales.toFixed(2)),
            totalGrossSales: Number(totalGrossSales.toFixed(2)),
            totalRefunds: Number(totalRefunds.toFixed(2)),
            totalCashRefunds: Number(totalCashRefunds.toFixed(2)),
            totalOrdersCount,
            totalOpeningFloat: Number(totalOpeningFloat.toFixed(2)),
            totalExpectedCash: Number(totalExpectedCash.toFixed(2)),
            totalActualCountedCash: Number(totalActualCountedCash.toFixed(2)),
            totalDiscrepancy: Number(totalDiscrepancy.toFixed(2)),
        };

        return res.status(200).json({
            success: true,
            registerShiftSummary: formattedShifts,
            shifts: formattedShifts,
            data: formattedShifts,
            totalRecords,
            totalPages,
            currentPage: page,
            pageSize,
            overallTotals,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getRegisterShiftReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getRegisterShiftReport,
};