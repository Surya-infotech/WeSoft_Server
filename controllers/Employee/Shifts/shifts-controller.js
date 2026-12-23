const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const EmployeeCentral = require("../../../models/UserType/employee-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const ShiftSchedule = require("../../../models/Owner/HRMS/shift-schedule-model");
const LeaveRequest = require("../../../models/Owner/HRMS/leave-request-model");
const ShiftSwap = require("../../../models/Owner/HRMS/shift-swap-model");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { extractEmployeeTokenFromCookieOrHeader } = require("../../../utils/cookieConfig");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const {
    LEAVE_TYPES,
    generateLeaveRequestId,
    generateSwapRequestId,
    isValidDateStr,
    computeShiftNetMinutes,
    resolveWeekDates,
} = require("../../../utils/shiftHelper");
const { notifyManagersOnEmployeeShiftRequest } = require("../../../utils/fcmNotificationService");

const resolveAuthenticatedEmployeeContext = async (req) => {
    const rawToken = extractEmployeeTokenFromCookieOrHeader(req);
    if (!rawToken) return { errorStatus: 401, errorMessage: "Authorization token required" };

    let decoded;
    try {
        decoded = jwt.verify(rawToken, process.env.JWT_KEY);
    } catch {
        return { errorStatus: 401, errorMessage: "Invalid or expired token" };
    }
    if (!decoded?.employeeId) {
        return { errorStatus: 403, errorMessage: "Employee account required" };
    }

    await connectEmployeeDB();
    const empDb = getEmployeeDBConnection();
    const centralEmployee = await EmployeeCentral(empDb)
        .findOne({ _id: decoded.employeeId, "tokens.token": rawToken })
        .select("-password");
    if (!centralEmployee) {
        return { errorStatus: 401, errorMessage: "Employee session not found" };
    }

    const activeJob = await JobHistory(empDb)
        .findOne({
            employeeid: centralEmployee.employeeid,
            status: true,
            availabilitystatus: "Active",
        })
        .lean();
    if (!activeJob) {
        return { errorStatus: 404, errorMessage: "No active branch assignment found" };
    }

    await connectAdminDB();
    const adminDb = getAdminDBConnection();
    const owner = await findOwnerSafely(Owner(adminDb), activeJob.ownerid);
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner workspace not found" };
    }

    const moduleError = await verifyHrmsModuleEnabled(adminDb, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, activeJob.branchid);
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };

    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

    const [employee, miscSetting] = await Promise.all([
        EmployeeModel.findOne({
            employeeid: centralEmployee.employeeid,
            branchid: branch.branchid,
            status: true,
        }).lean(),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
    ]);

    if (!employee) {
        return { errorStatus: 404, errorMessage: "Active branch employee profile not found" };
    }

    return {
        owner,
        ownerDbConnection,
        branch,
        employee,
        timeZone: miscSetting?.timeZone || "UTC",
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "HH:mm",
    };
};

