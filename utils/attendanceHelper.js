const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const moment = require("moment-timezone");
const JobHistory = require("../models/Employee/Profile/jobhistory-model");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");

const ATTENDANCE_STATUSES = [
    "clocked_in",
    "on_break",
    "clocked_out",
    "needs_review",
    "approved",
    "locked",
];

const generateAttendanceId = (branchid) => {
    const suffix = Math.random().toString(36).slice(2, 7).toUpperCase();
    return `ATT-${branchid}-${Date.now()}-${suffix}`;
};

const findOwnerSafely = async (OwnerModel, rawOwnerId) => {
    if (!rawOwnerId) return null;
    const str = String(rawOwnerId).trim();
    if (mongoose.Types.ObjectId.isValid(str)) {
        const byObjectId = await OwnerModel.findById(str);
        if (byObjectId) return byObjectId;
    }
    if (/^\d+$/.test(str)) {
        return await OwnerModel.findOne({ ownerid: Number(str) });
    }
    return null;
};

/**
 * Safely resolve the owner identifier from params/body/query/req.user,
 * falling back to EmployeeDB JobHistory for Manager tokens when `:ownerId` is omitted.
 */
const resolveOwnerIdFromRequest = async (req) => {
    const direct =
        req.params?.ownerId ||
        req.body?.ownerId ||
        req.query?.ownerId ||
        req.user?.ownerid;
    if (direct) return direct;

    if (req.user?.employeeid) {
        try {
            await connectEmployeeDB();
            const empDb = getEmployeeDBConnection();
            if (empDb) {
                const job = await JobHistory(empDb)
                    .findOne({ employeeid: Number(req.user.employeeid), status: true })
                    .sort({ _id: -1 })
                    .lean();
                if (job?.ownerid) return job.ownerid;
            }
        } catch (err) {
            console.log("Error resolving Manager ownerId from JobHistory:", err?.message || err);
        }
    }

    return req.userType === "Owner" ? req.user?._id || null : null;
};

const findBranchSafely = async (BranchModel, rawBranchId) => {
    if (!rawBranchId) return null;
    const str = String(rawBranchId).trim();
    if (/^\d+$/.test(str)) {
        const byNum = await BranchModel.findOne({ branchid: Number(str) });
        if (byNum) return byNum;
    }
    if (mongoose.Types.ObjectId.isValid(str)) {
        return await BranchModel.findById(str);
    }
    return null;
};

const calculateDistanceMeters = (lat1, lng1, lat2, lng2) => {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const earthRadiusMeters = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) *
            Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(earthRadiusMeters * c);
};

const evaluateGeofence = (laborSettings = {}, rawGeo = null, clockInMethod = "pos_pin") => {
    const enabled = Boolean(laborSettings?.enableGpsGeofence);
    const branchLat = Number(laborSettings?.branchLat);
    const branchLng = Number(laborSettings?.branchLng);
    const radiusMeters = Number(laborSettings?.radiusMeters) || 150;

    const hasValidBranchCoords =
        Number.isFinite(branchLat) &&
        Number.isFinite(branchLng) &&
        Math.abs(branchLat) <= 90 &&
        Math.abs(branchLng) <= 180;

    const empLat = rawGeo?.lat !== undefined && rawGeo?.lat !== null && rawGeo?.lat !== "" ? Number(rawGeo.lat) : null;
    const empLng = rawGeo?.lng !== undefined && rawGeo?.lng !== null && rawGeo?.lng !== "" ? Number(rawGeo.lng) : null;
    const hasValidEmpCoords =
        empLat !== null &&
        empLng !== null &&
        Number.isFinite(empLat) &&
        Number.isFinite(empLng);

    if (!hasValidEmpCoords) {
        if (enabled && clockInMethod === "mobile_app" && hasValidBranchCoords) {
            return {
                allowed: false,
                errorMessage: "GPS location is required by branch labor rules to clock in from mobile",
                clockInGeo: { lat: null, lng: null, distanceMeters: null, withinGeofence: false },
            };
        }
        return {
            allowed: true,
            clockInGeo: { lat: null, lng: null, distanceMeters: null, withinGeofence: null },
        };
    }

    if (!hasValidBranchCoords) {
        return {
            allowed: true,
            clockInGeo: { lat: empLat, lng: empLng, distanceMeters: null, withinGeofence: null },
        };
    }

    const distanceMeters = calculateDistanceMeters(branchLat, branchLng, empLat, empLng);
    const withinGeofence = distanceMeters <= radiusMeters;

    if (enabled && clockInMethod === "mobile_app" && !withinGeofence) {
        return {
            allowed: false,
            errorMessage: `Outside branch GPS geofence (${distanceMeters}m away, allowed ${radiusMeters}m)`,
            clockInGeo: { lat: empLat, lng: empLng, distanceMeters, withinGeofence: false },
        };
    }

    return {
        allowed: true,
        clockInGeo: { lat: empLat, lng: empLng, distanceMeters, withinGeofence },
    };
};

