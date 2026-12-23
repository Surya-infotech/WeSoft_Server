const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Order = require("../../../models/Owner/Home/Order-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const ShiftTemplate = require("../../../models/Owner/HRMS/shift-template-model");
const ShiftSchedule = require("../../../models/Owner/HRMS/shift-schedule-model");
const LeaveRequest = require("../../../models/Owner/HRMS/leave-request-model");
const ShiftSwap = require("../../../models/Owner/HRMS/shift-swap-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const {
    generateShiftScheduleId,
    isValidHHmm,
    isValidDateStr,
    buildShiftUtcWindow,
    computeShiftNetMinutes,
    estimateShiftWageCost,
    resolveWeekDates,
} = require("../../../utils/shiftHelper");
const {
    notifyEmployeesOnPublishedRoster,
    notifyEmployeeOnRequestReview,
} = require("../../../utils/fcmNotificationService");

const resolveOwnerShiftContext = async (req, rawOwnerId, rawBranchId) => {
    const owner = await findOwnerSafely(Owner(req.db), rawOwnerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(req, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const requiredPermission = req.method === "GET" ? "view_shift_roster" : "manage_shift_roster";
    const permError = await verifyManagerPermission(req, ownerDbConnection, requiredPermission);
    if (permError) return permError;

    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, rawBranchId);
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };

    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear);
    const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);

    const [miscSetting, activeFiscalYear, branchSetting] = await Promise.all([
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        FiscalYearModel.findOne({ ownerid: owner.ownerid, status: { $in: ["Active", "active"] } }).lean(),
        BranchSettingModel.findOne({ branchid: branch.branchid, businessid: branch.businessid }).lean(),
    ]);

    let fiscalYearDoc = activeFiscalYear;
    if (!fiscalYearDoc) {
        fiscalYearDoc = await FiscalYearModel.findOne({ ownerid: owner.ownerid }).sort({ fiscalyearid: -1 }).lean();
    }

    return {
        owner,
        ownerDbConnection,
        branch,
        timeZone: miscSetting?.timeZone || "UTC",
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "HH:mm",
        fiscalyearid: fiscalYearDoc?.fiscalyearid || null,
        branchSetting: branchSetting || null,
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

/**
 * Validate overlapping shifts and approved leaves for a candidate shift window.
 */
const checkEmployeeShiftConflicts = async ({
    ShiftScheduleModel,
    LeaveRequestModel,
    branchid,
    employeeid,
    shiftDate,
    startUtc,
    endUtc,
    excludeShiftScheduleId = null,
}) => {
    const overlappingLeave = await LeaveRequestModel.findOne({
        branchid: Number(branchid),
        employeeid: Number(employeeid),
        status: "approved",
        startDate: { $lte: shiftDate },
        endDate: { $gte: shiftDate },
    }).lean();

    if (overlappingLeave) {
        return {
            conflict: true,
            code: "ON_APPROVED_LEAVE",
            message: `Employee has an approved ${overlappingLeave.leaveType.replace("_", " ")} on ${shiftDate}`,
        };
    }

    const overlapQuery = {
        branchid: Number(branchid),
        employeeid: Number(employeeid),
        status: { $ne: "cancelled" },
        startUtc: { $lt: endUtc },
        endUtc: { $gt: startUtc },
    };
    if (excludeShiftScheduleId) {
        overlapQuery.shiftScheduleId = { $ne: excludeShiftScheduleId };
    }

    const overlappingShift = await ShiftScheduleModel.findOne(overlapQuery).lean();
    if (overlappingShift) {
        return {
            conflict: true,
            code: "SHIFT_OVERLAP",
            message: `Shift overlaps with an existing shift (${overlappingShift.startTimeLocal} - ${overlappingShift.endTimeLocal}) on ${overlappingShift.shiftDate}`,
        };
    }

    return { conflict: false };
};

const get_weekly_roster = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch, timeZone } = ctx;
        const { weekStart, weekEnd, dates } = resolveWeekDates(req.query?.weekStart, timeZone);

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ownerDbConnection.models.EmployeePayProfile ||
            ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const ShiftTemplateModel =
            ownerDbConnection.models.ShiftTemplate ||
            ownerDbConnection.model("ShiftTemplate", ShiftTemplate);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);
        const ShiftSwapModel =
            ownerDbConnection.models.ShiftSwap ||
            ownerDbConnection.model("ShiftSwap", ShiftSwap);
        const OrderModel = ownerDbConnection.models.Orders || ownerDbConnection.model("Orders", Order);

        const [employees, payProfiles, templates, shifts, leaves, swaps] = await Promise.all([
            EmployeeModel.find({ branchid: branch.branchid, status: true })
                .select("employeeid empid employeefirstname employeelastname role profileurl email phone")
                .sort({ role: 1, employeefirstname: 1 })
                .lean(),
            PayProfileModel.find({ branchid: branch.branchid }).lean(),
            ShiftTemplateModel.find({ branchid: branch.branchid, isActive: true }).sort({ startTimeLocal: 1 }).lean(),
            ShiftScheduleModel.find({
                branchid: branch.branchid,
                shiftDate: { $gte: weekStart, $lte: weekEnd },
                status: { $ne: "cancelled" },
            })
                .sort({ shiftDate: 1, startTimeLocal: 1 })
                .lean(),
            LeaveRequestModel.find({
                branchid: branch.branchid,
                startDate: { $lte: weekEnd },
                endDate: { $gte: weekStart },
                status: { $in: ["pending", "approved"] },
            }).lean(),
            ShiftSwapModel.find({
                branchid: branch.branchid,
                status: "pending",
            }).lean(),
        ]);

        // Projected weekly sales estimated from average weekly sales over past 28 days of completed/non-cancelled orders
        let projectedSales = 0;
        try {
            const lookbackIso = moment.tz(timeZone).subtract(28, "days").startOf("day").toISOString();
            const recentOrders = await OrderModel.find({
                branchid: branch.branchid,
                createdAt: { $gte: lookbackIso },
                orderstatus: { $nin: ["Cancelled", "Rejected"] },
            })
                .select("totalprice refundAmount")
                .lean();

            const fourWeekRevenue = recentOrders.reduce(
                (acc, ord) => acc + Math.max(0, Number(ord.totalprice || 0) - Number(ord.refundAmount || 0)),
                0
            );
            projectedSales = Math.round((fourWeekRevenue / 4) * 100) / 100;
        } catch {
            projectedSales = 0;
        }

        const payProfileMap = new Map(payProfiles.map((p) => [Number(p.employeeid), p]));
        const weeklyMinutesByEmp = new Map();

        let totalScheduledMinutes = 0;
        let estimatedLaborCost = 0;
        let draftCount = 0;
        let publishedCount = 0;

        for (const shift of shifts) {
            const mins = computeShiftNetMinutes(shift.startUtc, shift.endUtc, shift.breakMinutes);
            totalScheduledMinutes += mins;
            estimatedLaborCost += Number(shift.estimatedWageCost || 0);
            if (shift.status === "draft") draftCount += 1;
            else publishedCount += 1;

            const eid = Number(shift.employeeid);
            weeklyMinutesByEmp.set(eid, (weeklyMinutesByEmp.get(eid) || 0) + mins);
        }

        estimatedLaborCost = Math.round(estimatedLaborCost * 100) / 100;
        const laborPercent =
            projectedSales > 0 ? Math.round((estimatedLaborCost / projectedSales) * 1000) / 10 : 0;

        const enrichedEmployees = employees.map((emp) => {
            const profile = payProfileMap.get(Number(emp.employeeid)) || {};
            const scheduledMins = weeklyMinutesByEmp.get(Number(emp.employeeid)) || 0;
            const weeklyThresholdMins = Number(profile.standardWeeklyMinutes) >= 60 ? Number(profile.standardWeeklyMinutes) : 2400;
            return {
                employeeid: emp.employeeid,
                empid: emp.empid || "",
                employeeName: `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim(),
                role: emp.role || "",
                profileurl: emp.profileurl || "",
                payType: profile.payType || "hourly",
                baseRate: Number(profile.baseRate || 0),
                standardDailyMinutes: Number(profile.standardDailyMinutes || 480),
                standardWeeklyMinutes: weeklyThresholdMins,
                scheduledMinutes: scheduledMins,
                exceedsWeeklyThreshold: scheduledMins > weeklyThresholdMins,
            };
        });

        return res.status(200).json({
            weekStart,
            weekEnd,
            dates,
            timeZone,
            dateFormat: ctx.dateFormat,
            timeFormat: ctx.timeFormat,
            currencyDetails: {
                currencysymbol: branch.currencysymbol || "",
                currencyposition: branch.currencyposition || "left",
                decimal: branch.decimal !== undefined ? branch.decimal : 2,
                thousandseparator: branch.thousandseparator !== undefined ? branch.thousandseparator : ",",
                decimalseparator: branch.decimalseparator !== undefined ? branch.decimalseparator : ".",
            },
            summary: {
                totalScheduledMinutes,
                totalScheduledHours: Math.round((totalScheduledMinutes / 60) * 100) / 100,
                estimatedLaborCost,
                projectedSales,
                laborPercent,
                totalShifts: shifts.length,
                draftCount,
                publishedCount,
                pendingRequestCount: leaves.filter((l) => l.status === "pending").length + swaps.length,
            },
            employees: enrichedEmployees,
            templates,
            shifts,
            leaves,
            swaps,
        });
    } catch (error) {
        console.log("Error fetching weekly roster:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assign_shift = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, timeZone, fiscalyearid } = ctx;
        const {
            shiftScheduleId = null,
            employeeid,
            shiftDate,
            startTimeLocal,
            endTimeLocal,
            breakMinutes = 0,
            templateId = null,
            templateName = "",
            color = "#0284c7",
            notes = "",
            status = "draft",
        } = req.body || {};

        if (!employeeid) return res.status(400).json({ message: "Employee is required" });
        if (!isValidDateStr(shiftDate)) return res.status(400).json({ message: "Invalid shiftDate (YYYY-MM-DD)" });
        if (!isValidHHmm(startTimeLocal) || !isValidHHmm(endTimeLocal)) {
            return res.status(400).json({ message: "Start and end times must be in HH:mm format" });
        }

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ownerDbConnection.models.EmployeePayProfile ||
            ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);

        const employee = await EmployeeModel.findOne({
            employeeid: Number(employeeid),
            branchid: branch.branchid,
            status: true,
        }).lean();
        if (!employee) return res.status(404).json({ message: "Employee not found in this branch" });

        const payProfile = await PayProfileModel.findOne({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
        }).lean();

        const window = buildShiftUtcWindow(shiftDate, startTimeLocal, endTimeLocal, timeZone);
        if (!window || window.grossMinutes <= 0) {
            return res.status(400).json({ message: "Invalid shift time range" });
        }

        const safeBreak = Math.max(0, Math.min(window.grossMinutes - 1, Number(breakMinutes || 0) || 0));

        const conflict = await checkEmployeeShiftConflicts({
            ShiftScheduleModel,
            LeaveRequestModel,
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            shiftDate,
            startUtc: window.startUtc,
            endUtc: window.endUtc,
            excludeShiftScheduleId: shiftScheduleId || null,
        });
        if (conflict.conflict) {
            return res.status(409).json({ conflict: true, code: conflict.code, message: conflict.message });
        }

        const estimatedWageCost = estimateShiftWageCost({
            startUtc: window.startUtc,
            endUtc: window.endUtc,
            breakMinutes: safeBreak,
            payProfile: payProfile || {},
        });

        let savedShift;
        if (shiftScheduleId) {
            savedShift = await ShiftScheduleModel.findOneAndUpdate(
                { shiftScheduleId, branchid: branch.branchid },
                {
                    $set: {
                        employeeid: employee.employeeid,
                        role: employee.role || "",
                        shiftDate,
                        startTimeLocal: String(startTimeLocal).trim(),
                        endTimeLocal: String(endTimeLocal).trim(),
                        startUtc: window.startUtc,
                        endUtc: window.endUtc,
                        breakMinutes: safeBreak,
                        estimatedWageCost,
                        templateId: templateId || null,
                        templateName: String(templateName || "").trim(),
                        color: String(color || "#0284c7").trim(),
                        notes: String(notes || "").trim(),
                        status: status === "published" ? "published" : "draft",
                        updatedAt: new Date().toISOString(),
                    },
                },
                { new: true }
            );
            if (!savedShift) return res.status(404).json({ message: "Shift not found" });
        } else {
            savedShift = await ShiftScheduleModel.create({
                shiftScheduleId: generateShiftScheduleId(branch.branchid),
                ownerid: owner.ownerid,
                businessid: branch.businessid || employee.businessid || null,
                branchid: branch.branchid,
                fiscalyearid,
                employeeid: employee.employeeid,
                role: employee.role || "",
                shiftDate,
                startTimeLocal: String(startTimeLocal).trim(),
                endTimeLocal: String(endTimeLocal).trim(),
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                breakMinutes: safeBreak,
                estimatedWageCost,
                templateId: templateId || null,
                templateName: String(templateName || "").trim(),
                color: String(color || "#0284c7").trim(),
                status: status === "published" ? "published" : "draft",
                publishedAtUtc: status === "published" ? new Date().toISOString() : null,
                notes: String(notes || "").trim(),
            });
        }

        // Compute weekly threshold warning for feedback
        const { weekStart, weekEnd } = resolveWeekDates(shiftDate, timeZone);
        const empWeekShifts = await ShiftScheduleModel.find({
            branchid: branch.branchid,
            employeeid: employee.employeeid,
            shiftDate: { $gte: weekStart, $lte: weekEnd },
            status: { $ne: "cancelled" },
        }).lean();

        const weeklyMinutes = empWeekShifts.reduce(
            (sum, s) => sum + computeShiftNetMinutes(s.startUtc, s.endUtc, s.breakMinutes),
            0
        );
        const weeklyThreshold =
            Number(payProfile?.standardWeeklyMinutes) >= 60 ? Number(payProfile.standardWeeklyMinutes) : 2400;

        return res.status(shiftScheduleId ? 200 : 201).json({
            message: shiftScheduleId ? "Shift updated" : "Shift assigned",
            shift: savedShift,
            weeklyWarning:
                weeklyMinutes > weeklyThreshold
                    ? `Employee total (${(weeklyMinutes / 60).toFixed(1)}h) exceeds weekly threshold (${(weeklyThreshold / 60).toFixed(1)}h)`
                    : null,
        });
    } catch (error) {
        console.log("Error assigning shift:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_shift = async (req, res) => {
    try {
        const { ownerId, branchId, shiftScheduleId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const ShiftScheduleModel =
            ctx.ownerDbConnection.models.ShiftSchedule ||
            ctx.ownerDbConnection.model("ShiftSchedule", ShiftSchedule);

        const deleted = await ShiftScheduleModel.findOneAndDelete({
            shiftScheduleId,
            branchid: ctx.branch.branchid,
        });
        if (!deleted) return res.status(404).json({ message: "Shift not found" });

        return res.status(200).json({ message: "Shift removed" });
    } catch (error) {
        console.log("Error deleting shift:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const copy_previous_week = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, timeZone, fiscalyearid } = ctx;
        const { weekStart, dates } = resolveWeekDates(req.body?.weekStart, timeZone);
        const prevMonday = moment.tz(weekStart, "YYYY-MM-DD", timeZone).subtract(7, "days").format("YYYY-MM-DD");
        const prevSunday = moment.tz(weekStart, "YYYY-MM-DD", timeZone).subtract(1, "days").format("YYYY-MM-DD");

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ownerDbConnection.models.EmployeePayProfile ||
            ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);

        const [prevShifts, activeEmployees, payProfiles] = await Promise.all([
            ShiftScheduleModel.find({
                branchid: branch.branchid,
                shiftDate: { $gte: prevMonday, $lte: prevSunday },
                status: { $ne: "cancelled" },
            }).lean(),
            EmployeeModel.find({ branchid: branch.branchid, status: true }).lean(),
            PayProfileModel.find({ branchid: branch.branchid }).lean(),
        ]);

        if (prevShifts.length === 0) {
            return res.status(200).json({ message: "No shifts found in previous week to copy", copiedCount: 0, skippedCount: 0 });
        }

        const empMap = new Map(activeEmployees.map((e) => [Number(e.employeeid), e]));
        const payMap = new Map(payProfiles.map((p) => [Number(p.employeeid), p]));

        let copiedCount = 0;
        let skippedCount = 0;

        for (const src of prevShifts) {
            const emp = empMap.get(Number(src.employeeid));
            if (!emp) {
                skippedCount += 1;
                continue;
            }

            const dayOffset = moment.utc(src.shiftDate, "YYYY-MM-DD").diff(
                moment.utc(prevMonday, "YYYY-MM-DD"),
                "days"
            );
            const targetDate = dates[dayOffset];
            if (!targetDate) {
                skippedCount += 1;
                continue;
            }

            const window = buildShiftUtcWindow(targetDate, src.startTimeLocal, src.endTimeLocal, timeZone);
            if (!window) {
                skippedCount += 1;
                continue;
            }

            const conflict = await checkEmployeeShiftConflicts({
                ShiftScheduleModel,
                LeaveRequestModel,
                branchid: branch.branchid,
                employeeid: emp.employeeid,
                shiftDate: targetDate,
                startUtc: window.startUtc,
                endUtc: window.endUtc,
            });
            if (conflict.conflict) {
                skippedCount += 1;
                continue;
            }

            const estimatedWageCost = estimateShiftWageCost({
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                breakMinutes: src.breakMinutes || 0,
                payProfile: payMap.get(Number(emp.employeeid)) || {},
            });

            await ShiftScheduleModel.create({
                shiftScheduleId: generateShiftScheduleId(branch.branchid),
                ownerid: owner.ownerid,
                businessid: branch.businessid || emp.businessid || null,
                branchid: branch.branchid,
                fiscalyearid,
                employeeid: emp.employeeid,
                role: emp.role || src.role || "",
                shiftDate: targetDate,
                startTimeLocal: src.startTimeLocal,
                endTimeLocal: src.endTimeLocal,
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                breakMinutes: src.breakMinutes || 0,
                estimatedWageCost,
                templateId: src.templateId || null,
                templateName: src.templateName || "",
                color: src.color || "#0284c7",
                status: "draft",
                publishedAtUtc: null,
                notes: src.notes || "",
            });
            copiedCount += 1;
        }

        return res.status(200).json({
            message: `Copied ${copiedCount} shift(s)${skippedCount > 0 ? `, skipped ${skippedCount} conflict/inactive` : ""}`,
            copiedCount,
            skippedCount,
        });
    } catch (error) {
        console.log("Error copying previous week:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const publish_week = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, timeZone } = ctx;
        const { weekStart, weekEnd } = resolveWeekDates(req.body?.weekStart, timeZone);

        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);

        const draftShifts = await ShiftScheduleModel.find({
            branchid: branch.branchid,
            shiftDate: { $gte: weekStart, $lte: weekEnd },
            status: "draft",
        }).lean();

        if (draftShifts.length === 0) {
            return res.status(200).json({
                message: "All shifts in this week are already published",
                publishedCount: 0,
            });
        }

        const now = new Date().toISOString();
        await ShiftScheduleModel.updateMany(
            {
                branchid: branch.branchid,
                shiftDate: { $gte: weekStart, $lte: weekEnd },
                status: "draft",
            },
            {
                $set: {
                    status: "published",
                    publishedAtUtc: now,
                    updatedAt: now,
                },
            }
        );

        const shiftCountsByEmployee = {};
        for (const s of draftShifts) {
            const key = String(s.employeeid);
            shiftCountsByEmployee[key] = (shiftCountsByEmployee[key] || 0) + 1;
        }

        notifyEmployeesOnPublishedRoster({
            owner,
            branchId: branch.branchid,
            branchName: branch.branchname || "",
            weekStart,
            weekEnd,
            shiftCountsByEmployee,
            ownerDbConnection,
        }).catch((err) => console.log("Error notifying roster publish:", err));

        return res.status(200).json({
            message: `Published ${draftShifts.length} shift(s) and notified staff`,
            publishedCount: draftShifts.length,
        });
    } catch (error) {
        console.log("Error publishing week:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const list_requests = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, branch } = ctx;
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);
        const ShiftSwapModel =
            ownerDbConnection.models.ShiftSwap ||
            ownerDbConnection.model("ShiftSwap", ShiftSwap);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);

        const [employees, leaveRequests, swapRequests] = await Promise.all([
            EmployeeModel.find({ branchid: branch.branchid })
                .select("employeeid empid employeefirstname employeelastname role profileurl")
                .lean(),
            LeaveRequestModel.find({ branchid: branch.branchid }).sort({ createdAt: -1 }).lean(),
            ShiftSwapModel.find({ branchid: branch.branchid }).sort({ createdAt: -1 }).lean(),
        ]);

        const empMap = new Map(employees.map((e) => [Number(e.employeeid), e]));
        const shiftIds = swapRequests.map((s) => s.shiftScheduleId).filter(Boolean);
        const relatedShifts = shiftIds.length
            ? await ShiftScheduleModel.find({ shiftScheduleId: { $in: shiftIds } }).lean()
            : [];
        const shiftMap = new Map(relatedShifts.map((s) => [s.shiftScheduleId, s]));

        const enrichedLeaves = leaveRequests.map((lr) => {
            const emp = empMap.get(Number(lr.employeeid));
            return {
                ...lr,
                employeeName: emp ? `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim() : `#${lr.employeeid}`,
                empid: emp?.empid || "",
                role: emp?.role || "",
                profileurl: emp?.profileurl || "",
            };
        });

        const enrichedSwaps = swapRequests.map((sr) => {
            const requester = empMap.get(Number(sr.requesterEmployeeId));
            const target = sr.targetEmployeeId ? empMap.get(Number(sr.targetEmployeeId)) : null;
            const shift = shiftMap.get(sr.shiftScheduleId) || null;
            return {
                ...sr,
                requesterName: requester
                    ? `${requester.employeefirstname || ""} ${requester.employeelastname || ""}`.trim()
                    : `#${sr.requesterEmployeeId}`,
                requesterRole: requester?.role || "",
                requesterProfileUrl: requester?.profileurl || "",
                targetName: target
                    ? `${target.employeefirstname || ""} ${target.employeelastname || ""}`.trim()
                    : null,
                shift,
            };
        });

        return res.status(200).json({
            leaves: enrichedLeaves,
            swaps: enrichedSwaps,
        });
    } catch (error) {
        console.log("Error fetching shift requests:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const review_request = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ctx = await resolveOwnerShiftContext(req, ownerId, branchId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch } = ctx;
        const { requestType, requestId, decision, reviewNote = "", reassignEmployeeId = null } = req.body || {};

        if (!["leave", "swap"].includes(requestType)) {
            return res.status(400).json({ message: "requestType must be 'leave' or 'swap'" });
        }
        if (!["approved", "rejected"].includes(decision)) {
            return res.status(400).json({ message: "decision must be 'approved' or 'rejected'" });
        }
        if (!requestId) return res.status(400).json({ message: "requestId is required" });

        const actorId = getActorId(req);
        const actorName = getActorName(req);
        const now = new Date().toISOString();

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const PayProfileModel =
            ownerDbConnection.models.EmployeePayProfile ||
            ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const ShiftScheduleModel =
            ownerDbConnection.models.ShiftSchedule ||
            ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
        const LeaveRequestModel =
            ownerDbConnection.models.LeaveRequest ||
            ownerDbConnection.model("LeaveRequest", LeaveRequest);
        const ShiftSwapModel =
            ownerDbConnection.models.ShiftSwap ||
            ownerDbConnection.model("ShiftSwap", ShiftSwap);

        if (requestType === "leave") {
            const leaveDoc = await LeaveRequestModel.findOne({
                leaveRequestId: requestId,
                branchid: branch.branchid,
            });
            if (!leaveDoc) return res.status(404).json({ message: "Leave request not found" });
            if (leaveDoc.status !== "pending") {
                return res.status(409).json({ message: `Leave request is already ${leaveDoc.status}` });
            }

            leaveDoc.status = decision;
            leaveDoc.reviewNote = String(reviewNote || "").trim();
            leaveDoc.reviewedBy = actorId;
            leaveDoc.reviewedByName = actorName;
            leaveDoc.reviewedAtUtc = now;
            leaveDoc.updatedAt = now;
            await leaveDoc.save();

            // Cancel any scheduled shifts overlapping approved leave dates cleanly
            if (decision === "approved") {
                await ShiftScheduleModel.updateMany(
                    {
                        branchid: branch.branchid,
                        employeeid: leaveDoc.employeeid,
                        shiftDate: { $gte: leaveDoc.startDate, $lte: leaveDoc.endDate },
                        status: { $ne: "cancelled" },
                    },
                    { $set: { status: "cancelled", updatedAt: now } }
                );
            }

            notifyEmployeeOnRequestReview({
                owner,
                branchId: branch.branchid,
                employeeIds: [leaveDoc.employeeid],
                requestKind: "leave",
                status: decision,
                summaryText: `Leave (${leaveDoc.startDate} to ${leaveDoc.endDate})`,
                reviewNote: leaveDoc.reviewNote,
                ownerDbConnection,
            }).catch((err) => console.log("Error notifying leave review:", err));

            return res.status(200).json({ message: `Leave request ${decision}`, request: leaveDoc });
        }

        // Shift swap review
        const swapDoc = await ShiftSwapModel.findOne({
            swapRequestId: requestId,
            branchid: branch.branchid,
        });
        if (!swapDoc) return res.status(404).json({ message: "Shift swap request not found" });
        if (swapDoc.status !== "pending") {
            return res.status(409).json({ message: `Shift swap request is already ${swapDoc.status}` });
        }

        const shiftDoc = await ShiftScheduleModel.findOne({
            shiftScheduleId: swapDoc.shiftScheduleId,
            branchid: branch.branchid,
        });
        if (!shiftDoc) return res.status(404).json({ message: "Linked shift schedule not found" });

        const finalTargetId = reassignEmployeeId ? Number(reassignEmployeeId) : swapDoc.targetEmployeeId;

        if (decision === "approved" && !finalTargetId) {
            return res.status(400).json({ message: "Select a replacement employee to approve an open swap request" });
        }

        if (decision === "approved" && finalTargetId) {
            const targetEmp = await EmployeeModel.findOne({
                employeeid: finalTargetId,
                branchid: branch.branchid,
                status: true,
            }).lean();
            if (!targetEmp) return res.status(404).json({ message: "Target employee not found in branch" });

            const conflict = await checkEmployeeShiftConflicts({
                ShiftScheduleModel,
                LeaveRequestModel,
                branchid: branch.branchid,
                employeeid: targetEmp.employeeid,
                shiftDate: shiftDoc.shiftDate,
                startUtc: shiftDoc.startUtc,
                endUtc: shiftDoc.endUtc,
                excludeShiftScheduleId: shiftDoc.shiftScheduleId,
            });
            if (conflict.conflict) {
                return res.status(409).json({ conflict: true, message: conflict.message });
            }

            const targetProfile = await PayProfileModel.findOne({
                branchid: branch.branchid,
                employeeid: targetEmp.employeeid,
            }).lean();

            shiftDoc.employeeid = targetEmp.employeeid;
            shiftDoc.role = targetEmp.role || shiftDoc.role;
            shiftDoc.estimatedWageCost = estimateShiftWageCost({
                startUtc: shiftDoc.startUtc,
                endUtc: shiftDoc.endUtc,
                breakMinutes: shiftDoc.breakMinutes || 0,
                payProfile: targetProfile || {},
            });
            shiftDoc.status = "published";
            swapDoc.targetEmployeeId = targetEmp.employeeid;
        } else {
            // Rejected or open swap approved without assignee restores published status
            if (shiftDoc.status === "swap_requested") {
                shiftDoc.status = "published";
            }
        }

        swapDoc.status = decision;
        swapDoc.reviewNote = String(reviewNote || "").trim();
        swapDoc.reviewedBy = actorId;
        swapDoc.reviewedByName = actorName;
        swapDoc.reviewedAtUtc = now;
        swapDoc.updatedAt = now;
        shiftDoc.updatedAt = now;

        await Promise.all([swapDoc.save(), shiftDoc.save()]);

        const notifyIds = [swapDoc.requesterEmployeeId];
        if (decision === "approved" && swapDoc.targetEmployeeId && swapDoc.targetEmployeeId !== swapDoc.requesterEmployeeId) {
            notifyIds.push(swapDoc.targetEmployeeId);
        }

        notifyEmployeeOnRequestReview({
            owner,
            branchId: branch.branchid,
            employeeIds: notifyIds,
            requestKind: "swap",
            status: decision,
            summaryText: `Shift on ${shiftDoc.shiftDate} (${shiftDoc.startTimeLocal} - ${shiftDoc.endTimeLocal})`,
            reviewNote: swapDoc.reviewNote,
            ownerDbConnection,
        }).catch((err) => console.log("Error notifying swap review:", err));

        return res.status(200).json({ message: `Shift swap ${decision}`, request: swapDoc, shift: shiftDoc });
    } catch (error) {
        console.log("Error reviewing shift request:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_weekly_roster,
    assign_shift,
    delete_shift,
    copy_previous_week,
    publish_week,
    list_requests,
    review_request,
};
