const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const EmployeeCentral = require("../../../models/UserType/employee-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const EmployeeAttendance = require("../../../models/Owner/HRMS/employee-attendance-model");
const ShiftSchedule = require("../../../models/Owner/HRMS/shift-schedule-model");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { getDatabaseConnection } = require("../../../src/dbManager");
const {
    ADMIN_COOKIE_NAME,
    OWNER_COOKIE_NAME,
    EMPLOYEE_COOKIE_NAME,
    extractEmployeeTokenFromCookieOrHeader,
} = require("../../../utils/cookieConfig");
const { validateClockPin, normalizeLaborSettings } = require("../../../utils/staffPayHelper");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const {
    generateAttendanceId,
    findOwnerSafely,
    findBranchSafely,
    evaluateGeofence,
    computeBreakTotals,
    computeAttendanceTotals,
    getAllowedActions,
    verifyPinAgainstPeers,
    buildAuditSnapshot,
    isAttendanceLocked,
    resolveShiftDateLocal,
} = require("../../../utils/attendanceHelper");

const resolveJwtActor = async (req) => {
    const headerOrEmployeeToken = extractEmployeeTokenFromCookieOrHeader(req);
    const cookieToken =
        req.cookies?.[EMPLOYEE_COOKIE_NAME] ||
        req.cookies?.[OWNER_COOKIE_NAME] ||
        req.cookies?.[ADMIN_COOKIE_NAME];
    const rawToken = headerOrEmployeeToken || String(cookieToken || "").trim();
    if (!rawToken) return null;

    try {
        const decoded = jwt.verify(rawToken, process.env.JWT_KEY);
        if (decoded?.employeeId) {
            await connectEmployeeDB();
            const empDb = getEmployeeDBConnection();
            if (empDb) {
                const emp = await EmployeeCentral(empDb)
                    .findOne({ _id: decoded.employeeId, "tokens.token": rawToken })
                    .select("-password");
                if (emp) return { kind: "employee", centralEmployee: emp, decoded };
            }
        }
        return { kind: "admin_or_owner", decoded };
    } catch {
        return null;
    }
};

const getTenantContextForBranch = async ({ rawOwnerId, rawBranchId }) => {
    await connectAdminDB();
    const adminDb = getAdminDBConnection();
    const owner = await findOwnerSafely(Owner(adminDb), rawOwnerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(adminDb, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, rawBranchId);
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };

    const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear);

    const [branchSetting, miscSetting, activeFiscalYear] = await Promise.all([
        BranchSettingModel.findOne({ branchid: branch.branchid, businessid: branch.businessid }).lean(),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        FiscalYearModel.findOne({ ownerid: owner.ownerid, status: { $in: ["Active", "active"] } }).lean(),
    ]);

    let fiscalYearDoc = activeFiscalYear;
    if (!fiscalYearDoc) {
        fiscalYearDoc = await FiscalYearModel.findOne({ ownerid: owner.ownerid }).sort({ fiscalyearid: -1 }).lean();
    }

    const laborSettings = normalizeLaborSettings(branchSetting?.laborSettings || {});
    const timeZone = miscSetting?.timeZone || "UTC";

    return {
        owner,
        ownerDbConnection,
        branch,
        laborSettings,
        timeZone,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "HH:mm",
        fiscalyearid: fiscalYearDoc?.fiscalyearid || null,
    };
};