const computeBreakTotals = (breaks = []) => {
    let paidBreakMinutes = 0;
    let unpaidBreakMinutes = 0;
    const normalizedBreaks = [];

    for (const br of Array.isArray(breaks) ? breaks : []) {
        if (!br || !br.startUtc) continue;
        const start = new Date(br.startUtc);
        const end = br.endUtc ? new Date(br.endUtc) : null;
        if (isNaN(start.getTime())) continue;

        let breakMinutes = 0;
        if (end && !isNaN(end.getTime()) && end.getTime() >= start.getTime()) {
            breakMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
        } else if (typeof br.breakMinutes === "number" && br.breakMinutes > 0 && end) {
            breakMinutes = Math.round(br.breakMinutes);
        }

        const isPaid = Boolean(br.isPaid);
        if (end) {
            if (isPaid) paidBreakMinutes += breakMinutes;
            else unpaidBreakMinutes += breakMinutes;
        }

        normalizedBreaks.push({
            startUtc: start.toISOString(),
            endUtc: end && !isNaN(end.getTime()) ? end.toISOString() : null,
            isPaid,
            breakMinutes,
        });
    }

    return { normalizedBreaks, paidBreakMinutes, unpaidBreakMinutes };
};

const computeAttendanceTotals = ({
    clockInUtc,
    clockOutUtc,
    breaks = [],
    laborSettings = {},
    payProfile = {},
}) => {
    const inDate = clockInUtc ? new Date(clockInUtc) : null;
    const outDate = clockOutUtc ? new Date(clockOutUtc) : null;
    const { normalizedBreaks, paidBreakMinutes: explicitPaid, unpaidBreakMinutes } = computeBreakTotals(breaks);

    if (!inDate || isNaN(inDate.getTime()) || !outDate || isNaN(outDate.getTime()) || outDate.getTime() < inDate.getTime()) {
        return {
            normalizedBreaks,
            paidBreakMinutes: explicitPaid,
            unpaidBreakMinutes,
            totalWorkedMinutes: 0,
            regularMinutes: 0,
            overtimeMinutes: 0,
        };
    }

    const grossMinutes = Math.max(0, Math.round((outDate.getTime() - inDate.getTime()) / 60000));
    const autoPaidBreak =
        normalizedBreaks.length === 0 && Number(laborSettings?.autoPaidBreakMinutes) > 0
            ? Math.min(grossMinutes, Math.round(Number(laborSettings.autoPaidBreakMinutes)))
            : 0;
    const paidBreakMinutes = explicitPaid + autoPaidBreak;

    const totalWorkedMinutes = Math.max(0, grossMinutes - unpaidBreakMinutes);

    const overtimeEligible = payProfile?.overtimeEligible !== undefined ? Boolean(payProfile.overtimeEligible) : true;
    const dailyThreshold =
        Number(payProfile?.standardDailyMinutes) >= 60
            ? Math.round(Number(payProfile.standardDailyMinutes))
            : 480;

    let regularMinutes = totalWorkedMinutes;
    let overtimeMinutes = 0;

    if (overtimeEligible && totalWorkedMinutes > dailyThreshold) {
        regularMinutes = dailyThreshold;
        overtimeMinutes = totalWorkedMinutes - dailyThreshold;
    }

    return {
        normalizedBreaks,
        paidBreakMinutes,
        unpaidBreakMinutes,
        totalWorkedMinutes,
        regularMinutes,
        overtimeMinutes,
    };
};

