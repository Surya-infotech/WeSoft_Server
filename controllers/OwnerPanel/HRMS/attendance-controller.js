const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const EmployeeAttendance = require("../../../models/Owner/HRMS/employee-attendance-model");
const ShiftSchedule = require("../../../models/Owner/HRMS/shift-schedule-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const { normalizeLaborSettings } = require("../../../utils/staffPayHelper");
const {
    ATTENDANCE_STATUSES,
    findOwnerSafely,
    findBranchSafely,
    computeAttendanceTotals,
    buildAuditSnapshot,
    formatDateInTimeZone,
    isAttendanceLocked,
    resolveShiftDateLocal,
    resolveOwnerIdFromRequest,
} = require("../../../utils/attendanceHelper");

const resolveOwnerAttendanceContext = async (req, rawOwnerId, rawBranchId = null) => {
    const owner = await findOwnerSafely(Owner(req.db), rawOwnerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(req, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const requiredPermission = req.method === "GET" ? "view_timesheets" : "edit_timesheets";
    const permError = await verifyManagerPermission(req, ownerDbConnection, requiredPermission);
    if (permError) return permError;

    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
    const timeZone = miscSetting?.timeZone || "UTC";

    let branch = null;
    let laborSettings = normalizeLaborSettings({});
    if (rawBranchId) {
        branch = await findBranchSafely(BranchModel, rawBranchId);
        if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();
        laborSettings = normalizeLaborSettings(branchSetting?.laborSettings || {});
    }

    return {
        owner,
        ownerDbConnection,
        branch,
        laborSettings,
        timeZone,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "HH:mm",
    };
};

const getActorName = (req) => {
    if (!req.user) return "Owner";
    if (req.user.employeefirstname || req.user.employeelastname) {
        return `${req.user.employeefirstname || ""} ${req.user.employeelastname || ""}`.trim();
    }
    return req.user.ownername || req.user.name || req.user.email || "Owner";
};

const getActorId = (req) => {
    if (!req.user) return "";
    return String(req.user.employeeid || req.user.ownerid || req.user._id || "");
};

const queryTimesheetRows = async ({
    ownerDbConnection,
    branch,
    timeZone,
    laborSettings,
    fromDate,
    toDate,
    employeeId,
    role,
    status,
    search,
}) => {
    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
    const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
    const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

    const employees = await EmployeeModel.find({ branchid: branch.branchid }).lean();
    const employeeMap = new Map(employees.map((e) => [Number(e.employeeid), e]));

    const payProfiles = await PayProfileModel.find({ branchid: branch.branchid }).lean();
    const payProfileMap = new Map(payProfiles.map((p) => [Number(p.employeeid), p]));

    const filter = { branchid: branch.branchid };

    if (fromDate || toDate) {
        const range = {};
        const localDateRange = {};
        if (fromDate) {
            const fromStr = String(fromDate).slice(0, 10);
            range.$gte = moment.tz(fromStr, "YYYY-MM-DD", timeZone).startOf("day").utc().toISOString();
            localDateRange.$gte = fromStr;
        }
        if (toDate) {
            const toStr = String(toDate).slice(0, 10);
            range.$lte = moment.tz(toStr, "YYYY-MM-DD", timeZone).endOf("day").utc().toISOString();
            localDateRange.$lte = toStr;
        }
        filter.$or = [
            { shiftDateLocal: localDateRange },
            { shiftDateLocal: { $in: [null, ""] }, clockInUtc: range },
        ];
    }

    if (employeeId && employeeId !== "all") {
        filter.employeeid = Number(employeeId);
    }

    if (status && status !== "all" && ATTENDANCE_STATUSES.includes(status)) {
        filter.status = status;
    }

    const rawRecords = await AttendanceModel.find(filter).sort({ clockInUtc: -1 }).lean();
    const now = new Date().toISOString();
    const searchLower = search ? String(search).trim().toLowerCase() : "";
    const roleLower = role && role !== "all" ? String(role).trim().toLowerCase() : "";

    const records = [];
    const summary = {
        totalRecords: 0,
        clockedInCount: 0,
        onBreakCount: 0,
        clockedOutCount: 0,
        needsReviewCount: 0,
        approvedCount: 0,
        lockedCount: 0,
        totalWorkedMinutes: 0,
        totalOvertimeMinutes: 0,
    };

    for (const row of rawRecords) {
        const emp = employeeMap.get(Number(row.employeeid)) || {};
        const empName = `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim() || `Employee #${row.employeeid}`;
        const empRole = emp.role || "";
        const empCode = emp.empid || "";

        if (roleLower && empRole.toLowerCase() !== roleLower) continue;

        if (searchLower) {
            const haystack = `${empName} ${empCode} ${empRole} ${row.attendanceId} ${row.shiftDateLocal}`.toLowerCase();
            if (!haystack.includes(searchLower)) continue;
        }

        let totalWorkedMinutes = Number(row.totalWorkedMinutes || 0);
        let regularMinutes = Number(row.regularMinutes || 0);
        let overtimeMinutes = Number(row.overtimeMinutes || 0);
        let paidBreakMinutes = Number(row.paidBreakMinutes || 0);
        let unpaidBreakMinutes = Number(row.unpaidBreakMinutes || 0);

        if (row.status === "clocked_in" || row.status === "on_break") {
            const live = computeAttendanceTotals({
                clockInUtc: row.clockInUtc,
                clockOutUtc: now,
                breaks: row.breaks || [],
                laborSettings,
                payProfile: payProfileMap.get(Number(row.employeeid)) || {},
            });
            totalWorkedMinutes = live.totalWorkedMinutes;
            regularMinutes = live.regularMinutes;
            overtimeMinutes = live.overtimeMinutes;
            paidBreakMinutes = live.paidBreakMinutes;
            unpaidBreakMinutes = live.unpaidBreakMinutes;
        }

        summary.totalRecords += 1;
        if (row.status === "clocked_in") summary.clockedInCount += 1;
        else if (row.status === "on_break") summary.onBreakCount += 1;
        else if (row.status === "clocked_out") summary.clockedOutCount += 1;
        else if (row.status === "needs_review") summary.needsReviewCount += 1;
        else if (row.status === "approved") summary.approvedCount += 1;
        else if (row.status === "locked") summary.lockedCount += 1;

        summary.totalWorkedMinutes += totalWorkedMinutes;
        summary.totalOvertimeMinutes += overtimeMinutes;

        records.push({
            ...row,
            employeeName: empName,
            empid: empCode,
            role: empRole,
            profileurl: emp.profileurl || "",
            totalWorkedMinutes,
            regularMinutes,
            overtimeMinutes,
            paidBreakMinutes,
            unpaidBreakMinutes,
            clockInLocal: formatDateInTimeZone(row.clockInUtc, timeZone, "YYYY-MM-DD HH:mm"),
            clockOutLocal: row.clockOutUtc ? formatDateInTimeZone(row.clockOutUtc, timeZone, "YYYY-MM-DD HH:mm") : "",
        });
    }

    const branchEmployees = employees
        .map((e) => ({
            employeeid: e.employeeid,
            empid: e.empid || "",
            employeeName: `${e.employeefirstname || ""} ${e.employeelastname || ""}`.trim(),
            role: e.role || "",
            status: Boolean(e.status),
        }))
        .sort((a, b) => a.employeeName.localeCompare(b.employeeName));

    return { summary, records, employees: branchEmployees };
};

const get_timesheets = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerAttendanceContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { fromDate, toDate, employeeId, role, status, search } = req.query;
        const result = await queryTimesheetRows({
            ownerDbConnection: ctx.ownerDbConnection,
            branch: ctx.branch,
            timeZone: ctx.timeZone,
            laborSettings: ctx.laborSettings,
            fromDate,
            toDate,
            employeeId,
            role,
            status,
            search,
        });

        return res.status(200).json({
            branchid: ctx.branch.branchid,
            branchname: ctx.branch.branchname,
            timeZone: ctx.timeZone,
            dateFormat: ctx.dateFormat,
            timeFormat: ctx.timeFormat,
            ...result,
        });
    } catch (error) {
        console.log("Error fetching timesheets:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const adjust_timesheet = async (req, res) => {
    try {
        const attendanceId = req.params.attendanceId;
        const rawOwnerId = await resolveOwnerIdFromRequest(req);
        if (!rawOwnerId) {
            return res.status(400).json({ message: "ownerId is required" });
        }

        const reason = String(req.body?.reason || "").trim();
        if (!reason) {
            return res.status(400).json({ message: "Edit reason is required to adjust a timesheet" });
        }

        const ctx = await resolveOwnerAttendanceContext(req, rawOwnerId, null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, timeZone } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

        const doc = await AttendanceModel.findOne({ attendanceId });
        if (!doc) {
            return res.status(404).json({ message: "Attendance record not found" });
        }
        if (isAttendanceLocked(doc)) {
            return res.status(409).json({ message: "Locked timesheet records included in a finalized payroll cannot be edited" });
        }

        const before = buildAuditSnapshot(doc);
        const nextClockIn = req.body?.clockInUtc ? new Date(req.body.clockInUtc) : new Date(doc.clockInUtc);
        if (isNaN(nextClockIn.getTime())) {
            return res.status(400).json({ message: "Invalid clockInUtc timestamp" });
        }

        let nextClockOut = doc.clockOutUtc ? new Date(doc.clockOutUtc) : null;
        if (req.body?.clockOutUtc !== undefined) {
            if (req.body.clockOutUtc === null || req.body.clockOutUtc === "") {
                nextClockOut = null;
            } else {
                nextClockOut = new Date(req.body.clockOutUtc);
                if (isNaN(nextClockOut.getTime())) {
                    return res.status(400).json({ message: "Invalid clockOutUtc timestamp" });
                }
            }
        }

        if (nextClockOut && nextClockOut.getTime() < nextClockIn.getTime()) {
            return res.status(400).json({ message: "Clock-out time cannot be earlier than clock-in time" });
        }

        const [branchSetting, payProfile] = await Promise.all([
            BranchSettingModel.findOne({ branchid: doc.branchid }).lean(),
            PayProfileModel.findOne({ branchid: doc.branchid, employeeid: doc.employeeid }).lean(),
        ]);
        const laborSettings = normalizeLaborSettings(branchSetting?.laborSettings || {});

        let nextBreaks = Array.isArray(req.body?.breaks) ? req.body.breaks : doc.breaks;
        if (nextClockOut) {
            nextBreaks = (nextBreaks || []).map((b) => {
                if (!b || !b.startUtc || b.endUtc) return b;
                const startMs = new Date(b.startUtc).getTime();
                return {
                    ...b,
                    endUtc: nextClockOut.toISOString(),
                    breakMinutes: Math.max(0, Math.round((nextClockOut.getTime() - startMs) / 60000)),
                };
            });
        }

        const totals = computeAttendanceTotals({
            clockInUtc: nextClockIn,
            clockOutUtc: nextClockOut,
            breaks: nextBreaks,
            laborSettings,
            payProfile: payProfile || {},
        });

        let nextStatus = doc.status;
        if (req.body?.status && ATTENDANCE_STATUSES.includes(req.body.status) && req.body.status !== "locked") {
            nextStatus = req.body.status;
        } else if (nextClockOut && (doc.status === "clocked_in" || doc.status === "on_break" || doc.status === "needs_review")) {
            nextStatus = "clocked_out";
        }

        let linkedShift = null;
        if (doc.shiftScheduleId) {
            const ShiftScheduleModel =
                ownerDbConnection.models.ShiftSchedule ||
                ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
            linkedShift = await ShiftScheduleModel.findOne({ shiftScheduleId: doc.shiftScheduleId }).lean();
        }

        const now = new Date().toISOString();
        doc.clockInUtc = nextClockIn.toISOString();
        doc.clockOutUtc = nextClockOut ? nextClockOut.toISOString() : null;
        if (linkedShift && req.body?.clockInUtc === undefined) {
            doc.shiftDateLocal = resolveShiftDateLocal(nextClockIn, linkedShift, timeZone);
        } else if (linkedShift?.startUtc && linkedShift?.endUtc) {
            const minWin = new Date(linkedShift.startUtc).getTime() - 6 * 3600000;
            const maxWin = new Date(linkedShift.endUtc).getTime();
            const inWindow = nextClockIn.getTime() >= minWin && nextClockIn.getTime() <= maxWin;
            doc.shiftDateLocal = resolveShiftDateLocal(nextClockIn, inWindow ? linkedShift : null, timeZone);
        } else {
            doc.shiftDateLocal = resolveShiftDateLocal(nextClockIn, null, timeZone);
        }
        doc.breaks = totals.normalizedBreaks;
        doc.paidBreakMinutes = totals.paidBreakMinutes;
        doc.unpaidBreakMinutes = totals.unpaidBreakMinutes;
        doc.totalWorkedMinutes = totals.totalWorkedMinutes;
        doc.regularMinutes = totals.regularMinutes;
        doc.overtimeMinutes = totals.overtimeMinutes;
        doc.status = nextStatus;
        doc.updatedAt = now;

        const after = buildAuditSnapshot(doc);
        doc.auditLogs.push({
            action: "adjust",
            editedBy: getActorId(req),
            editedByName: getActorName(req),
            reason,
            before,
            after,
            editedAtUtc: now,
        });

        await doc.save();

        return res.status(200).json({
            message: "Timesheet adjusted successfully",
            attendance: doc.toObject(),
        });
    } catch (error) {
        console.log("Error adjusting timesheet:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const approve_timesheets = async (req, res) => {
    try {
        const rawOwnerId = await resolveOwnerIdFromRequest(req);
        const attendanceIds = Array.isArray(req.body?.attendanceIds) ? req.body.attendanceIds : [];

        if (!rawOwnerId) {
            return res.status(400).json({ message: "ownerId is required" });
        }
        if (attendanceIds.length === 0) {
            return res.status(400).json({ message: "Select at least one completed timesheet to approve" });
        }

        const ctx = await resolveOwnerAttendanceContext(req, rawOwnerId, null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const AttendanceModel = ctx.ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const docs = await AttendanceModel.find({ attendanceId: { $in: attendanceIds } });

        const now = new Date().toISOString();
        const actorId = getActorId(req);
        const actorName = getActorName(req);
        const approveReason = String(req.body?.reason || "Approved for payroll").trim();

        let approvedCount = 0;
        let skippedCount = 0;
        let lockedCount = 0;

        for (const doc of docs) {
            if (isAttendanceLocked(doc)) {
                skippedCount += 1;
                lockedCount += 1;
                continue;
            }
            if (!doc.clockOutUtc || doc.status === "clocked_in" || doc.status === "on_break") {
                skippedCount += 1;
                continue;
            }
            if (doc.status === "approved") {
                continue;
            }

            const before = buildAuditSnapshot(doc);
            doc.status = "approved";
            doc.updatedAt = now;
            doc.auditLogs.push({
                action: "approve",
                editedBy: actorId,
                editedByName: actorName,
                reason: approveReason,
                before,
                after: buildAuditSnapshot(doc),
                editedAtUtc: now,
            });
            await doc.save();
            approvedCount += 1;
        }

        if (approvedCount === 0 && lockedCount > 0 && skippedCount === lockedCount) {
            return res.status(409).json({
                message: "Locked timesheet records included in a finalized payroll cannot be modified",
                approvedCount: 0,
                skippedCount,
                lockedCount,
            });
        }

        return res.status(200).json({
            message: `${approvedCount} timesheet(s) approved`,
            approvedCount,
            skippedCount,
            lockedCount,
        });
    } catch (error) {
        console.log("Error approving timesheets:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_timesheets,
    adjust_timesheet,
    approve_timesheets,
};