const resolveEmployeeAndTenant = async (req, { requirePin = false } = {}) => {
    const pin = req.body?.pin !== undefined ? req.body.pin : req.body?.clockPin;
    const rawOwnerId = req.body?.ownerId || req.query?.ownerId;
    const rawBranchId = req.body?.branchId || req.query?.branchId;

    const actor = await resolveJwtActor(req);

    // Path 1: Mobile App / logged-in Employee (no PIN needed unless supplied)
    if (actor?.kind === "employee" && !pin && !requirePin) {
        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection();
        const centralEmp = actor.centralEmployee;

        const job = await JobHistory(empDb).findOne({
            employeeid: centralEmp.employeeid,
            status: true,
            availabilitystatus: "Active",
        }).lean();
        if (!job) {
            return { errorStatus: 404, errorMessage: "No active branch assignment found for employee" };
        }

        const tenantCtx = await getTenantContextForBranch({
            rawOwnerId: job.ownerid,
            rawBranchId: job.branchid,
        });
        if (tenantCtx.errorStatus) return tenantCtx;

        const { ownerDbConnection, branch } = tenantCtx;
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

        const employee = await EmployeeModel.findOne({
            employeeid: centralEmp.employeeid,
            branchid: branch.branchid,
            status: true,
        }).lean();
        if (!employee) {
            return { errorStatus: 404, errorMessage: "Active branch employee record not found" };
        }

        const payProfile = await PayProfileModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
        }).lean();

        return {
            ...tenantCtx,
            employee,
            payProfile: payProfile || {},
            defaultMethod: "mobile_app",
            authMode: "jwt",
            actorRole: String(employee.role || "").trim().toLowerCase(),
        };
    }

    // Path 2: PIN-based POS Kiosk / Lookup (requires ownerId, branchId, 4-digit pin)
    if (!rawOwnerId || !rawBranchId) {
        return { errorStatus: 400, errorMessage: "ownerId and branchId are required" };
    }

    const pinCheck = validateClockPin(pin);
    if (!pinCheck.valid) {
        return { errorStatus: 400, errorMessage: pinCheck.message };
    }

    const tenantCtx = await getTenantContextForBranch({ rawOwnerId, rawBranchId });
    if (tenantCtx.errorStatus) return tenantCtx;

    const { ownerDbConnection, branch } = tenantCtx;
    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
    const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

    const matched = await verifyPinAgainstPeers(PayProfileModel, EmployeeModel, branch.branchid, pinCheck.pin);
    if (!matched.matched) {
        return { errorStatus: 401, errorMessage: "Invalid Time-Clock PIN for this branch" };
    }

    return {
        ...tenantCtx,
        employee: matched.employee,
        payProfile: matched.payProfile,
        defaultMethod: "pos_pin",
        authMode: "pin",
        actorRole: String(matched.employee?.role || "").trim().toLowerCase(),
    };
};

const formatPublicEmployee = (employee, branch) => ({
    employeeid: employee.employeeid,
    empid: employee.empid || "",
    employeeName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
    role: employee.role || "",
    profileurl: employee.profileurl || "",
    branchid: employee.branchid,
    branchname: branch?.branchname || employee.branchname || "",
});

const serializeAttendance = (doc) => {
    if (!doc) return null;
    const obj = typeof doc.toObject === "function" ? doc.toObject() : doc;
    return {
        attendanceId: obj.attendanceId,
        employeeid: obj.employeeid,
        branchid: obj.branchid,
        shiftDateLocal: obj.shiftDateLocal,
        clockInUtc: obj.clockInUtc,
        clockOutUtc: obj.clockOutUtc,
        clockInMethod: obj.clockInMethod,
        clockInGeo: obj.clockInGeo || null,
        breaks: obj.breaks || [],
        totalWorkedMinutes: obj.totalWorkedMinutes || 0,
        paidBreakMinutes: obj.paidBreakMinutes || 0,
        unpaidBreakMinutes: obj.unpaidBreakMinutes || 0,
        regularMinutes: obj.regularMinutes || 0,
        overtimeMinutes: obj.overtimeMinutes || 0,
        lateMinutes: obj.lateMinutes || 0,
        earlyLeaveMinutes: obj.earlyLeaveMinutes || 0,
        status: obj.status,
        overrideByEmployeeId: obj.overrideByEmployeeId || null,
    };
};

