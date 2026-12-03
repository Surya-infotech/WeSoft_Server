const moment = require("moment-timezone");

/**
 * Evaluates whether a deal/bundle is available at the current moment in the branch timezone,
 * and generates appropriate badges and status colors matching the Owner Panel POS.
 *
 * @param {Object} bundle - DealsBundles document or object
 * @param {string} branchTimezone - e.g. "Australia/Sydney", "Asia/Kolkata"
 * @param {moment.Moment} [customNow] - Optional moment instance for testing
 * @returns {Object} { isAvailable: boolean, availabilityBadge: string, sessionBadge: string, statusColor: string }
 */
function evaluateDealAvailability(bundle, branchTimezone = "Australia/Sydney", customNow = null) {
    const tz = branchTimezone || "Australia/Sydney";
    const branchNow = customNow || moment().tz(tz);
    const currentSundayIndex = branchNow.day(); // 0 = Sun, 1 = Mon ... 6 = Sat
    const branchLocalDate = branchNow.format("YYYY-MM-DD");

    const currentHourDec = branchNow.hours() + branchNow.minutes() / 60;
    let currentSessionName = null;
    if (currentHourDec >= 6.0 && currentHourDec < 11.5) currentSessionName = "Breakfast";
    else if (currentHourDec >= 11.5 && currentHourDec < 16.5) currentSessionName = "Lunch";
    else if (currentHourDec >= 16.5 && currentHourDec <= 23.5) currentSessionName = "Dinner";

    let isAvailable = true;
    let availabilityBadge = "Available";
    let statusColor = "success";

    const avail = bundle?.availability || { availabilityType: "Always" };
    const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dayNameMap = {
        sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
        sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6
    };

    if (avail.availabilityType === "Weekly") {
        const rawDays = Array.isArray(avail.availableDays) ? avail.availableDays : [];
        const seen = new Set();
        const normalizedDays = [];
        rawDays.forEach(d => {
            let dayNum = null;
            if (typeof d === "number") dayNum = d;
            else if (typeof d === "string") {
                const lower = d.trim().toLowerCase();
                if (dayNameMap[lower] !== undefined) dayNum = dayNameMap[lower];
                else {
                    const num = Number(d);
                    if (!isNaN(num)) dayNum = num;
                }
            }
            if (dayNum !== null && dayNum >= 0 && dayNum <= 6 && !seen.has(dayNum)) {
                seen.add(dayNum);
                normalizedDays.push(dayNum);
            }
        });

        if (normalizedDays.length > 0 && !normalizedDays.includes(currentSundayIndex)) {
            isAvailable = false;
            availabilityBadge = `Only on ${normalizedDays.map(d => dayLabels[d]).join(", ")}`;
            statusColor = "warning";
        } else {
            availabilityBadge = "Available Today";
            statusColor = "success";
        }
    } else if (avail.availabilityType === "Custom Date") {
        const startYMD = avail.startDate ? moment(avail.startDate).tz(tz).format("YYYY-MM-DD") : null;
        const endYMD = avail.endDate ? moment(avail.endDate).tz(tz).format("YYYY-MM-DD") : null;

        if (startYMD && branchLocalDate < startYMD) {
            isAvailable = false;
            availabilityBadge = `Starts ${moment(avail.startDate).tz(tz).format("DD MMM")}`;
            statusColor = "info";
        } else if (endYMD && branchLocalDate > endYMD) {
            isAvailable = false;
            availabilityBadge = "Expired";
            statusColor = "danger";
        } else {
            availabilityBadge = "Limited Offer";
            statusColor = "success";
        }
    } else {
        // "Always"
        availabilityBadge = "Available";
        statusColor = "success";
    }

    // Evaluate Bundle Type & Meal Sessions (for "Unlimited")
    let sessionBadge = "";
    if (bundle?.bundletype === "Unlimited" && Array.isArray(bundle.mealsessions) && bundle.mealsessions.length > 0) {
        const isSessionActive = currentSessionName && bundle.mealsessions.includes(currentSessionName);
        if (!isSessionActive) {
            isAvailable = false;
            sessionBadge = `Valid for: ${bundle.mealsessions.join(", ")}`;
            if (statusColor !== "danger") statusColor = "warning";
        } else {
            sessionBadge = `${currentSessionName} Active`;
        }
    }

    return {
        isAvailable,
        availabilityBadge,
        sessionBadge,
        statusColor
    };
}

module.exports = {
    evaluateDealAvailability
};
