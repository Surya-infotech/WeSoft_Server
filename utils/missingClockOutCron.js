"use strict";

const moment = require("moment-timezone");
const Owner = require("../models/UserType/owner-model");
const Branch = require("../models/Owner/Main/branch-model");
const BranchHours = require("../models/Owner/Main/branchours-model");
const MiscSetting = require("../models/Owner/System/Setting/miscsetting-model");
const Employee_Owner = require("../models/Owner/HRMS/employee-model");
const EmployeeAttendance = require("../models/Owner/HRMS/employee-attendance-model");
const ShiftSchedule = require("../models/Owner/HRMS/shift-schedule-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { buildAuditSnapshot } = require("./attendanceHelper");
const { notifyManagersOnMissingClockOut } = require("./fcmNotificationService");
const { withCronLeaseLock } = require("./cronLeaseLock");

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

let isSweepRunning = false;
let intervalHandle = null;

/**
 * Parse a BranchHours opening/closing object into minutes from 00:00 (0..1439).
 * Handles BranchHours' `closeingtimeHour` typo and 12h AM/PM or 24h fallback.
 */
const parseBranchHourToMinutes = (timeObj) => {
    if (!timeObj || typeof timeObj !== "object") return null;

    const rawHour =
        timeObj.closeingtimeHour ??
        timeObj.closingtimeHour ??
        timeObj.openingtimeHour ??
        timeObj.hours;
    const rawMinute =
        timeObj.closeingtimeMinute ??
        timeObj.closingtimeMinute ??
        timeObj.openingtimeMinute ??
        timeObj.minutes ??
        0;
    const rawPeriod =
        timeObj.closeingperiod ??
        timeObj.closingperiod ??
        timeObj.openingperiod ??
        timeObj.period ??
        "";

    if (rawHour === undefined || rawHour === null || rawHour === "") return null;

    let h = Number(rawHour);
    const m = Number(rawMinute || 0);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;

    const period = String(rawPeriod || "").trim().toUpperCase();
    if (period === "PM" && h < 12) h += 12;
    if (period === "AM" && h === 12) h = 0;

    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
};

/**
 * Find the matching BranchHours day schedule for a local YYYY-MM-DD date.
 */
const findScheduleForLocalDate = (branchHoursDoc, dateStr, timeZone = "UTC") => {
    const workingHours = branchHoursDoc?.workinghours || [];
    if (!Array.isArray(workingHours) || workingHours.length === 0) return null;

    const m = moment.tz(dateStr, "YYYY-MM-DD", timeZone || "UTC");
    if (!m.isValid()) return null;

    const isoWeekday = m.isoWeekday();
    const dayNameLower = m.format("dddd").toLowerCase();

    return (
        workingHours.find(
            (wh) => String(wh?.dayname || "").trim().toLowerCase() === dayNameLower
        ) ||
        workingHours.find((wh) => Number(wh?.dayid) === isoWeekday) ||
        null
    );
};

/**
 * Compute the UTC timestamp (ms) after which an open attendance record should be
 * auto-flagged as `needs_review`: Branch closing time (+ next-day rollover if after
 * midnight) + 2 hours, or scheduled shift end + 2 hours if later.
 */
const computeMissingClockOutCutoffMs = ({
    attendance,
    branchHoursDoc = null,
    linkedShift = null,
    timeZone = "UTC",
}) => {
    if (!attendance?.clockInUtc) return null;
    const clockInMs = new Date(attendance.clockInUtc).getTime();
    if (!Number.isFinite(clockInMs)) return null;

    const tz = branchHoursDoc?.timezone || timeZone || "UTC";
    const shiftDateLocal =
        attendance.shiftDateLocal && /^\d{4}-\d{2}-\d{2}$/.test(String(attendance.shiftDateLocal))
            ? String(attendance.shiftDateLocal)
            : moment.tz(clockInMs, tz).format("YYYY-MM-DD");

    const daySchedule = findScheduleForLocalDate(branchHoursDoc, shiftDateLocal, tz);
    let closeMoment = null;

    if (daySchedule && !daySchedule.dayoff) {
        const openMins = parseBranchHourToMinutes(daySchedule.openingtime);
        const closeMins = parseBranchHourToMinutes(daySchedule.closingtime);

        if (closeMins !== null) {
            const closeHour = Math.floor(closeMins / 60);
            const closeMinute = closeMins % 60;
            closeMoment = moment
                .tz(shiftDateLocal, "YYYY-MM-DD", tz)
                .hours(closeHour)
                .minutes(closeMinute)
                .seconds(0)
                .milliseconds(0);

            // Overnight operating hours (e.g., 17:00 -> 02:00 next morning)
            if (openMins !== null && closeMins <= openMins) {
                closeMoment = closeMoment.add(1, "day");
            } else if (closeMoment.valueOf() < clockInMs) {
                closeMoment = closeMoment.add(1, "day");
            }
        }
    }

    if (!closeMoment || !closeMoment.isValid()) {
        // Fallback: end of shift-start business day (23:59) in branch timezone
        closeMoment = moment
            .tz(shiftDateLocal, "YYYY-MM-DD", tz)
            .hours(23)
            .minutes(59)
            .seconds(0)
            .milliseconds(0);
    }

    let anchorMs = closeMoment.valueOf();
    if (linkedShift?.endUtc) {
        const shiftEndMs = new Date(linkedShift.endUtc).getTime();
        if (Number.isFinite(shiftEndMs) && shiftEndMs > anchorMs) {
            anchorMs = shiftEndMs;
        }
    }

    return anchorMs + TWO_HOURS_MS;
};

/**
 * Scan all HRMS-enabled tenant databases for open shifts past closing time + 2 hours,
 * mark them `needs_review` with an immutable audit entry, and notify branch Managers.
 */
const runMissingClockOutSweep = async (mainDB, { now = new Date() } = {}) => {
    if (!mainDB || isSweepRunning) return { skipped: true };
    isSweepRunning = true;

    const summary = {
        ownersChecked: 0,
        flaggedCount: 0,
        notifiedBranches: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid ownername email dbName")
                .lean()
        );

        const nowMs = now.getTime();
        const nowIso = now.toISOString();

        for (const owner of owners) {
            try {
                const enabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "hrms")
                );
                if (!enabled) continue;

                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));

                const AttendanceModel =
                    ownerDbConnection.models.EmployeeAttendance ||
                    ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

                const openRecords = await AttendanceModel.find({
                    ownerid: Number(owner.ownerid),
                    status: { $in: ["clocked_in", "on_break"] },
                });

                if (openRecords.length === 0) continue;

                const MiscSettingModel =
                    ownerDbConnection.models.MiscSetting ||
                    ownerDbConnection.model("MiscSetting", MiscSetting);
                const BranchModel =
                    ownerDbConnection.models.Branches ||
                    ownerDbConnection.model("Branches", Branch);
                const BranchHoursModel =
                    ownerDbConnection.models.BranchHours ||
                    ownerDbConnection.model("BranchHours", BranchHours);
                const ShiftScheduleModel =
                    ownerDbConnection.models.ShiftSchedule ||
                    ownerDbConnection.model("ShiftSchedule", ShiftSchedule);
                const EmployeeModel =
                    ownerDbConnection.models.Employee ||
                    ownerDbConnection.model("Employee", Employee_Owner);

                const branchIds = [...new Set(openRecords.map((r) => Number(r.branchid)).filter(Boolean))];
                const shiftIds = [...new Set(openRecords.map((r) => r.shiftScheduleId).filter(Boolean))];
                const empIds = [...new Set(openRecords.map((r) => Number(r.employeeid)).filter(Boolean))];

                const [miscSetting, branches, branchHoursDocs, shifts, employees] = await Promise.all([
                    MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).lean(),
                    BranchModel.find({ branchid: { $in: branchIds } }).lean(),
                    BranchHoursModel.find({ branchid: { $in: branchIds } }).lean(),
                    shiftIds.length > 0
                        ? ShiftScheduleModel.find({ shiftScheduleId: { $in: shiftIds } }).lean()
                        : [],
                    EmployeeModel.find({ employeeid: { $in: empIds } }).lean(),
                ]);

                const defaultTz = miscSetting?.timeZone || "UTC";
                const branchMap = new Map(branches.map((b) => [Number(b.branchid), b]));
                const branchHoursMap = new Map(branchHoursDocs.map((bh) => [Number(bh.branchid), bh]));
                const shiftMap = new Map(shifts.map((s) => [s.shiftScheduleId, s]));
                const employeeMap = new Map(employees.map((e) => [Number(e.employeeid), e]));

                const flaggedByBranch = new Map();

                for (const doc of openRecords) {
                    const branchId = Number(doc.branchid);
                    const branchHoursDoc = branchHoursMap.get(branchId) || null;
                    const linkedShift = doc.shiftScheduleId ? shiftMap.get(doc.shiftScheduleId) || null : null;

                    const cutoffMs = computeMissingClockOutCutoffMs({
                        attendance: doc,
                        branchHoursDoc,
                        linkedShift,
                        timeZone: defaultTz,
                    });

                    if (!cutoffMs || nowMs < cutoffMs) continue;

                    const before = buildAuditSnapshot(doc);
                    doc.status = "needs_review";
                    doc.missingClockOutFlaggedAtUtc = nowIso;
                    doc.updatedAt = nowIso;
                    doc.auditLogs.push({
                        action: "auto_flag_missing_clock_out",
                        editedBy: "SYSTEM",
                        editedByName: "System Safety Cron",
                        reason: "Missing clock-out detected 2 hours after branch closing time",
                        before,
                        after: buildAuditSnapshot(doc),
                        editedAtUtc: nowIso,
                    });

                    await doc.save();
                    summary.flaggedCount += 1;

                    const emp = employeeMap.get(Number(doc.employeeid));
                    const empName =
                        `${emp?.employeefirstname || ""} ${emp?.employeelastname || ""}`.trim() ||
                        `Employee #${doc.employeeid}`;

                    if (!flaggedByBranch.has(branchId)) {
                        flaggedByBranch.set(branchId, {
                            branchName: branchMap.get(branchId)?.branchname || "",
                            shiftDateLocal: doc.shiftDateLocal || "",
                            employeeNames: [],
                        });
                    }
                    flaggedByBranch.get(branchId).employeeNames.push(empName);
                }

                for (const [branchId, info] of flaggedByBranch.entries()) {
                    try {
                        await notifyManagersOnMissingClockOut({
                            owner,
                            branchId,
                            branchName: info.branchName,
                            flaggedCount: info.employeeNames.length,
                            employeeNames: info.employeeNames,
                            shiftDateLocal: info.shiftDateLocal,
                            ownerDbConnection,
                        });
                        summary.notifiedBranches += 1;
                    } catch (notifyErr) {
                        console.error(
                            `[MissingClockOutCron] Notify failed for branch #${branchId}:`,
                            notifyErr?.message || notifyErr
                        );
                    }
                }
            } catch (ownerErr) {
                console.error(
                    `[MissingClockOutCron] Error processing owner #${owner?.ownerid}:`,
                    ownerErr?.message || ownerErr
                );
            }
        }
    } catch (err) {
        console.error("[MissingClockOutCron] Fatal sweep error:", err?.message || err);
    } finally {
        isSweepRunning = false;
    }

    return summary;
};

/**
 * Start the periodic background monitor that flags open shifts as `needs_review`
 * 2 hours after each branch's local closing time.
 */
const startMissingClockOutCron = (mainDB) => {
    if (!mainDB || intervalHandle) return;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:missing_clock_out", 10 * 60 * 1000, () =>
            runMissingClockOutSweep(mainDB)
        ).catch(() => {});

    const initialTimer = setTimeout(runLocked, 25000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, SWEEP_INTERVAL_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();
};

module.exports = {
    startMissingClockOutCron,
};