const my_schedule = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeContext(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, employee, timeZone } = ctx;
        const { weekStart, weekEnd, dates } = resolveWeekDates(req.query?.weekStart, timeZone);

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);
        const ShiftSwapModel =
            ownerDbConnection.models.ShiftSwap ||
            ownerDbConnection.model("ShiftSwap", ShiftSwap);

        const [shifts, upcomingShifts, leaves, swaps, teammates] = await Promise.all([
            ShiftScheduleModel.find({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                shiftDate: { $gte: weekStart, $lte: weekEnd },
                status: { $in: ["published", "swap_requested"] },
            })
                .sort({ shiftDate: 1, startTimeLocal: 1 })
                .lean(),
            ShiftScheduleModel.find({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
                shiftDate: { $gte: moment.tz(timeZone).format("YYYY-MM-DD") },
                status: { $in: ["published", "swap_requested"] },
            })
                .sort({ shiftDate: 1, startTimeLocal: 1 })
                .limit(14)
                .lean(),
            LeaveRequestModel.find({
                branchid: branch.branchid,
                employeeid: employee.employeeid,
            })
                .sort({ createdAt: -1 })
                .limit(25)
                .lean(),
            ShiftSwapModel.find({
                branchid: branch.branchid,
                $or: [{ requesterEmployeeId: employee.employeeid }, { targetEmployeeId: employee.employeeid }],
            })
                .sort({ createdAt: -1 })
                .limit(25)
                .lean(),
            EmployeeModel.find({
                branchid: branch.branchid,
                status: true,
                employeeid: { $ne: employee.employeeid },
            })
                .select("employeeid employeefirstname employeelastname role")
                .sort({ employeefirstname: 1 })
                .lean(),
        ]);

        const totalMinutes = shifts.reduce(
            (sum, s) => sum + computeShiftNetMinutes(s.startUtc, s.endUtc, s.breakMinutes),
            0
        );

        const selfName = `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim();
        const teammateMap = new Map([
            [Number(employee.employeeid), selfName],
            ...teammates.map((t) => [
                Number(t.employeeid),
                `${t.employeefirstname || ""} ${t.employeelastname || ""}`.trim(),
            ]),
        ]);

        const swapShiftIds = swaps.map((s) => s.shiftScheduleId).filter(Boolean);
        const swapShifts = swapShiftIds.length
            ? await ShiftScheduleModel.find({ shiftScheduleId: { $in: swapShiftIds } }).lean()
            : [];
        const swapShiftMap = new Map(swapShifts.map((s) => [s.shiftScheduleId, s]));

        const enrichedSwaps = swaps.map((s) => ({
            ...s,
            requesterName: s.requesterEmployeeId ? teammateMap.get(Number(s.requesterEmployeeId)) || `#${s.requesterEmployeeId}` : null,
            targetName: s.targetEmployeeId ? teammateMap.get(Number(s.targetEmployeeId)) || `#${s.targetEmployeeId}` : null,
            shift: swapShiftMap.get(s.shiftScheduleId) || null,
        }));

        return res.status(200).json({
            weekStart,
            weekEnd,
            dates,
            timeZone,
            dateFormat: ctx.dateFormat || "DD/MM/YYYY",
            timeFormat: ctx.timeFormat || "HH:mm",
            branchName: branch.branchname || "",
            employeeName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
            weekSummary: {
                shiftCount: shifts.length,
                totalMinutes,
                pendingRequests:
                    leaves.filter((l) => l.status === "pending").length +
                    swaps.filter((s) => s.status === "pending").length,
            },
            shifts,
            upcomingShifts,
            leaves,
            swaps: enrichedSwaps,
            teammates: teammates.map((t) => ({
                employeeid: t.employeeid,
                name: `${t.employeefirstname || ""} ${t.employeelastname || ""}`.trim(),
                role: t.role || "",
            })),
        });
    } catch (error) {
        console.log("Error fetching my_schedule:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const request_leave = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeContext(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, employee } = ctx;
        const { leaveType, startDate, endDate, reason = "" } = req.body || {};

        if (!LEAVE_TYPES.includes(leaveType)) {
            return res.status(400).json({ message: "Invalid leaveType" });
        }
        if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
            return res.status(400).json({ message: "Valid startDate and endDate (YYYY-MM-DD) are required" });
        }
        if (endDate < startDate) {
            return res.status(400).json({ message: "End date cannot be earlier than start date" });
        }

        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);

        const existingOverlap = await LeaveRequestModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: { $in: ["pending", "approved"] },
            startDate: { $lte: endDate },
            endDate: { $gte: startDate },
        }).lean();

        if (existingOverlap) {
            return res.status(409).json({
                message: "You already have a pending or approved leave overlapping these dates",
            });
        }

        const leaveDoc = await LeaveRequestModel.create({
            leaveRequestId: generateLeaveRequestId(branch.branchid),
            ownerid: owner.ownerid,
            businessid: branch.businessid || employee.businessid || null,
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            leaveType,
            startDate,
            endDate,
            reason: String(reason || "").trim(),
            status: "pending",
        });

        const empName = `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim();
        notifyManagersOnEmployeeShiftRequest({
            owner,
            branchId: branch.branchid,
            employeeName: empName,
            requestKind: "leave",
            summaryText: `${leaveType.replace("_", " ")} (${startDate} to ${endDate})`,
            ownerDbConnection,
        }).catch((err) => console.log("Error notifying managers on leave request:", err));

        return res.status(201).json({
            message: "Leave request submitted",
            leaveRequest: leaveDoc,
        });
    } catch (error) {
        console.log("Error submitting leave request:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const request_swap = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeContext(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, employee } = ctx;
        const { shiftScheduleId, targetEmployeeId = null, reason = "" } = req.body || {};

        if (!shiftScheduleId) {
            return res.status(400).json({ message: "shiftScheduleId is required" });
        }

        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const ShiftSwapModel =
            ownerDbConnection.models.ShiftSwap ||
            ownerDbConnection.model("ShiftSwap", ShiftSwap);

        const shiftDoc = await ShiftScheduleModel.findOne({
            shiftScheduleId,
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            status: "published",
        });
        if (!shiftDoc) {
            return res.status(404).json({ message: "Published shift not found for swap" });
        }

        const existingPending = await ShiftSwapModel.findOne({
            branchid: branch.branchid,
            shiftScheduleId,
            status: "pending",
        }).lean();
        if (existingPending) {
            return res.status(409).json({ message: "A swap request is already pending for this shift" });
        }

        const safeTargetId =
            targetEmployeeId && Number(targetEmployeeId) !== Number(employee.employeeid)
                ? Number(targetEmployeeId)
                : null;

        if (safeTargetId) {
            const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
            const targetEmp = await EmployeeModel.findOne({
                employeeid: safeTargetId,
                branchid: branch.branchid,
                status: true,
            }).lean();
            if (!targetEmp) {
                return res.status(404).json({ message: "Target teammate not found in this branch" });
            }
        }

        const swapDoc = await ShiftSwapModel.create({
            swapRequestId: generateSwapRequestId(branch.branchid),
            ownerid: owner.ownerid,
            businessid: branch.businessid || employee.businessid || null,
            branchid: branch.branchid,
            shiftScheduleId,
            requesterEmployeeId: employee.employeeid,
            targetEmployeeId: safeTargetId,
            reason: String(reason || "").trim(),
            status: "pending",
        });

        shiftDoc.status = "swap_requested";
        shiftDoc.updatedAt = new Date().toISOString();
        await shiftDoc.save();

        const empName = `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim();
        notifyManagersOnEmployeeShiftRequest({
            owner,
            branchId: branch.branchid,
            employeeName: empName,
            requestKind: "swap",
            summaryText: `Shift on ${shiftDoc.shiftDate} (${shiftDoc.startTimeLocal} - ${shiftDoc.endTimeLocal})`,
            ownerDbConnection,
        }).catch((err) => console.log("Error notifying managers on swap request:", err));

        return res.status(201).json({
            message: "Shift swap request submitted",
            swapRequest: swapDoc,
        });
    } catch (error) {
        console.log("Error submitting shift swap:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    my_schedule,
    request_leave,
    request_swap,
};
