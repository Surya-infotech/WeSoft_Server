const moment = require("moment-timezone");

const LEAVE_TYPES = ["paid_leave", "unpaid_leave", "sick_leave"];

const generateShiftTemplateId = (branchid) =>
    `TPL-${branchid}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const generateShiftScheduleId = (branchid) =>
    `SHF-${branchid}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const generateLeaveRequestId = (branchid) =>
    `LVE-${branchid}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const generateSwapRequestId = (branchid) =>
    `SWP-${branchid}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const isValidHHmm = (value) => /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(value || "").trim());

const isValidDateStr = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim());

/**
 * Resolve UTC start/end timestamps from a local YYYY-MM-DD date and HH:mm times in the branch timezone.
 * Overnight shifts (endTimeLocal <= startTimeLocal) automatically roll end date to +1 day.
 */
const buildShiftUtcWindow = (shiftDate, startTimeLocal, endTimeLocal, timeZone = "UTC") => {
    const startMoment = moment.tz(`${shiftDate} ${startTimeLocal}`, "YYYY-MM-DD HH:mm", timeZone || "UTC");
    let endMoment = moment.tz(`${shiftDate} ${endTimeLocal}`, "YYYY-MM-DD HH:mm", timeZone || "UTC");
    if (!startMoment.isValid() || !endMoment.isValid()) return null;

    const isOvernight = endMoment.valueOf() <= startMoment.valueOf();
    if (isOvernight) {
        endMoment = endMoment.clone().add(1, "day");
    }

    const grossMinutes = Math.max(0, Math.round((endMoment.valueOf() - startMoment.valueOf()) / 60000));
    return {
        startUtc: startMoment.utc().toISOString(),
        endUtc: endMoment.utc().toISOString(),
        grossMinutes,
        isOvernight,
    };
};

const computeShiftNetMinutes = (startUtc, endUtc, breakMinutes = 0) => {
    const startMs = new Date(startUtc).getTime();
    const endMs = new Date(endUtc).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
    const grossMins = Math.round((endMs - startMs) / 60000);
    return Math.max(0, grossMins - Math.max(0, Number(breakMinutes || 0)));
};

/**
 * Estimate wage cost for a scheduled shift using the employee's pay profile.
 */
const estimateShiftWageCost = ({ startUtc, endUtc, breakMinutes = 0, payProfile = {} }) => {
    const netMinutes = computeShiftNetMinutes(startUtc, endUtc, breakMinutes);
    if (netMinutes <= 0) return 0;

    const payType = payProfile?.payType || "hourly";
    const baseRate = Math.max(0, Number(payProfile?.baseRate || 0));
    if (baseRate <= 0) return 0;

    if (payType === "daily_wage") {
        return Math.round(baseRate * 100) / 100;
    }

    if (payType === "monthly_salary") {
        // Approximate daily equivalent across 26 working days/month
        return Math.round((baseRate / 26) * 100) / 100;
    }

    const overtimeEligible = payProfile?.overtimeEligible !== undefined ? Boolean(payProfile.overtimeEligible) : true;
    const overtimeMultiplier = Math.max(1, Number(payProfile?.overtimeMultiplier || 1.5));
    const dailyLimit = Number(payProfile?.standardDailyMinutes) >= 60 ? Number(payProfile.standardDailyMinutes) : 480;

    let regularMins = netMinutes;
    let overtimeMins = 0;
    if (overtimeEligible && netMinutes > dailyLimit) {
        regularMins = dailyLimit;
        overtimeMins = netMinutes - dailyLimit;
    }

    const cost = (regularMins / 60) * baseRate + (overtimeMins / 60) * baseRate * overtimeMultiplier;
    return Math.round(cost * 100) / 100;
};

/**
 * Return the Monday..Sunday YYYY-MM-DD array for the week containing `weekStart`.
 */
const resolveWeekDates = (weekStart, timeZone = "UTC") => {
    const tz = timeZone || "UTC";
    const base = weekStart && isValidDateStr(weekStart)
        ? moment.tz(weekStart, "YYYY-MM-DD", tz)
        : moment.tz(tz).startOf("isoWeek");
    const monday = base.clone().startOf("isoWeek");

    const dates = [];
    for (let i = 0; i < 7; i++) {
        dates.push(monday.clone().add(i, "days").format("YYYY-MM-DD"));
    }
    return {
        weekStart: dates[0],
        weekEnd: dates[6],
        dates,
    };
};

module.exports = {
    LEAVE_TYPES,
    generateShiftTemplateId,
    generateShiftScheduleId,
    generateLeaveRequestId,
    generateSwapRequestId,
    isValidHHmm,
    isValidDateStr,
    buildShiftUtcWindow,
    computeShiftNetMinutes,
    estimateShiftWageCost,
    resolveWeekDates,
};