const getAllowedActions = (activeAttendance) => {
    if (!activeAttendance) return ["clock_in"];
    if (activeAttendance.status === "clocked_in") return ["start_break", "clock_out"];
    if (activeAttendance.status === "on_break") return ["end_break", "clock_out"];
    return ["clock_in"];
};

const verifyPinAgainstPeers = async (PayProfileModel, EmployeeModel, branchid, pin, { managerOnly = false } = {}) => {
    const profiles = await PayProfileModel.find({
        branchid: Number(branchid),
        clockPinHash: { $exists: true, $nin: ["", null] },
    }).lean();

    for (const profile of profiles) {
        const isMatch = await bcrypt.compare(String(pin), profile.clockPinHash);
        if (!isMatch) continue;

        const employee = await EmployeeModel.findOne({
            employeeid: profile.employeeid,
            branchid: Number(branchid),
            status: true,
        }).lean();
        if (!employee) continue;

        if (managerOnly && String(employee.role || "").trim().toLowerCase() !== "manager") {
            return { matched: false, notManager: true };
        }
        return { matched: true, employee, payProfile: profile };
    }
    return { matched: false, notManager: false };
};

const buildAuditSnapshot = (doc) => {
    if (!doc) return null;
    return {
        clockInUtc: doc.clockInUtc ? new Date(doc.clockInUtc).toISOString() : null,
        clockOutUtc: doc.clockOutUtc ? new Date(doc.clockOutUtc).toISOString() : null,
        breaks: (doc.breaks || []).map((b) => ({
            startUtc: b.startUtc ? new Date(b.startUtc).toISOString() : null,
            endUtc: b.endUtc ? new Date(b.endUtc).toISOString() : null,
            isPaid: Boolean(b.isPaid),
            breakMinutes: Number(b.breakMinutes || 0),
        })),
        totalWorkedMinutes: Number(doc.totalWorkedMinutes || 0),
        regularMinutes: Number(doc.regularMinutes || 0),
        overtimeMinutes: Number(doc.overtimeMinutes || 0),
        status: doc.status,
    };
};

const formatDateInTimeZone = (utcDate, timeZone = "UTC", format = "YYYY-MM-DD HH:mm") => {
    if (!utcDate) return "";
    const d = new Date(utcDate);
    if (isNaN(d.getTime())) return "";
    return moment.tz(d, timeZone || "UTC").format(format);
};

/**
 * Return true once an attendance record has been finalized/locked into a payroll run.
 */
const isAttendanceLocked = (doc) => {
    if (!doc) return false;
    return doc.status === "locked" || Boolean(doc.payrollRunId);
};

/**
 * Attribute a punch (including overnight shifts spanning 00:00 local time) to the
 * shift-start business day when matched to a scheduled shift, or its local clock-in date.
 */
const resolveShiftDateLocal = (clockInUtc, matchedShift = null, timeZone = "UTC") => {
    if (matchedShift?.shiftDate && /^\d{4}-\d{2}-\d{2}$/.test(String(matchedShift.shiftDate).trim())) {
        return String(matchedShift.shiftDate).trim();
    }
    const tz = timeZone || "UTC";
    const dt = clockInUtc ? new Date(clockInUtc) : new Date();
    if (isNaN(dt.getTime())) {
        return moment.tz(tz).format("YYYY-MM-DD");
    }
    return moment.tz(dt, tz).format("YYYY-MM-DD");
};

module.exports = {
    ATTENDANCE_STATUSES,
    generateAttendanceId,
    findOwnerSafely,
    findBranchSafely,
    evaluateGeofence,
    computeBreakTotals,
    computeAttendanceTotals,
    getAllowedActions,
    verifyPinAgainstPeers,
    buildAuditSnapshot,
    formatDateInTimeZone,
    isAttendanceLocked,
    resolveShiftDateLocal,
    resolveOwnerIdFromRequest,
};