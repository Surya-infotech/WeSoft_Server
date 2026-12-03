const moment = require("moment-timezone");

const parseToMinutes = (t) => {
    if (!t) return null;
    let h = Number(t.openingtimeHour || t.closeingtimeHour || t.hours || 0);
    const m = Number(t.openingtimeMinute || t.closeingtimeMinute || t.minutes || 0);
    const p = (t.openingperiod || t.closeingperiod || t.period || "AM").toUpperCase();
    if (p === "PM" && h < 12) h += 12;
    if (p === "AM" && h === 12) h = 0;
    return h * 60 + m;
};

/**
 * Evaluates whether a branch is open, closed, on break, or after hours.
 * @param {Object} branchHoursDoc - Document from branchours-model with { timezone, workinghours }
 * @param {Object} branchSetting - Document from branchsetting-model with { afterHoursOrdering, ordertypes }
 * @param {String} requestedOrderType - Optional order type being placed (e.g. "Delivery", "Pickup", "Takeaway", "Dine-in")
 * @returns {Object} { isOpen, isAfterHours, canOrder, statusMessage, allowedOrderTypes }
 */
function evaluateBranchOperatingHours({ branchHoursDoc, branchSetting, requestedOrderType = null }) {
    const timezone = branchHoursDoc?.timezone || "Australia/Sydney";
    const branchNow = moment().tz(timezone);
    const currentIsoWeekday = branchNow.isoWeekday(); // 1 = Monday ... 7 = Sunday
    const branchLocalDay = branchNow.format("dddd");

    const todaySchedule = (branchHoursDoc?.workinghours || []).find(wh => Number(wh.dayid) === currentIsoWeekday);

    let isOpen = true;
    let statusMessage = "Branch is Open";

    if (!todaySchedule || todaySchedule.dayoff) {
        isOpen = false;
        statusMessage = `Branch is closed today (${branchLocalDay})`;
    } else {
        const currentMinutes = branchNow.hours() * 60 + branchNow.minutes();
        const openMinutes = parseToMinutes(todaySchedule.openingtime);
        const closeMinutes = parseToMinutes(todaySchedule.closingtime);

        if (openMinutes != null && closeMinutes != null) {
            if (currentMinutes < openMinutes || currentMinutes > closeMinutes) {
                isOpen = false;
                const openStr = `${todaySchedule.openingtime?.openingtimeHour || 12}:${String(todaySchedule.openingtime?.openingtimeMinute || 0).padStart(2, '0')} ${todaySchedule.openingtime?.openingperiod || 'AM'}`;
                const closeStr = `${todaySchedule.closingtime?.closeingtimeHour || 12}:${String(todaySchedule.closingtime?.closeingtimeMinute || 0).padStart(2, '0')} ${todaySchedule.closingtime?.closeingperiod || 'PM'}`;
                statusMessage = `Branch operating hours are complete (${openStr} - ${closeStr})`;
            }
        }

        if (isOpen && Array.isArray(todaySchedule.breaktimes)) {
            for (const bt of todaySchedule.breaktimes) {
                const bStart = parseToMinutes(bt.breakstarttime);
                const bEnd = parseToMinutes(bt.breakendtime);
                if (bStart != null && bEnd != null && currentMinutes >= bStart && currentMinutes <= bEnd) {
                    isOpen = false;
                    statusMessage = "Branch is currently on a scheduled break";
                    break;
                }
            }
        }
    }

    const afterHours = branchSetting?.afterHoursOrdering;
    const isAfterHoursEnabled = Boolean(afterHours?.status);
    const allowedOrderTypes = Array.isArray(afterHours?.allowedOrderTypes) ? afterHours.allowedOrderTypes : [];

    if (isOpen) {
        return {
            isOpen: true,
            isAfterHours: false,
            canOrder: true,
            statusMessage: "Branch is Open",
            allowedOrderTypes,
            timezone,
            branchNow: branchNow.format(),
        };
    }

    // Branch is NOT open (operating hours completed, day off, or break)
    if (!isAfterHoursEnabled) {
        return {
            isOpen: false,
            isAfterHours: false,
            canOrder: false,
            statusMessage,
            allowedOrderTypes: [],
            timezone,
            branchNow: branchNow.format(),
        };
    }

    // After hours ordering is enabled
    if (requestedOrderType) {
        const reqLower = String(requestedOrderType).trim().toLowerCase();
        const isTypeAllowed = allowedOrderTypes.some(t => t.toLowerCase() === reqLower);
        return {
            isOpen: false,
            isAfterHours: true,
            canOrder: isTypeAllowed,
            statusMessage: isTypeAllowed
                ? `After-hours ordering is active for ${requestedOrderType}`
                : `${requestedOrderType} is not available after branch hours. Available after-hours: ${allowedOrderTypes.join(", ") || "None"}`,
            allowedOrderTypes,
            timezone,
            branchNow: branchNow.format(),
        };
    }

    return {
        isOpen: false,
        isAfterHours: true,
        canOrder: allowedOrderTypes.length > 0,
        statusMessage: `After-hours ordering active for: ${allowedOrderTypes.join(", ")}`,
        allowedOrderTypes,
        timezone,
        branchNow: branchNow.format(),
    };
}

module.exports = {
    evaluateBranchOperatingHours,
};