const findMatchingPublishedShift = async ({ ShiftScheduleModel, branchid, employeeid, now = new Date(), requestedShiftScheduleId = null }) => {
    if (requestedShiftScheduleId) {
        const direct = await ShiftScheduleModel.findOne({
            shiftScheduleId: requestedShiftScheduleId,
            branchid: Number(branchid),
            employeeid: Number(employeeid),
            status: { $in: ["published", "swap_requested"] },
        }).lean();
        if (direct) return direct;
    }

    const windowStart = new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString();
    const windowEnd = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
    const nowIso = now.toISOString();
    const candidates = await ShiftScheduleModel.find({
        branchid: Number(branchid),
        employeeid: Number(employeeid),
        status: { $in: ["published", "swap_requested"] },
        endUtc: { $gte: nowIso },
        $or: [
            { startUtc: { $gte: windowStart, $lte: windowEnd } },
            { startUtc: { $lte: nowIso }, endUtc: { $gte: nowIso } },
        ],
    })
        .sort({ startUtc: 1 })
        .lean();

    if (candidates.length === 0) return null;
    candidates.sort(
        (a, b) =>
            Math.abs(new Date(a.startUtc).getTime() - now.getTime()) -
            Math.abs(new Date(b.startUtc).getTime() - now.getTime())
    );
    return candidates[0];
};

