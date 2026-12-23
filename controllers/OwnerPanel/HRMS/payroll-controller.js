const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const EmployeeAttendance = require("../../../models/Owner/HRMS/employee-attendance-model");
const ShiftSchedule = require("../../../models/Owner/HRMS/shift-schedule-model");
const LeaveRequest = require("../../../models/Owner/HRMS/leave-request-model");
const PayrollRun = require("../../../models/Owner/HRMS/payroll-run-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { findOwnerSafely, findBranchSafely, resolveOwnerIdFromRequest } = require("../../../utils/attendanceHelper");
const { computeShiftNetMinutes } = require("../../../utils/shiftHelper");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const { resolveOrderActorIdentity } = require("../../../utils/orderAttributionHelper");
const { resolveEmployeePayFrequency } = require("../../../utils/staffPayHelper");
const {
    PAYROLL_FREQUENCIES,
    generatePayrollRunId,
    enumerateDatesInRange,
    countOverlappingUnpaidLeaveDays,
    computePayrollEntry,
    recalculateEntryAdjustments,
    computePayrollRunTotals,
} = require("../../../utils/payrollHelper");

const resolveOwnerPayrollContext = async (req, rawOwnerId, rawBranchId = null) => {
    const owner = await findOwnerSafely(Owner(req.db), rawOwnerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(req, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const requiredPermission = req.method === "GET" ? "view_payroll" : "run_payroll";
    const permError = await verifyManagerPermission(req, ownerDbConnection, requiredPermission);
    if (permError) return permError;

    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.model("Branches", Branch);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear);

    const [branch, miscSetting, activeFy] = await Promise.all([
        rawBranchId ? findBranchSafely(BranchModel, rawBranchId) : Promise.resolve(null),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        FiscalYearModel.findOne({ ownerid: owner.ownerid, status: "Active" }).lean(),
    ]);

    if (rawBranchId && !branch) {
        return { errorStatus: 404, errorMessage: "Branch not found" };
    }

    const currencyDetails = {
        currency: branch?.currency || "",
        currencysymbol: branch?.currencysymbol || "$",
        currencyposition: branch?.currencyposition || "left",
        decimal: branch?.decimal ?? 2,
        thousandseparator: branch?.thousandseparator || ",",
        decimalseparator: branch?.decimalseparator || ".",
    };

    return {
        owner,
        ownerDbConnection,
        branch,
        timeZone: miscSetting?.timeZone || "UTC",
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        fiscalyearid: activeFy?.fiscalyearid ?? null,
        currencyDetails,
    };
};

const parseEmployeeIdSet = (raw) => {
    if (raw === undefined || raw === null) return null;
    const arr = Array.isArray(raw)
        ? raw
        : String(raw)
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean);
    const nums = arr.map(Number).filter(Number.isFinite);
    return new Set(nums);
};

const evaluateTimesheetReadiness = async ({ ownerDbConnection, ownerId, branchId, startDateStr, endDateStr, timeZone, targetEmployeeIds = null }) => {
    const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

    const [rawAttendances, employees] = await Promise.all([
        AttendanceModel.find({
            ownerid: ownerId,
            branchid: branchId,
            shiftDateLocal: { $gte: startDateStr, $lte: endDateStr },
        }).lean(),
        EmployeeModel.find({ ownerid: ownerId, branchid: branchId }, { employeeid: 1, employeefirstname: 1, employeelastname: 1, role: 1 }).lean(),
    ]);

    const attendances = targetEmployeeIds
        ? rawAttendances.filter((att) => targetEmployeeIds.has(Number(att.employeeid)))
        : rawAttendances;

    const empNameMap = new Map(
        employees.map((e) => [
            Number(e.employeeid),
            `${e.employeefirstname || ""} ${e.employeelastname || ""}`.trim() || `Employee #${e.employeeid}`,
        ])
    );

    const summary = {
        totalRecords: attendances.length,
        approvedUnlockedCount: 0,
        clockedOutCount: 0,
        needsReviewCount: 0,
        openPunchCount: 0,
        lockedCount: 0,
        warnings: [],
        flaggedRecords: [],
    };

    for (const att of attendances) {
        if (att.status === "approved" && !att.payrollRunId) {
            summary.approvedUnlockedCount += 1;
        } else if (att.status === "locked" || att.payrollRunId) {
            summary.lockedCount += 1;
        } else if (att.status === "clocked_out") {
            summary.clockedOutCount += 1;
            summary.flaggedRecords.push({
                attendanceId: att.attendanceId,
                employeeid: att.employeeid,
                employeeName: empNameMap.get(Number(att.employeeid)) || `Employee #${att.employeeid}`,
                shiftDateLocal: att.shiftDateLocal,
                status: att.status,
            });
        } else if (att.status === "needs_review") {
            summary.needsReviewCount += 1;
            summary.flaggedRecords.push({
                attendanceId: att.attendanceId,
                employeeid: att.employeeid,
                employeeName: empNameMap.get(Number(att.employeeid)) || `Employee #${att.employeeid}`,
                shiftDateLocal: att.shiftDateLocal,
                status: att.status,
            });
        } else if (att.status === "clocked_in" || att.status === "on_break") {
            summary.openPunchCount += 1;
            summary.flaggedRecords.push({
                attendanceId: att.attendanceId,
                employeeid: att.employeeid,
                employeeName: empNameMap.get(Number(att.employeeid)) || `Employee #${att.employeeid}`,
                shiftDateLocal: att.shiftDateLocal,
                status: att.status,
            });
        }
    }

    if (summary.openPunchCount > 0) {
        summary.warnings.push(`${summary.openPunchCount} shift(s) still clocked in or on break.`);
    }
    if (summary.needsReviewCount > 0) {
        summary.warnings.push(`${summary.needsReviewCount} attendance log(s) require manager review.`);
    }
    if (summary.clockedOutCount > 0) {
        summary.warnings.push(`${summary.clockedOutCount} clocked-out timesheet(s) await approval.`);
    }
    if (summary.lockedCount > 0) {
        summary.warnings.push(`${summary.lockedCount} already locked record(s) will be skipped to prevent double pay.`);
    }

    summary.readyToGenerate =
        summary.openPunchCount === 0 &&
        summary.needsReviewCount === 0 &&
        summary.clockedOutCount === 0;
    summary.timeZone = timeZone;
    return summary;
};

const get_payroll_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerPayrollContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const EmployeeModel = ctx.ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ctx.ownerDbConnection.models.EmployeePayProfile ||
            ctx.ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

        const [employees, payProfiles] = await Promise.all([
            EmployeeModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid, status: true })
                .sort({ employeefirstname: 1, employeelastname: 1 })
                .lean(),
            PayProfileModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid }).lean(),
        ]);

        const payProfileMap = new Map(payProfiles.map((p) => [Number(p.employeeid), p]));
        const list = employees.map((emp) => {
            const eid = Number(emp.employeeid);
            const profile = payProfileMap.get(eid) || {};
            return {
                employeeid: eid,
                empid: emp.empid || "",
                employeeName: `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim() || `Employee #${eid}`,
                role: emp.role || "",
                payType: profile?.payType || "hourly",
                baseRate: Number(profile?.baseRate || 0),
                payFrequency: resolveEmployeePayFrequency(profile),
            };
        });

        return res.status(200).json({
            employees: list,
            currencyDetails: ctx.currencyDetails,
        });
    } catch (error) {
        console.error("Error fetching payroll employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_payroll_readiness = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { periodStartDate, periodEndDate, frequency, employeeIds } = req.query;
        const ctx = await resolveOwnerPayrollContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const range = enumerateDatesInRange(periodStartDate, periodEndDate, ctx.timeZone);
        if (!range) {
            return res.status(400).json({ message: "Valid periodStartDate and periodEndDate (YYYY-MM-DD) are required" });
        }

        let targetEmployeeIds = parseEmployeeIdSet(employeeIds);
        const cleanFreq = String(frequency || "").trim().toLowerCase();
        if (!targetEmployeeIds && PAYROLL_FREQUENCIES.includes(cleanFreq)) {
            const EmployeeModel = ctx.ownerDbConnection.model("Employee", Employee_Owner);
            const PayProfileModel =
                ctx.ownerDbConnection.models.EmployeePayProfile ||
                ctx.ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
            const [emps, profiles] = await Promise.all([
                EmployeeModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid, status: true }, { employeeid: 1 }).lean(),
                PayProfileModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid }).lean(),
            ]);
            const pMap = new Map(profiles.map((p) => [Number(p.employeeid), p]));
            targetEmployeeIds = new Set(
                emps
                    .map((e) => Number(e.employeeid))
                    .filter((eid) => resolveEmployeePayFrequency(pMap.get(eid) || {}) === cleanFreq)
            );
        }

        const readiness = await evaluateTimesheetReadiness({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            branchId: ctx.branch.branchid,
            startDateStr: range.startDateStr,
            endDateStr: range.endDateStr,
            timeZone: ctx.timeZone,
            targetEmployeeIds,
        });

        return res.status(200).json({
            ...readiness,
            periodStartDate: range.startDateStr,
            periodEndDate: range.endDateStr,
            workingDaysInPeriod: range.workingDaysInPeriod,
            currencyDetails: ctx.currencyDetails,
        });
    } catch (error) {
        console.error("Error checking payroll readiness:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const generate_draft_payroll = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { periodStartDate, periodEndDate, frequency = "monthly", periodName, employeeIds } = req.body || {};

        const ctx = await resolveOwnerPayrollContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const range = enumerateDatesInRange(periodStartDate, periodEndDate, ctx.timeZone);
        if (!range) {
            return res.status(400).json({ message: "Valid periodStartDate and periodEndDate (YYYY-MM-DD) are required" });
        }

        const hasExplicitEmployeeIds = employeeIds !== undefined;
        const selectedIdSet = hasExplicitEmployeeIds ? parseEmployeeIdSet(employeeIds) : null;
        if (hasExplicitEmployeeIds && (!selectedIdSet || selectedIdSet.size === 0)) {
            return res.status(400).json({ message: "Select at least one employee for this payroll run" });
        }

        const cleanFreq = PAYROLL_FREQUENCIES.includes(String(frequency || "").toLowerCase())
            ? String(frequency).toLowerCase()
            : "monthly";
        const defaultName = `${moment.tz(range.startDateStr, "YYYY-MM-DD", ctx.timeZone).format("MMM D")} - ${moment.tz(range.endDateStr, "YYYY-MM-DD", ctx.timeZone).format("MMM D, YYYY")}`;
        const finalPeriodName = String(periodName || defaultName).trim();

        const EmployeeModel = ctx.ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ctx.ownerDbConnection.models.EmployeePayProfile ||
            ctx.ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const AttendanceModel = ctx.ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const ShiftScheduleModel =
            ctx.ownerDbConnection.models.ShiftSchedule ||
            ctx.ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ctx.ownerDbConnection.models.LeaveRequest ||
            ctx.ownerDbConnection.model("LeaveRequest", LeaveRequest);
        const PayrollRunModel =
            ctx.ownerDbConnection.models.PayrollRun ||
            ctx.ownerDbConnection.model("PayrollRun", PayrollRun);

        const [employees, payProfiles, approvedAttendances, shifts, leaveRequests, overlappingRuns] = await Promise.all([
            EmployeeModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid, status: true }).lean(),
            PayProfileModel.find({ ownerid: ctx.owner.ownerid, branchid: ctx.branch.branchid }).lean(),
            AttendanceModel.find({
                ownerid: ctx.owner.ownerid,
                branchid: ctx.branch.branchid,
                status: "approved",
                payrollRunId: null,
                shiftDateLocal: { $gte: range.startDateStr, $lte: range.endDateStr },
            }).lean(),
            ShiftScheduleModel.find({
                branchid: ctx.branch.branchid,
                shiftDate: { $gte: range.startDateStr, $lte: range.endDateStr },
                status: { $in: ["published", "swap_requested"] },
            }).lean(),
            LeaveRequestModel.find({
                branchid: ctx.branch.branchid,
                status: "approved",
                leaveType: "unpaid_leave",
                startDate: { $lte: range.endDateStr },
                endDate: { $gte: range.startDateStr },
            }).lean(),
            PayrollRunModel.find({
                ownerid: ctx.owner.ownerid,
                branchid: ctx.branch.branchid,
                status: { $in: ["finalized", "paid"] },
                periodStartDate: { $lte: range.endDateStr },
                periodEndDate: { $gte: range.startDateStr },
            }).select("payrollRunId entries.employeeid entries.payType").lean(),
        ]);

        const alreadyPaidSalariedIds = new Set();
        for (const prevRun of overlappingRuns || []) {
            for (const ent of prevRun.entries || []) {
                if (ent.payType === "monthly_salary") {
                    alreadyPaidSalariedIds.add(Number(ent.employeeid));
                }
            }
        }

        const payProfileMap = new Map(payProfiles.map((p) => [Number(p.employeeid), p]));

        const targetEmployeeIds = new Set(
            employees
                .filter((emp) => {
                    const eid = Number(emp.employeeid);
                    if (selectedIdSet) return selectedIdSet.has(eid);
                    return resolveEmployeePayFrequency(payProfileMap.get(eid) || {}) === cleanFreq;
                })
                .map((emp) => Number(emp.employeeid))
        );

        const readiness = await evaluateTimesheetReadiness({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            branchId: ctx.branch.branchid,
            startDateStr: range.startDateStr,
            endDateStr: range.endDateStr,
            timeZone: ctx.timeZone,
            targetEmployeeIds,
        });

        const attendanceByEmp = new Map();
        for (const att of approvedAttendances) {
            const eid = Number(att.employeeid);
            if (!attendanceByEmp.has(eid)) attendanceByEmp.set(eid, []);
            attendanceByEmp.get(eid).push(att);
        }

        const scheduledMinsByEmp = new Map();
        for (const sh of shifts) {
            const eid = Number(sh.employeeid);
            const mins = computeShiftNetMinutes(sh.startUtc, sh.endUtc, sh.breakMinutes);
            scheduledMinsByEmp.set(eid, (scheduledMinsByEmp.get(eid) || 0) + mins);
        }

        const leavesByEmp = new Map();
        for (const lv of leaveRequests) {
            const eid = Number(lv.employeeid);
            if (!leavesByEmp.has(eid)) leavesByEmp.set(eid, []);
            leavesByEmp.get(eid).push(lv);
        }

        const decimalPlaces = ctx.currencyDetails?.decimal ?? 2;
        const entries = [];

        for (const emp of employees) {
            const eid = Number(emp.employeeid);
            if (!targetEmployeeIds.has(eid)) {
                continue;
            }
            const payProfile = payProfileMap.get(eid) || {};
            const empAtts = attendanceByEmp.get(eid) || [];
            const empSchedMins = scheduledMinsByEmp.get(eid) || 0;
            const unpaidLeaveDays = countOverlappingUnpaidLeaveDays(
                leavesByEmp.get(eid) || [],
                range.startDateStr,
                range.endDateStr,
                ctx.timeZone
            );

            // Include hourly/daily staff with approved hours or scheduled shifts (or when explicitly selected), or salaried staff not yet paid for an overlapping period
            const isMonthlySalary = payProfile?.payType === "monthly_salary";
            if (isMonthlySalary && alreadyPaidSalariedIds.has(eid)) {
                continue;
            }
            const hasHourlyActivity = empAtts.length > 0 || empSchedMins > 0;
            const isSalariedConfigured = isMonthlySalary && Number(payProfile?.baseRate || 0) > 0;
            if (!selectedIdSet && !hasHourlyActivity && !isSalariedConfigured) {
                continue;
            }

            entries.push(
                computePayrollEntry({
                    employee: emp,
                    payProfile,
                    attendances: empAtts,
                    scheduledMinutes: empSchedMins,
                    unpaidLeaveDays,
                    workingDaysInPeriod: range.workingDaysInPeriod,
                    decimalPlaces,
                })
            );
        }

        if (entries.length === 0) {
            return res.status(400).json({
                message: "No approved timesheets or active salaried employees found for the selected period",
                readiness,
            });
        }

        const { actorId, actorName } = resolveOrderActorIdentity(req, ctx.owner);
        const now = new Date().toISOString();
        const totals = computePayrollRunTotals(entries, decimalPlaces);

        const createdRun = await PayrollRunModel.create({
            payrollRunId: generatePayrollRunId(ctx.branch.branchid),
            ownerid: ctx.owner.ownerid,
            businessid: ctx.branch.businessid || null,
            branchid: ctx.branch.branchid,
            fiscalyearid: ctx.fiscalyearid,
            periodName: finalPeriodName,
            periodStartDate: range.startDateStr,
            periodEndDate: range.endDateStr,
            frequency: cleanFreq,
            status: "draft",
            entries,
            totals,
            createdBy: actorId,
            createdByName: actorName,
            createdAt: now,
            updatedAt: now,
        });

        return res.status(201).json({
            message: "Draft payroll run generated successfully",
            payrollRun: createdRun,
            readiness,
            currencyDetails: ctx.currencyDetails,
        });
    } catch (error) {
        console.error("Error generating draft payroll:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const list_payroll_runs = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { status, search } = req.query;
        const ctx = await resolveOwnerPayrollContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const PayrollRunModel =
            ctx.ownerDbConnection.models.PayrollRun ||
            ctx.ownerDbConnection.model("PayrollRun", PayrollRun);

        const filter = {
            ownerid: ctx.owner.ownerid,
            branchid: ctx.branch.branchid,
        };
        if (status && status !== "all") {
            filter.status = String(status).toLowerCase();
        }
        if (search && String(search).trim()) {
            const q = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            filter.$or = [
                { payrollRunId: { $regex: q, $options: "i" } },
                { periodName: { $regex: q, $options: "i" } },
            ];
        }

        const runs = await PayrollRunModel.find(filter).sort({ createdAt: -1 }).lean();

        return res.status(200).json({
            runs,
            currencyDetails: ctx.currencyDetails,
            dateFormat: ctx.dateFormat,
            timeZone: ctx.timeZone,
        });
    } catch (error) {
        console.error("Error listing payroll runs:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const resolvePayrollRunDoc = async (req, payrollRunId) => {
    const rawOwnerId = await resolveOwnerIdFromRequest(req);
    if (!rawOwnerId) return { errorStatus: 400, errorMessage: "ownerId is required" };

    const ctx = await resolveOwnerPayrollContext(req, rawOwnerId, null);
    if (ctx.errorStatus) return ctx;

    const PayrollRunModel =
        ctx.ownerDbConnection.models.PayrollRun ||
        ctx.ownerDbConnection.model("PayrollRun", PayrollRun);
    const run = await PayrollRunModel.findOne({ ownerid: ctx.owner.ownerid, payrollRunId });
    if (!run) return { errorStatus: 404, errorMessage: "Payroll run not found" };

    const BranchModel = ctx.ownerDbConnection.models.Branches || ctx.ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, run.branchid);
    const currencyDetails = {
        currency: branch?.currency || "",
        currencysymbol: branch?.currencysymbol || "$",
        currencyposition: branch?.currencyposition || "left",
        decimal: branch?.decimal ?? 2,
        thousandseparator: branch?.thousandseparator || ",",
        decimalseparator: branch?.decimalseparator || ".",
    };

    return { ...ctx, branch, currencyDetails, PayrollRunModel, run };
};

const update_payroll_entry = async (req, res) => {
    try {
        const resolved = await resolvePayrollRunDoc(req, req.params.payrollRunId);
        if (resolved.errorStatus) return res.status(resolved.errorStatus).json({ message: resolved.errorMessage });

        const { run, currencyDetails } = resolved;
        if (run.status !== "draft") {
            return res.status(409).json({ message: "Only draft payroll runs can be edited" });
        }

        const targetEmpId = Number(req.params.employeeId);
        const idx = (run.entries || []).findIndex((e) => Number(e.employeeid) === targetEmpId);
        if (idx === -1) {
            return res.status(404).json({ message: "Employee entry not found in this payroll run" });
        }

        const dec = currencyDetails?.decimal ?? 2;
        const updatedEntry = recalculateEntryAdjustments(run.entries[idx], req.body || {}, dec);
        run.entries[idx] = updatedEntry;
        run.totals = computePayrollRunTotals(run.entries, dec);
        run.updatedAt = new Date().toISOString();
        run.markModified("entries");
        run.markModified("totals");
        await run.save();

        return res.status(200).json({
            message: "Payroll entry updated",
            entry: run.entries[idx],
            payrollRun: run,
        });
    } catch (error) {
        console.error("Error updating payroll entry:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const finalize_payroll_run = async (req, res) => {
    try {
        const resolved = await resolvePayrollRunDoc(req, req.params.payrollRunId);
        if (resolved.errorStatus) return res.status(resolved.errorStatus).json({ message: resolved.errorMessage });

        const { run, ownerDbConnection, owner, PayrollRunModel } = resolved;
        if (run.status !== "draft") {
            return res.status(409).json({ message: `Payroll run is already ${run.status}` });
        }

        // Guard against double-paying salaried employees without attendance logs across overlapping finalized runs
        const salariedEmpIds = (run.entries || [])
            .filter((e) => e.payType === "monthly_salary" && (!Array.isArray(e.attendanceIds) || e.attendanceIds.length === 0))
            .map((e) => Number(e.employeeid));
        if (salariedEmpIds.length > 0) {
            const overlappingFinalized = await PayrollRunModel.find({
                ownerid: owner.ownerid,
                branchid: run.branchid,
                payrollRunId: { $ne: run.payrollRunId },
                status: { $in: ["finalized", "paid"] },
                periodStartDate: { $lte: run.periodEndDate },
                periodEndDate: { $gte: run.periodStartDate },
                "entries.employeeid": { $in: salariedEmpIds },
            }).select("payrollRunId").lean();
            if (overlappingFinalized.length > 0) {
                return res.status(409).json({
                    message: `Salaried employee(s) in this run were already finalized/paid in overlapping payroll run (${overlappingFinalized[0].payrollRunId})`,
                });
            }
        }

        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const allAttendanceIds = (run.entries || []).flatMap((e) => e.attendanceIds || []);

        if (allAttendanceIds.length > 0) {
            const conflicting = await AttendanceModel.countDocuments({
                _id: { $in: allAttendanceIds },
                $or: [{ status: "locked" }, { payrollRunId: { $ne: null } }],
            });
            if (conflicting > 0) {
                return res.status(409).json({
                    message: `${conflicting} timesheet record(s) in this draft were already locked by another payroll run`,
                });
            }
        }

        const { actorId, actorName } = resolveOrderActorIdentity(req, owner);
        const now = new Date().toISOString();

        if (allAttendanceIds.length > 0) {
            await AttendanceModel.updateMany(
                { _id: { $in: allAttendanceIds } },
                { $set: { status: "locked", payrollRunId: run.payrollRunId, updatedAt: now } }
            );
        }

        run.status = "finalized";
        run.finalizedBy = actorId;
        run.finalizedByName = actorName;
        run.finalizedAtUtc = now;
        run.updatedAt = now;
        await run.save();

        return res.status(200).json({
            message: "Payroll run finalized and included timesheets locked",
            payrollRun: run,
            lockedAttendanceCount: allAttendanceIds.length,
        });
    } catch (error) {
        console.error("Error finalizing payroll run:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const mark_payroll_paid = async (req, res) => {
    try {
        const resolved = await resolvePayrollRunDoc(req, req.params.payrollRunId);
        if (resolved.errorStatus) return res.status(resolved.errorStatus).json({ message: resolved.errorMessage });

        const { run, owner } = resolved;
        if (run.status === "paid") {
            return res.status(200).json({ message: "Payroll run already marked as paid", payrollRun: run });
        }
        if (run.status !== "finalized") {
            return res.status(409).json({ message: "Payroll run must be finalized before marking as paid" });
        }

        const { actorId, actorName } = resolveOrderActorIdentity(req, owner);
        const now = new Date().toISOString();

        run.status = "paid";
        run.paidBy = actorId;
        run.paidByName = actorName;
        run.paidAtUtc = now;
        run.updatedAt = now;
        await run.save();

        return res.status(200).json({
            message: "Payroll run marked as paid",
            payrollRun: run,
        });
    } catch (error) {
        console.error("Error marking payroll paid:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_draft_payroll = async (req, res) => {
    try {
        const resolved = await resolvePayrollRunDoc(req, req.params.payrollRunId);
        if (resolved.errorStatus) return res.status(resolved.errorStatus).json({ message: resolved.errorMessage });

        const { run, PayrollRunModel } = resolved;
        if (run.status !== "draft") {
            return res.status(409).json({ message: "Finalized or paid payroll runs cannot be deleted" });
        }

        await PayrollRunModel.deleteOne({ _id: run._id });
        return res.status(200).json({ message: "Draft payroll run deleted successfully" });
    } catch (error) {
        console.error("Error deleting draft payroll run:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const export_bank_csv = async (req, res) => {
    try {
        const resolved = await resolvePayrollRunDoc(req, req.params.payrollRunId);
        if (resolved.errorStatus) return res.status(resolved.errorStatus).json({ message: resolved.errorMessage });

        const { run, currencyDetails } = resolved;
        const escapeCsv = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

        const headers = [
            "Payroll Run ID",
            "Period",
            "Employee ID",
            "Employee Name",
            "Role",
            "Account Holder",
            "Bank Name",
            "Account / IBAN",
            "Regular Pay",
            "Overtime Pay",
            "Bonuses",
            "Gross Pay",
            "Tax Amount",
            "Other Deductions",
            "Net Pay",
            "Currency",
            "Status",
        ];

        const dec = currencyDetails?.decimal ?? 2;
        const lines = [
            headers.map(escapeCsv).join(","),
            ...(run.entries || []).map((e) =>
                [
                    run.payrollRunId,
                    run.periodName,
                    e.empid || e.employeeid,
                    e.employeeName,
                    e.role,
                    e.bankAccountMeta?.accountHolder || e.employeeName,
                    e.bankAccountMeta?.bankName || "",
                    e.bankAccountMeta?.ibanOrAccountNo || "",
                    Number(e.regularPay || 0).toFixed(dec),
                    Number(e.overtimePay || 0).toFixed(dec),
                    Number(e.bonuses || 0).toFixed(dec),
                    Number(e.grossPay || 0).toFixed(dec),
                    Number(e.taxAmount || 0).toFixed(dec),
                    Number(e.advanceOrOtherDeduction || 0).toFixed(dec),
                    Number(e.netPay || 0).toFixed(dec),
                    currencyDetails?.currency || currencyDetails?.currencysymbol || "",
                    run.status,
                ]
                    .map(escapeCsv)
                    .join(",")
            ),
        ];

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="bank_payout_${run.payrollRunId}.csv"`);
        return res.status(200).send("\uFEFF" + lines.join("\n"));
    } catch (error) {
        console.error("Error exporting payroll bank CSV:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_payroll_employees,
    get_payroll_readiness,
    generate_draft_payroll,
    list_payroll_runs,
    update_payroll_entry,
    finalize_payroll_run,
    mark_payroll_paid,
    delete_draft_payroll,
    export_bank_csv,
};