const pin_lookup = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: true });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee, laborSettings, timeZone, dateFormat, timeFormat } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);

        const [activeAttendance, upcomingShift] = await Promise.all([
            AttendanceModel.findOne({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                status: { $in: ["clocked_in", "on_break"] },
            }).sort({ clockInUtc: -1 }).lean(),
            findMatchingPublishedShift({
                ShiftScheduleModel,
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                now: new Date(),
            }),
        ]);

        return res.status(200).json({
            employee: formatPublicEmployee(employee, branch),
            activeAttendance: serializeAttendance(activeAttendance),
            upcomingShift: upcomingShift || null,
            allowedActions: getAllowedActions(activeAttendance),
            laborSettings: {
                requireScheduleToClockIn: Boolean(laborSettings.requireScheduleToClockIn),
                earlyClockInGraceMins: Number(laborSettings.earlyClockInGraceMins || 0),
                lateClockInThresholdMins: Number(laborSettings.lateClockInThresholdMins || 0),
                enableGpsGeofence: Boolean(laborSettings.enableGpsGeofence),
                autoPaidBreakMinutes: laborSettings.autoPaidBreakMinutes || 0,
            },
            timeZone,
            dateFormat,
            timeFormat,
        });
    } catch (error) {
        console.log("Error in pin_lookup:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const my_status = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: false });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee, laborSettings, timeZone, dateFormat, timeFormat } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);

        const weekStartUtc = moment.tz(timeZone).startOf("isoWeek").utc().toISOString();
        const [activeAttendance, weekHistory, upcomingShift] = await Promise.all([
            AttendanceModel.findOne({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                status: { $in: ["clocked_in", "on_break"] },
            }).sort({ clockInUtc: -1 }).lean(),
            AttendanceModel.find({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                clockInUtc: { $gte: weekStartUtc },
            }).sort({ clockInUtc: -1 }).lean(),
            findMatchingPublishedShift({
                ShiftScheduleModel,
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                now: new Date(),
            }),
        ]);

        const nowMs = Date.now();
        let weekWorkedMinutes = 0;
        let weekRegularMinutes = 0;
        let weekOvertimeMinutes = 0;

        for (const row of weekHistory) {
            if (row.status === "clocked_in" || row.status === "on_break") {
                const live = computeAttendanceTotals({
                    clockInUtc: row.clockInUtc,
                    clockOutUtc: new Date(nowMs),
                    breaks: row.breaks || [],
                    laborSettings,
                    payProfile: ctx.payProfile,
                });
                weekWorkedMinutes += live.totalWorkedMinutes;
                weekRegularMinutes += live.regularMinutes;
                weekOvertimeMinutes += live.overtimeMinutes;
            } else {
                weekWorkedMinutes += Number(row.totalWorkedMinutes || 0);
                weekRegularMinutes += Number(row.regularMinutes || 0);
                weekOvertimeMinutes += Number(row.overtimeMinutes || 0);
            }
        }

        return res.status(200).json({
            employee: formatPublicEmployee(employee, branch),
            activeAttendance: serializeAttendance(activeAttendance),
            upcomingShift: upcomingShift || null,
            allowedActions: getAllowedActions(activeAttendance),
            laborSettings: {
                requireScheduleToClockIn: Boolean(laborSettings.requireScheduleToClockIn),
                earlyClockInGraceMins: Number(laborSettings.earlyClockInGraceMins || 0),
                lateClockInThresholdMins: Number(laborSettings.lateClockInThresholdMins || 0),
                enableGpsGeofence: Boolean(laborSettings.enableGpsGeofence),
                autoPaidBreakMinutes: laborSettings.autoPaidBreakMinutes || 0,
            },
            timeZone,
            dateFormat,
            timeFormat,
            weekSummary: {
                shiftCount: weekHistory.length,
                totalWorkedMinutes: weekWorkedMinutes,
                regularMinutes: weekRegularMinutes,
                overtimeMinutes: weekOvertimeMinutes,
            },
            weekHistory: weekHistory.map(serializeAttendance),
        });
    } catch (error) {
        console.log("Error in my_status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const clock_in = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: false });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const {
            owner,
            ownerDbConnection,
            branch,
            employee,
            laborSettings,
            timeZone,
            fiscalyearid,
            defaultMethod,
            authMode,
            actorRole,
        } = ctx;

        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

        const existingOpen = await AttendanceModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: { $in: ["clocked_in", "on_break"] },
        });
        if (existingOpen) {
            return res.status(409).json({
                message: "Employee is already clocked in",
                activeAttendance: serializeAttendance(existingOpen),
            });
        }

        let requestedMethod = defaultMethod;
        if (authMode === "jwt" && actorRole === "manager" && req.body?.clockInMethod === "manager_manual") {
            requestedMethod = "manager_manual";
        } else if (authMode === "pin") {
            requestedMethod = "pos_pin";
        } else if (authMode === "jwt") {
            requestedMethod = "mobile_app";
        }

        const geoResult = evaluateGeofence(laborSettings, req.body?.geo || req.body?.clockInGeo, requestedMethod);
        if (!geoResult.allowed) {
            return res.status(403).json({
                geofenceBlocked: true,
                message: geoResult.errorMessage,
                clockInGeo: geoResult.clockInGeo,
            });
        }

        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const now = new Date();
        const matchedShift = await findMatchingPublishedShift({
            ShiftScheduleModel,
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            now,
            requestedShiftScheduleId: req.body?.shiftScheduleId || null,
        });

        let lateMinutes = 0;
        let requiresOverride = false;
        let overrideReasonPrompt = "";

        if (matchedShift) {
            const shiftStartMs = new Date(matchedShift.startUtc).getTime();
            const earlyMinutes = Math.round((shiftStartMs - now.getTime()) / 60000);
            const rawLateMinutes = Math.round((now.getTime() - shiftStartMs) / 60000);
            const earlyGrace = Math.max(0, Number(laborSettings.earlyClockInGraceMins || 0));
            const lateThreshold = Math.max(0, Number(laborSettings.lateClockInThresholdMins || 0));

            if (earlyMinutes > earlyGrace) {
                requiresOverride = true;
                overrideReasonPrompt = `Early clock-in (${earlyMinutes}m early, allowed grace ${earlyGrace}m) requires Manager PIN override`;
            }
            if (rawLateMinutes > lateThreshold) {
                lateMinutes = rawLateMinutes;
            }
        } else if (laborSettings.requireScheduleToClockIn) {
            requiresOverride = true;
            overrideReasonPrompt = "Manager PIN override required to clock in without a scheduled shift";
        }

        let overrideByEmployeeId = null;
        let overrideByName = "";
        if (requiresOverride && requestedMethod !== "manager_manual") {
            const isSelfManager = String(employee.role || "").trim().toLowerCase() === "manager";
            if (!isSelfManager) {
                const rawOverridePin = req.body?.managerPin;
                if (!rawOverridePin) {
                    return res.status(403).json({
                        requiresManagerOverride: true,
                        message: overrideReasonPrompt,
                    });
                }
                const overridePinCheck = validateClockPin(rawOverridePin);
                if (!overridePinCheck.valid) {
                    return res.status(400).json({
                        requiresManagerOverride: true,
                        message: overridePinCheck.message,
                    });
                }
                const managerMatch = await verifyPinAgainstPeers(
                    PayProfileModel,
                    EmployeeModel,
                    branch.branchid,
                    overridePinCheck.pin,
                    { managerOnly: true }
                );
                if (!managerMatch.matched) {
                    return res.status(403).json({
                        requiresManagerOverride: true,
                        message: "Invalid Manager override PIN",
                    });
                }
                overrideByEmployeeId = managerMatch.employee.employeeid;
                overrideByName = `${managerMatch.employee.employeefirstname || ""} ${managerMatch.employee.employeelastname || ""}`.trim();
            }
        }

        const shiftDateLocal = resolveShiftDateLocal(now, matchedShift, timeZone);
        const empName = `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim();

        const created = await AttendanceModel.create({
            attendanceId: generateAttendanceId(branch.branchid),
            ownerid: owner.ownerid,
            businessid: employee.businessid || branch.businessid || null,
            branchid: branch.branchid,
            fiscalyearid,
            employeeid: employee.employeeid,
            shiftScheduleId: matchedShift?.shiftScheduleId || req.body?.shiftScheduleId || null,
            shiftDateLocal,
            clockInUtc: now.toISOString(),
            clockOutUtc: null,
            clockInMethod: requestedMethod,
            clockInGeo: geoResult.clockInGeo,
            breaks: [],
            totalWorkedMinutes: 0,
            paidBreakMinutes: 0,
            unpaidBreakMinutes: 0,
            regularMinutes: 0,
            overtimeMinutes: 0,
            lateMinutes,
            earlyLeaveMinutes: 0,
            status: "clocked_in",
            overrideByEmployeeId,
            payrollRunId: null,
            auditLogs: [
                {
                    action: "clock_in",
                    editedBy: String(overrideByEmployeeId || employee.employeeid),
                    editedByName: overrideByName || empName,
                    reason: overrideByEmployeeId ? "Unscheduled clock-in approved by Manager PIN" : "Clocked in",
                    before: null,
                    after: { clockInUtc: now.toISOString(), status: "clocked_in", method: requestedMethod },
                    editedAtUtc: now.toISOString(),
                },
            ],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
        });

        return res.status(201).json({
            message: "Clocked in successfully",
            employee: formatPublicEmployee(employee, branch),
            attendance: serializeAttendance(created),
            allowedActions: getAllowedActions(created),
        });
    } catch (error) {
        console.log("Error in clock_in:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const start_break = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: false });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

        const active = await AttendanceModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: { $in: ["clocked_in", "on_break"] },
        }).sort({ clockInUtc: -1 });

        if (!active) {
            return res.status(404).json({ message: "No active clock-in shift found" });
        }
        if (isAttendanceLocked(active)) {
            return res.status(409).json({ message: "Locked timesheet records cannot be modified" });
        }
        if (active.status === "on_break") {
            return res.status(409).json({ message: "Break is already active", attendance: serializeAttendance(active) });
        }

        const now = new Date();
        const isPaid = Boolean(req.body?.isPaid);
        const before = buildAuditSnapshot(active);

        active.breaks.push({
            startUtc: now.toISOString(),
            endUtc: null,
            isPaid,
            breakMinutes: 0,
        });
        active.status = "on_break";
        active.updatedAt = now.toISOString();
        active.auditLogs.push({
            action: "start_break",
            editedBy: String(employee.employeeid),
            editedByName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
            reason: isPaid ? "Started paid break" : "Started unpaid break",
            before,
            after: buildAuditSnapshot(active),
            editedAtUtc: now.toISOString(),
        });

        await active.save();

        return res.status(200).json({
            message: "Break started",
            employee: formatPublicEmployee(employee, branch),
            attendance: serializeAttendance(active),
            allowedActions: getAllowedActions(active),
        });
    } catch (error) {
        console.log("Error in start_break:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const end_break = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: false });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

        const active = await AttendanceModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: "on_break",
        }).sort({ clockInUtc: -1 });

        if (!active) {
            return res.status(404).json({ message: "No active break found" });
        }
        if (isAttendanceLocked(active)) {
            return res.status(409).json({ message: "Locked timesheet records cannot be modified" });
        }

        const now = new Date();
        const before = buildAuditSnapshot(active);

        for (let i = active.breaks.length - 1; i >= 0; i--) {
            if (!active.breaks[i].endUtc) {
                const startMs = new Date(active.breaks[i].startUtc).getTime();
                active.breaks[i].endUtc = now.toISOString();
                active.breaks[i].breakMinutes = Math.max(0, Math.round((now.getTime() - startMs) / 60000));
                break;
            }
        }

        const breakTotals = computeBreakTotals(active.breaks);
        active.paidBreakMinutes = breakTotals.paidBreakMinutes;
        active.unpaidBreakMinutes = breakTotals.unpaidBreakMinutes;
        active.status = "clocked_in";
        active.updatedAt = now.toISOString();
        active.auditLogs.push({
            action: "end_break",
            editedBy: String(employee.employeeid),
            editedByName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
            reason: "Ended break",
            before,
            after: buildAuditSnapshot(active),
            editedAtUtc: now.toISOString(),
        });

        await active.save();

        return res.status(200).json({
            message: "Break ended",
            employee: formatPublicEmployee(employee, branch),
            attendance: serializeAttendance(active),
            allowedActions: getAllowedActions(active),
        });
    } catch (error) {
        console.log("Error in end_break:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const clock_out = async (req, res) => {
    try {
        const ctx = await resolveEmployeeAndTenant(req, { requirePin: false });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee, laborSettings, payProfile } = ctx;
        const AttendanceModel = ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

        const active = await AttendanceModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: { $in: ["clocked_in", "on_break"] },
        }).sort({ clockInUtc: -1 });

        if (!active) {
            return res.status(404).json({ message: "Employee is not currently clocked in" });
        }
        if (isAttendanceLocked(active)) {
            return res.status(409).json({ message: "Locked timesheet records cannot be modified" });
        }

        const now = new Date();
        const before = buildAuditSnapshot(active);

        // Close any open break cleanly when clocking out
        for (let i = active.breaks.length - 1; i >= 0; i--) {
            if (!active.breaks[i].endUtc) {
                const startMs = new Date(active.breaks[i].startUtc).getTime();
                active.breaks[i].endUtc = now.toISOString();
                active.breaks[i].breakMinutes = Math.max(0, Math.round((now.getTime() - startMs) / 60000));
            }
        }

        const totals = computeAttendanceTotals({
            clockInUtc: active.clockInUtc,
            clockOutUtc: now,
            breaks: active.breaks,
            laborSettings,
            payProfile,
        });

        active.clockOutUtc = now.toISOString();
        active.breaks = totals.normalizedBreaks;
        active.paidBreakMinutes = totals.paidBreakMinutes;
        active.unpaidBreakMinutes = totals.unpaidBreakMinutes;
        active.totalWorkedMinutes = totals.totalWorkedMinutes;
        active.regularMinutes = totals.regularMinutes;
        active.overtimeMinutes = totals.overtimeMinutes;
        if (active.shiftScheduleId) {
            const ShiftScheduleModel =
                ownerDbConnection.models.ShiftSchedule ||
                ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
            const linkedShift = await ShiftScheduleModel.findOne({ shiftScheduleId: active.shiftScheduleId }).lean();
            if (linkedShift?.endUtc) {
                active.earlyLeaveMinutes = Math.max(
                    0,
                    Math.round((new Date(linkedShift.endUtc).getTime() - now.getTime()) / 60000)
                );
            }
        }
        active.status = "clocked_out";
        active.updatedAt = now.toISOString();
        active.auditLogs.push({
            action: "clock_out",
            editedBy: String(employee.employeeid),
            editedByName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
            reason: "Clocked out",
            before,
            after: buildAuditSnapshot(active),
            editedAtUtc: now.toISOString(),
        });

        await active.save();

        return res.status(200).json({
            message: "Clocked out successfully",
            employee: formatPublicEmployee(employee, branch),
            attendance: serializeAttendance(active),
            allowedActions: getAllowedActions(null),
        });
    } catch (error) {
        console.log("Error in clock_out:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    pin_lookup,
    my_status,
    clock_in,
    start_break,
    end_break,
    clock_out,
};
