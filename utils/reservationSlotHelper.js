const moment = require("moment-timezone");
const Area = require("../models/Owner/ManageTable/area-model");
const Table = require("../models/Owner/ManageTable/table-model");
const BranchHours = require("../models/Owner/Main/branchours-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const Order = require("../models/Owner/Home/Order-model");
const OwnerTableReservation = require("../models/Owner/Home/tablereservation-model");

const DEPOSIT_TRIGGERS = ["always", "min_party_size", "peak_hours", "vip_areas"];
const DEPOSIT_MODES = ["flat_per_booking", "per_guest"];
const EXCEED_BILL_POLICIES = ["no_refund", "refund_difference"];
const PEAK_DAY_CODES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

const DEFAULT_RESERVATION_SETTINGS = {
    defaultDurationMinutes: 90,
    bufferMinutes: 15,
    holdPendingSlots: true,
    allowCustomerTablePick: true,
    posWarningMinutesBefore: 60,
    noShowGraceMinutes: 15,
    requireDeposit: false,
    depositTrigger: "min_party_size",
    minPartySizeForDeposit: 6,
    peakDays: ["Fri", "Sat", "Sun"],
    peakStartTime: "18:00",
    peakEndTime: "23:00",
    vipAreaIds: [],
    vipMembershipWaivesDeposit: false,
    depositMode: "flat_per_booking",
    depositAmount: 0,
    pendingPaymentHoldMinutes: 15,
    freeCancellationHoursBefore: 24,
    partialRefundHoursBefore: 4,
    partialRefundPercent: 50,
    forfeitOnNoShow: true,
    ifDepositExceedsBill: "no_refund",
};

const NON_BLOCKING_STATUSES = new Set([
    "rejected",
    "cancelled",
    "canceled",
    "expired",
    "no show",
    "noshow",
    "completed",
    "complete",
]);

const getOrCompileModel = (conn, name, schema) =>
    conn.models[name] || conn.model(name, schema);

/**
 * Normalizes BranchSetting.reservationSettings with safe defaults.
 * @param {Object|null} branchSettingDoc
 * @returns {Object}
 */
function resolveBranchReservationSettings(branchSettingDoc) {
    const raw = branchSettingDoc?.reservationSettings || {};
    const toClampedInt = (val, fallback, min = 0, max = Infinity) => {
        if (val === "" || val === null || val === undefined) return fallback;
        const parsed = Number(val);
        if (!Number.isFinite(parsed) || parsed < min) return fallback;
        return Math.min(max, Math.round(parsed));
    };
    const toMoneyAmount = (val, fallback = 0) => {
        if (val === "" || val === null || val === undefined) return fallback;
        const parsed = Number(val);
        if (!Number.isFinite(parsed) || parsed < 0) return fallback;
        return Math.round(parsed * 100) / 100;
    };

    const rawPeakDays = Array.isArray(raw.peakDays)
        ? [...new Set(raw.peakDays.map((d) => String(d || "").trim()).filter((d) => PEAK_DAY_CODES.includes(d)))]
        : [...DEFAULT_RESERVATION_SETTINGS.peakDays];

    const rawVipAreaIds = Array.isArray(raw.vipAreaIds)
        ? [...new Set(raw.vipAreaIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))]
        : [];

    const depositTrigger = DEPOSIT_TRIGGERS.includes(raw.depositTrigger)
        ? raw.depositTrigger
        : DEFAULT_RESERVATION_SETTINGS.depositTrigger;

    const depositMode = DEPOSIT_MODES.includes(raw.depositMode)
        ? raw.depositMode
        : DEFAULT_RESERVATION_SETTINGS.depositMode;

    const ifDepositExceedsBill = EXCEED_BILL_POLICIES.includes(raw.ifDepositExceedsBill)
        ? raw.ifDepositExceedsBill
        : DEFAULT_RESERVATION_SETTINGS.ifDepositExceedsBill;

    const peakStartTime = HHMM_REGEX.test(String(raw.peakStartTime || "").trim())
        ? String(raw.peakStartTime).trim()
        : DEFAULT_RESERVATION_SETTINGS.peakStartTime;

    const peakEndTime = HHMM_REGEX.test(String(raw.peakEndTime || "").trim())
        ? String(raw.peakEndTime).trim()
        : DEFAULT_RESERVATION_SETTINGS.peakEndTime;

    return {
        tablereservation: Boolean(branchSettingDoc?.tablereservation),
        defaultDurationMinutes: toClampedInt(
            raw.defaultDurationMinutes,
            DEFAULT_RESERVATION_SETTINGS.defaultDurationMinutes,
            15,
            480
        ),
        bufferMinutes: toClampedInt(
            raw.bufferMinutes,
            DEFAULT_RESERVATION_SETTINGS.bufferMinutes,
            0,
            180
        ),
        holdPendingSlots:
            raw.holdPendingSlots !== undefined
                ? Boolean(raw.holdPendingSlots)
                : DEFAULT_RESERVATION_SETTINGS.holdPendingSlots,
        allowCustomerTablePick:
            raw.allowCustomerTablePick !== undefined
                ? Boolean(raw.allowCustomerTablePick)
                : DEFAULT_RESERVATION_SETTINGS.allowCustomerTablePick,
        posWarningMinutesBefore: toClampedInt(
            raw.posWarningMinutesBefore,
            DEFAULT_RESERVATION_SETTINGS.posWarningMinutesBefore,
            0,
            240
        ),
        noShowGraceMinutes: toClampedInt(
            raw.noShowGraceMinutes,
            DEFAULT_RESERVATION_SETTINGS.noShowGraceMinutes,
            0,
            120
        ),
        requireDeposit:
            raw.requireDeposit !== undefined
                ? Boolean(raw.requireDeposit)
                : DEFAULT_RESERVATION_SETTINGS.requireDeposit,
        depositTrigger,
        minPartySizeForDeposit: toClampedInt(
            raw.minPartySizeForDeposit,
            DEFAULT_RESERVATION_SETTINGS.minPartySizeForDeposit,
            1,
            100
        ),
        peakDays: rawPeakDays,
        peakStartTime,
        peakEndTime,
        vipAreaIds: rawVipAreaIds,
        vipMembershipWaivesDeposit:
            raw.vipMembershipWaivesDeposit !== undefined
                ? Boolean(raw.vipMembershipWaivesDeposit)
                : DEFAULT_RESERVATION_SETTINGS.vipMembershipWaivesDeposit,
        depositMode,
        depositAmount: toMoneyAmount(
            raw.depositAmount,
            DEFAULT_RESERVATION_SETTINGS.depositAmount
        ),
        pendingPaymentHoldMinutes: toClampedInt(
            raw.pendingPaymentHoldMinutes,
            DEFAULT_RESERVATION_SETTINGS.pendingPaymentHoldMinutes,
            5,
            120
        ),
        freeCancellationHoursBefore: toClampedInt(
            raw.freeCancellationHoursBefore,
            DEFAULT_RESERVATION_SETTINGS.freeCancellationHoursBefore,
            0,
            720
        ),
        partialRefundHoursBefore: toClampedInt(
            raw.partialRefundHoursBefore,
            DEFAULT_RESERVATION_SETTINGS.partialRefundHoursBefore,
            0,
            720
        ),
        partialRefundPercent: toClampedInt(
            raw.partialRefundPercent,
            DEFAULT_RESERVATION_SETTINGS.partialRefundPercent,
            0,
            100
        ),
        forfeitOnNoShow:
            raw.forfeitOnNoShow !== undefined
                ? Boolean(raw.forfeitOnNoShow)
                : DEFAULT_RESERVATION_SETTINGS.forfeitOnNoShow,
        ifDepositExceedsBill,
    };
}

/**
 * Validates business invariants for normalized reservation deposit settings.
 * @param {Object} settings
 * @returns {{ valid: boolean, message?: string }}
 */
function validateDepositPolicySettings(settings) {
    if (!settings || !settings.requireDeposit) {
        return { valid: true };
    }
    if (!Number.isFinite(Number(settings.depositAmount)) || Number(settings.depositAmount) <= 0) {
        return { valid: false, message: "Deposit amount must be greater than 0 when booking deposit is enabled" };
    }
    if (Number(settings.partialRefundHoursBefore) > Number(settings.freeCancellationHoursBefore)) {
        return { valid: false, message: "Partial refund cutoff hours cannot exceed free cancellation hours" };
    }
    if (settings.depositTrigger === "peak_hours") {
        if (!Array.isArray(settings.peakDays) || settings.peakDays.length === 0) {
            return { valid: false, message: "Select at least one peak day when trigger is Peak Hours" };
        }
        if (settings.peakStartTime === settings.peakEndTime) {
            return { valid: false, message: "Peak start time and end time cannot be the same" };
        }
    }
    if (settings.depositTrigger === "vip_areas" && (!Array.isArray(settings.vipAreaIds) || settings.vipAreaIds.length === 0)) {
        return { valid: false, message: "Select at least one VIP dining area when trigger is VIP Areas" };
    }
    return { valid: true };
}

/**
 * Resolves which reservation statuses actively lock a table slot.
 * @param {boolean} holdPendingSlots
 * @returns {string[]}
 */
function getBlockingStatuses(holdPendingSlots = true) {
    return holdPendingSlots
        ? ["Pending", "Pending Payment", "Confirmed", "Seated"]
        : ["Pending Payment", "Confirmed", "Seated"];
}

/**
 * Parses a reservation status string to see if it actively holds a slot.
 * @param {string} status
 * @param {boolean} holdPendingSlots
 * @returns {boolean}
 */
function isBlockingStatus(status, holdPendingSlots = true) {
    const normalized = String(status || "").trim().toLowerCase();
    if (!normalized || NON_BLOCKING_STATUSES.has(normalized)) return false;
    if (normalized === "pending payment" || normalized === "pending_payment") return true;
    if (normalized === "pending") return Boolean(holdPendingSlots);
    return normalized === "confirmed" || normalized === "seated";
}

/**
 * Evaluates a Pending/Confirmed reservation against No-Show Grace Period.
 * Seated or terminal statuses are never marked grace-expired.
 */
function evaluateReservationGraceState(
    reservation,
    fallbackTimezone = "UTC",
    noShowGraceMinutes = DEFAULT_RESERVATION_SETTINGS.noShowGraceMinutes,
    nowDate = new Date()
) {
    const normalized = String(reservation?.status || "").trim().toLowerCase();
    const graceMins = Math.max(0, Number(noShowGraceMinutes) || 0);
    if (normalized !== "pending" && normalized !== "confirmed") {
        return {
            isPendingOrConfirmed: false,
            noShowGraceMinutes: graceMins,
            graceStatus: null,
            isWithinGrace: false,
            isGraceExpired: false,
            minutesRemaining: 0,
            minutesOverdue: 0,
            graceDeadlineUtc: null,
        };
    }

    const slotWindow = resolveReservationSlotWindow(reservation, fallbackTimezone);
    if (!slotWindow?.startUtc) {
        return {
            isPendingOrConfirmed: true,
            noShowGraceMinutes: graceMins,
            graceStatus: null,
            isWithinGrace: false,
            isGraceExpired: false,
            minutesRemaining: 0,
            minutesOverdue: 0,
            graceDeadlineUtc: null,
        };
    }

    const startMs = slotWindow.startUtc.getTime();
    const graceDeadlineMs = startMs + graceMins * 60000;
    const nowMs = nowDate.getTime();
    const graceDeadlineUtc = new Date(graceDeadlineMs).toISOString();

    if (nowMs < startMs) {
        return {
            isPendingOrConfirmed: true,
            noShowGraceMinutes: graceMins,
            graceStatus: "upcoming",
            isWithinGrace: false,
            isGraceExpired: false,
            minutesRemaining: Math.ceil((graceDeadlineMs - nowMs) / 60000),
            minutesOverdue: 0,
            graceDeadlineUtc,
        };
    }

    if (nowMs <= graceDeadlineMs) {
        return {
            isPendingOrConfirmed: true,
            noShowGraceMinutes: graceMins,
            graceStatus: "in_grace",
            isWithinGrace: true,
            isGraceExpired: false,
            minutesRemaining: Math.max(0, Math.ceil((graceDeadlineMs - nowMs) / 60000)),
            minutesOverdue: Math.max(0, Math.floor((nowMs - startMs) / 60000)),
            graceDeadlineUtc,
        };
    }

    return {
        isPendingOrConfirmed: true,
        noShowGraceMinutes: graceMins,
        graceStatus: "grace_expired",
        isWithinGrace: false,
        isGraceExpired: true,
        minutesRemaining: 0,
        minutesOverdue: Math.max(1, Math.floor((nowMs - startMs) / 60000)),
        minutesPastGrace: Math.max(1, Math.floor((nowMs - graceDeadlineMs) / 60000)),
        graceDeadlineUtc,
    };
}

/**
 * Checks whether a reservation is both in a blocking status AND has not expired its No-Show Grace Period.
 */
function isReservationActivelyHoldingSlot(
    reservation,
    holdPendingSlots = true,
    fallbackTimezone = "UTC",
    noShowGraceMinutes = DEFAULT_RESERVATION_SETTINGS.noShowGraceMinutes,
    nowDate = new Date()
) {
    if (!isBlockingStatus(reservation?.status, holdPendingSlots)) return false;
    const normalized = String(reservation?.status || "").trim().toLowerCase();
    if (normalized === "seated") return true;
    if (normalized === "pending payment" || normalized === "pending_payment" || reservation?.deposit?.status === "pending_payment") {
        const holdExpIso = reservation?.deposit?.holdExpiresAtUtc;
        if (holdExpIso) {
            const expMs = new Date(holdExpIso).getTime();
            if (Number.isFinite(expMs) && nowDate.getTime() > expMs) {
                return false;
            }
        }
    }
    const grace = evaluateReservationGraceState(reservation, fallbackTimezone, noShowGraceMinutes, nowDate);
    return !grace.isGraceExpired;
}

/**
 * Parses a time object from branchours-model into minutes since midnight.
 */
function parseBranchHourEntryToMinutes(entry, type) {
    if (!entry) return null;
    let h;
    let m;
    let p;

    if (type === "open") {
        h = entry.openingtimeHour;
        m = entry.openingtimeMinute ?? 0;
        p = entry.openingperiod;
    } else if (type === "close") {
        h = entry.closeingtimeHour;
        m = entry.closeingtimeMinute ?? 0;
        p = entry.closeingperiod;
    } else if (type === "breakStart") {
        h = entry.breakstarttimeHour;
        m = entry.breakstarttimeMinute ?? 0;
        p = entry.breakstartperiod;
    } else if (type === "breakEnd") {
        h = entry.breakendtimeHour;
        m = entry.breakendtimeMinute ?? 0;
        p = entry.breakendperiod;
    }

    if (h == null || !p) return null;
    let hour = Number(h);
    const minute = Number(m) || 0;
    const period = String(p).trim().toUpperCase();
    if (!Number.isFinite(hour)) return null;
    if (period === "PM" && hour < 12) hour += 12;
    if (period === "AM" && hour === 12) hour = 0;
    return hour * 60 + minute;
}

function formatMinutes12h(minutes) {
    if (!Number.isFinite(minutes)) return "";
    const wrapped = ((minutes % 1440) + 1440) % 1440;
    const h24 = Math.floor(wrapped / 60);
    const m = wrapped % 60;
    const period = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

/**
 * Parses YYYY-MM-DD + (HH:mm or hh:mm AM/PM) strictly inside a branch timezone.
 * @param {string} dateStr
 * @param {string} timeStr
 * @param {string} timezone
 * @returns {import("moment-timezone").Moment|null}
 */
function parseBranchDateTime(dateStr, timeStr, timezone = "UTC") {
    if (!dateStr || !timeStr) return null;
    const tz = timezone && moment.tz.zone(timezone) ? timezone : "UTC";
    const cleanDate = String(dateStr).trim();
    const cleanTime = String(timeStr).trim().replace(/\s+/g, " ");
    const parsed = moment.tz(
        `${cleanDate} ${cleanTime}`,
        ["YYYY-MM-DD HH:mm", "YYYY-MM-DD H:mm", "YYYY-MM-DD hh:mm A", "YYYY-MM-DD h:mm A"],
        true,
        tz
    );
    return parsed.isValid() ? parsed : null;
}

/**
 * Checks whether a candidate moment falls within the branch's open working hours
 * (including overnight closing times and excluding scheduled breaks).
 * @param {Object} params
 * @returns {{ isOpen: boolean, message: string }}
 */
function checkBranchHoursForSlot({ branchHoursDoc, slotMoment }) {
    if (!branchHoursDoc || !Array.isArray(branchHoursDoc.workinghours) || branchHoursDoc.workinghours.length === 0) {
        return { isOpen: true, message: "Branch hours not restricted" };
    }
    if (!slotMoment || !slotMoment.isValid()) {
        return { isOpen: false, message: "Invalid reservation date or time" };
    }

    const isoWeekday = slotMoment.isoWeekday(); // 1=Mon .. 7=Sun
    const schedule = branchHoursDoc.workinghours.find((wh) => Number(wh.dayid) === isoWeekday);
    const dayLabel = slotMoment.format("dddd");

    if (!schedule || schedule.dayoff) {
        return { isOpen: false, message: `Branch is closed on ${dayLabel}` };
    }

    const slotMinutes = slotMoment.hours() * 60 + slotMoment.minutes();
    const openMinutes = parseBranchHourEntryToMinutes(schedule.openingtime, "open");
    const closeMinutes = parseBranchHourEntryToMinutes(schedule.closingtime, "close");

    if (openMinutes != null && closeMinutes != null) {
        const isWithinHours =
            closeMinutes >= openMinutes
                ? slotMinutes >= openMinutes && slotMinutes <= closeMinutes
                : slotMinutes >= openMinutes || slotMinutes <= closeMinutes;

        if (!isWithinHours) {
            return {
                isOpen: false,
                message: `Selected time is outside branch operating hours (${formatMinutes12h(openMinutes)} - ${formatMinutes12h(closeMinutes)})`,
            };
        }
    }

    if (Array.isArray(schedule.breaktimes)) {
        for (const bt of schedule.breaktimes) {
            const bStart = parseBranchHourEntryToMinutes(bt.breakstarttime, "breakStart");
            const bEnd = parseBranchHourEntryToMinutes(bt.breakendtime, "breakEnd");
            if (bStart != null && bEnd != null) {
                const inBreak =
                    bEnd >= bStart
                        ? slotMinutes >= bStart && slotMinutes < bEnd
                        : slotMinutes >= bStart || slotMinutes < bEnd;
                if (inBreak) {
                    return {
                        isOpen: false,
                        message: `Selected time falls during a scheduled branch break (${formatMinutes12h(bStart)} - ${formatMinutes12h(bEnd)})`,
                    };
                }
            }
        }
    }

    return { isOpen: true, message: "Branch is open for slot" };
}

/**
 * Computes normalized slot window boundaries and validates past/branch-hours rules.
 */
function computeSlotWindow({
    dateStr,
    timeStr,
    timezone = "UTC",
    durationMinutes = DEFAULT_RESERVATION_SETTINGS.defaultDurationMinutes,
    bufferMinutes = DEFAULT_RESERVATION_SETTINGS.bufferMinutes,
    branchHoursDoc = null,
    allowPast = false,
}) {
    const resolvedTz =
        branchHoursDoc?.timezone && moment.tz.zone(branchHoursDoc.timezone)
            ? branchHoursDoc.timezone
            : timezone && moment.tz.zone(timezone)
                ? timezone
                : "UTC";

    const startMoment = parseBranchDateTime(dateStr, timeStr, resolvedTz);
    if (!startMoment) {
        return { valid: false, reason: "Invalid reservation date or time format" };
    }

    const dur = Math.max(15, Number(durationMinutes) || DEFAULT_RESERVATION_SETTINGS.defaultDurationMinutes);
    const buf = Math.max(0, Number(bufferMinutes) || 0);
    const endMoment = startMoment.clone().add(dur, "minutes");
    const endWithBufferMoment = endMoment.clone().add(buf, "minutes");

    const branchNow = moment().tz(resolvedTz);
    const isPast = startMoment.isBefore(branchNow);
    const isTodayInBranchTz = startMoment.format("YYYY-MM-DD") === branchNow.format("YYYY-MM-DD");

    if (!allowPast && isPast) {
        return {
            valid: false,
            reason: "Reservation time cannot be in the past",
            timezone: resolvedTz,
            isPast: true,
            isTodayInBranchTz,
        };
    }

    const branchHoursCheck = checkBranchHoursForSlot({ branchHoursDoc, slotMoment: startMoment });
    if (branchHoursDoc && !branchHoursCheck.isOpen && !allowPast) {
        return {
            valid: false,
            reason: branchHoursCheck.message,
            timezone: resolvedTz,
            isPast,
            isTodayInBranchTz,
            branchHoursCheck,
        };
    }

    return {
        valid: true,
        reason: "",
        timezone: resolvedTz,
        durationMinutes: dur,
        bufferMinutes: buf,
        dateStr: startMoment.format("YYYY-MM-DD"),
        time12h: startMoment.format("hh:mm A"),
        startMoment,
        endMoment,
        endWithBufferMoment,
        startUtc: startMoment.toDate(),
        endUtc: endMoment.toDate(),
        endWithBufferUtc: endWithBufferMoment.toDate(),
        isPast,
        isTodayInBranchTz,
        branchNow,
        branchHoursCheck,
    };
}

/**
 * Extracts deduplicated numeric table IDs from both primary tableid and assignedTables[].
 */
function extractReservationTableIds(reservation) {
    const ids = new Set();
    if (!reservation) return [];
    if (reservation.tableid != null && !isNaN(Number(reservation.tableid))) {
        ids.add(Number(reservation.tableid));
    }
    if (Array.isArray(reservation.assignedTables)) {
        for (const t of reservation.assignedTables) {
            if (t?.tableid != null && !isNaN(Number(t.tableid))) {
                ids.add(Number(t.tableid));
            }
        }
    }
    return Array.from(ids);
}

/**
 * Resolves a reservation's effective [startUtc, endWithBufferUtc] window,
 * falling back cleanly to reservationdate/reservationtime for legacy docs.
 */
function resolveReservationSlotWindow(
    reservation,
    fallbackTimezone = "UTC",
    fallbackDuration = DEFAULT_RESERVATION_SETTINGS.defaultDurationMinutes,
    fallbackBuffer = DEFAULT_RESERVATION_SETTINGS.bufferMinutes
) {
    if (!reservation) return null;

    if (reservation.slotStartUtc && reservation.slotEndUtc) {
        const start = new Date(reservation.slotStartUtc);
        const endWithBuffer = new Date(reservation.slotEndUtc);
        if (!isNaN(start.getTime()) && !isNaN(endWithBuffer.getTime())) {
            return { startUtc: start, endWithBufferUtc: endWithBuffer };
        }
    }

    const tz = reservation.timezone || fallbackTimezone || "UTC";
    const startMoment = parseBranchDateTime(reservation.reservationdate, reservation.reservationtime, tz);
    if (!startMoment) return null;

    const dur = Math.max(15, Number(reservation.durationMinutes) || fallbackDuration);
    const buf = reservation.bufferMinutes != null ? Math.max(0, Number(reservation.bufferMinutes)) : fallbackBuffer;

    return {
        startUtc: startMoment.toDate(),
        endWithBufferUtc: startMoment.clone().add(dur + buf, "minutes").toDate(),
    };
}

function windowsOverlap(startA, endA, startB, endB) {
    if (!startA || !endA || !startB || !endB) return false;
    const aStart = startA instanceof Date ? startA.getTime() : new Date(startA).getTime();
    const aEnd = endA instanceof Date ? endA.getTime() : new Date(endA).getTime();
    const bStart = startB instanceof Date ? startB.getTime() : new Date(startB).getTime();
    const bEnd = endB instanceof Date ? endB.getTime() : new Date(endB).getTime();
    return aStart < bEnd && bStart < aEnd;
}

/**
 * Queries OwnerDB reservations for a branch and returns all active reservations
 * whose time window overlaps [startUtc, endWithBufferUtc] on any requested tableId.
 */
async function findConflictingReservations({
    TableReservationModel,
    branchId,
    tableIds = [],
    startUtc,
    endWithBufferUtc,
    timezone = "UTC",
    defaultDurationMinutes = DEFAULT_RESERVATION_SETTINGS.defaultDurationMinutes,
    defaultBufferMinutes = DEFAULT_RESERVATION_SETTINGS.bufferMinutes,
    excludeReservationId = null,
    holdPendingSlots = true,
    noShowGraceMinutes = DEFAULT_RESERVATION_SETTINGS.noShowGraceMinutes,
}) {
    const numericTableIds = [...new Set(tableIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    if (numericTableIds.length === 0 || !startUtc || !endWithBufferUtc) {
        return [];
    }

    const tz = timezone && moment.tz.zone(timezone) ? timezone : "UTC";
    const startMoment = moment(startUtc).tz(tz);
    const candidateDates = [
        startMoment.clone().subtract(1, "day").format("YYYY-MM-DD"),
        startMoment.format("YYYY-MM-DD"),
        startMoment.clone().add(1, "day").format("YYYY-MM-DD"),
    ];

    const startUtcIso = startUtc instanceof Date ? startUtc.toISOString() : new Date(startUtc).toISOString();
    const endWithBufferUtcIso = endWithBufferUtc instanceof Date ? endWithBufferUtc.toISOString() : new Date(endWithBufferUtc).toISOString();

    const blockingStatuses = getBlockingStatuses(holdPendingSlots);
    const query = {
        branchid: Number(branchId),
        status: { $in: blockingStatuses },
        $and: [
            {
                $or: [
                    { tableid: { $in: numericTableIds } },
                    { "assignedTables.tableid": { $in: numericTableIds } },
                ],
            },
            {
                $or: [
                    { slotStartUtc: { $lt: endWithBufferUtcIso }, slotEndUtc: { $gt: startUtcIso } },
                    { slotStartUtc: { $type: "date" }, reservationdate: { $in: candidateDates } },
                    { slotStartUtc: null, reservationdate: { $in: candidateDates } },
                    { slotStartUtc: { $exists: false }, reservationdate: { $in: candidateDates } },
                ],
            },
        ],
    };

    if (excludeReservationId) {
        query._id = { $ne: excludeReservationId };
    }

    const candidates = await TableReservationModel.find(query).lean();
    const targetSet = new Set(numericTableIds);
    const conflicts = [];
    const nowDate = new Date();

    for (const resDoc of candidates) {
        if (!isReservationActivelyHoldingSlot(resDoc, holdPendingSlots, tz, noShowGraceMinutes, nowDate)) {
            continue;
        }

        const resWindow = resolveReservationSlotWindow(
            resDoc,
            tz,
            defaultDurationMinutes,
            defaultBufferMinutes
        );
        if (!resWindow) continue;

        if (windowsOverlap(startUtc, endWithBufferUtc, resWindow.startUtc, resWindow.endWithBufferUtc)) {
            const resTableIds = extractReservationTableIds(resDoc);
            const matchedTableIds = resTableIds.filter((id) => targetSet.has(id));
            if (matchedTableIds.length > 0) {
                conflicts.push({
                    ...resDoc,
                    matchedTableIds,
                    effectiveSlotStartUtc: resWindow.startUtc,
                    effectiveSlotEndUtc: resWindow.endWithBufferUtc,
                });
            }
        }
    }

    return conflicts;
}

/**
 * Computes up to `maxSuggestions` nearby open time labels (e.g. "06:30 PM", "08:30 PM")
 * for a single table on the same branch-local date when its target slot is busy.
 */
function findNearbyFreeSlotsForTable({
    tableId,
    targetStartMoment,
    timezone,
    durationMinutes,
    bufferMinutes,
    branchHoursDoc,
    tableOccupiedNow,
    tableConflictsForDay,
    maxSuggestions = 3,
}) {
    if (!targetStartMoment || !targetStartMoment.isValid()) return [];
    const branchNow = moment().tz(timezone);
    const offsets = [-90, -60, -30, 30, 60, 90, 120, -120];
    const suggestions = [];

    for (const offset of offsets) {
        if (suggestions.length >= maxSuggestions) break;
        const candStart = targetStartMoment.clone().add(offset, "minutes");
        if (candStart.format("YYYY-MM-DD") !== targetStartMoment.format("YYYY-MM-DD")) continue;
        if (candStart.isBefore(branchNow)) continue;

        const hoursCheck = checkBranchHoursForSlot({ branchHoursDoc, slotMoment: candStart });
        if (!hoursCheck.isOpen) continue;

        const candEndBuf = candStart.clone().add(durationMinutes + bufferMinutes, "minutes").toDate();
        const candStartDate = candStart.toDate();

        if (tableOccupiedNow) {
            const nowEnd = branchNow.clone().add(durationMinutes, "minutes").toDate();
            if (windowsOverlap(candStartDate, candEndBuf, branchNow.toDate(), nowEnd)) continue;
        }

        const hasConflict = tableConflictsForDay.some((c) => {
            if (!c.tableIds.includes(Number(tableId))) return false;
            return windowsOverlap(candStartDate, candEndBuf, c.startUtc, c.endWithBufferUtc);
        });

        if (!hasConflict) {
            suggestions.push({
                time24h: candStart.format("HH:mm"),
                time12h: candStart.format("hh:mm A"),
            });
        }
    }

    return suggestions.sort((a, b) => a.time24h.localeCompare(b.time24h));
}

/**
 * Computes default responsive auto-grid coordinates for tables without saved layout.
 */
function resolveTableLayout(tableDoc, indexInArea) {
    const raw = tableDoc?.layout || {};
    const hasCustomPos =
        raw.x !== null && raw.x !== undefined && !isNaN(Number(raw.x)) &&
        raw.y !== null && raw.y !== undefined && !isNaN(Number(raw.y));

    if (hasCustomPos) {
        return {
            x: Number(raw.x),
            y: Number(raw.y),
            width: Number(raw.width) || 12,
            height: Number(raw.height) || 12,
            shape: raw.shape || "rect",
            rotation: Number(raw.rotation) || 0,
            isAutoLayout: false,
        };
    }

    const cols = 4;
    const col = indexInArea % cols;
    const row = Math.floor(indexInArea / cols);
    return {
        x: 6 + col * 23,
        y: 8 + row * 24,
        width: 17,
        height: 17,
        shape: raw.shape || "rect",
        rotation: 0,
        isAutoLayout: true,
    };
}

/**
 * Builds complete area-grouped + flat floor availability for a branch, date, time, and party size.
 */
async function buildFloorAvailability({
    ownerDbConnection,
    branchId,
    dateStr,
    timeStr,
    guests = 0,
    durationMinutes = null,
    excludeReservationId = null,
    includeBookingInfo = false,
    allowPast = false,
}) {
    const numericBranchId = Number(branchId);
    const AreaModel = getOrCompileModel(ownerDbConnection, "Area", Area);
    const TableModel = getOrCompileModel(ownerDbConnection, "Table", Table);
    const BranchHoursModel = getOrCompileModel(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompileModel(ownerDbConnection, "BranchSetting", BranchSetting);
    const ReservationModel = getOrCompileModel(ownerDbConnection, "TableReservation", OwnerTableReservation);

    const [areasRaw, tablesRaw, branchHoursDoc, branchSettingDoc] = await Promise.all([
        AreaModel.find().sort({ areaname: 1 }).lean(),
        TableModel.find({ branchid: numericBranchId }).sort({ areaname: 1, tableno: 1 }).lean(),
        BranchHoursModel.findOne({ branchid: numericBranchId }).lean(),
        BranchSettingModel.findOne({ branchid: numericBranchId }).lean(),
    ]);

    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const effectiveDuration = Number(durationMinutes) || settings.defaultDurationMinutes;
    const slotWindow = computeSlotWindow({
        dateStr,
        timeStr,
        timezone: branchHoursDoc?.timezone || "UTC",
        durationMinutes: effectiveDuration,
        bufferMinutes: settings.bufferMinutes,
        branchHoursDoc,
        allowPast,
    });

    if (!slotWindow.valid) {
        return {
            valid: false,
            message: slotWindow.reason,
            timezone: slotWindow.timezone || branchHoursDoc?.timezone || "UTC",
            reservationSettings: settings,
            areas: [],
            tables: [],
        };
    }

    const tz = slotWindow.timezone;
    const candidateDates = [
        slotWindow.startMoment.clone().subtract(1, "day").format("YYYY-MM-DD"),
        slotWindow.dateStr,
        slotWindow.startMoment.clone().add(1, "day").format("YYYY-MM-DD"),
    ];

    const startUtcIso = slotWindow.startUtc instanceof Date ? slotWindow.startUtc.toISOString() : new Date(slotWindow.startUtc).toISOString();
    const endWithBufferUtcIso = slotWindow.endWithBufferUtc instanceof Date ? slotWindow.endWithBufferUtc.toISOString() : new Date(slotWindow.endWithBufferUtc).toISOString();

    const blockingStatuses = getBlockingStatuses(settings.holdPendingSlots);
    const dayQuery = {
        branchid: numericBranchId,
        status: { $in: blockingStatuses },
        $or: [
            { reservationdate: { $in: candidateDates } },
            { slotStartUtc: { $lte: endWithBufferUtcIso }, slotEndUtc: { $gte: startUtcIso } },
        ],
    };
    if (excludeReservationId) {
        dayQuery._id = { $ne: excludeReservationId };
    }

    const activeDayReservations = await ReservationModel.find(dayQuery).lean();
    const resolvedDayReservations = [];
    const nowDate = new Date();

    for (const resDoc of activeDayReservations) {
        if (!isReservationActivelyHoldingSlot(resDoc, settings.holdPendingSlots, tz, settings.noShowGraceMinutes, nowDate)) {
            continue;
        }
        const win = resolveReservationSlotWindow(
            resDoc,
            tz,
            settings.defaultDurationMinutes,
            settings.bufferMinutes
        );
        if (!win) continue;
        const tableIds = extractReservationTableIds(resDoc);
        if (tableIds.length === 0) continue;

        resolvedDayReservations.push({
            doc: resDoc,
            tableIds,
            startUtc: win.startUtc,
            endWithBufferUtc: win.endWithBufferUtc,
        });
    }

    const nowEndMoment = slotWindow.branchNow.clone().add(effectiveDuration, "minutes");
    const overlapsRightNow =
        slotWindow.isTodayInBranchTz &&
        windowsOverlap(
            slotWindow.startUtc,
            slotWindow.endWithBufferUtc,
            slotWindow.branchNow.toDate(),
            nowEndMoment.toDate()
        );

    const areaIndexCounters = new Map();
    const areaMap = new Map();
    for (const a of areasRaw) {
        areaMap.set(Number(a.areaid), {
            areaid: Number(a.areaid),
            areaname: a.areaname,
            floorCanvas: a.floorCanvas || { gridEnabled: true, widthRatio: 16, heightRatio: 10 },
            tables: [],
        });
    }

    const requestedGuests = Number(guests) || 0;
    const enrichedTables = tablesRaw.map((tbl) => {
        const aId = Number(tbl.areaid);
        const countInArea = areaIndexCounters.get(aId) || 0;
        areaIndexCounters.set(aId, countInArea + 1);

        const layout = resolveTableLayout(tbl, countInArea);
        const isActive = tbl.status !== false;
        const isOccupiedNow =
            overlapsRightNow && String(tbl.availiblity || "").trim().toLowerCase() === "occupied";

        const conflictingEntries = resolvedDayReservations.filter(
            (r) =>
                r.tableIds.includes(Number(tbl.tableid)) &&
                windowsOverlap(slotWindow.startUtc, slotWindow.endWithBufferUtc, r.startUtc, r.endWithBufferUtc)
        );

        let slotState = "available";
        let slotReason = "";
        if (!isActive) {
            slotState = "inactive";
            slotReason = "Table is disabled";
        } else if (conflictingEntries.length > 0) {
            slotState = "reserved";
            slotReason = "Reserved for this time slot";
        } else if (isOccupiedNow) {
            slotState = "occupied_now";
            slotReason = "Table is currently occupied";
        } else if (requestedGuests > 0 && Number(tbl.capacity || 0) < requestedGuests) {
            slotState = "under_capacity";
            slotReason = `Seats ${tbl.capacity || 0}, need ${requestedGuests}`;
        }

        let conflictingReservation = null;
        if (conflictingEntries.length > 0) {
            const first = conflictingEntries[0];
            const startLabel = moment(first.startUtc).tz(tz).format("hh:mm A");
            const endLabel = moment(first.endWithBufferUtc).tz(tz).format("hh:mm A");
            conflictingReservation = includeBookingInfo
                ? {
                    _id: first.doc._id,
                    reservationid: first.doc.reservationid,
                    customername: first.doc.customername,
                    phone: first.doc.phone,
                    guest: first.doc.guest,
                    status: first.doc.status,
                    reservationdate: first.doc.reservationdate,
                    reservationtime: first.doc.reservationtime,
                    slotLabel: `${startLabel} - ${endLabel}`,
                }
                : {
                    reservationtime: first.doc.reservationtime,
                    slotLabel: `${startLabel} - ${endLabel}`,
                };
        }

        const nearbyFreeSlots =
            slotState === "reserved" || slotState === "occupied_now"
                ? findNearbyFreeSlotsForTable({
                    tableId: tbl.tableid,
                    targetStartMoment: slotWindow.startMoment,
                    timezone: tz,
                    durationMinutes: effectiveDuration,
                    bufferMinutes: settings.bufferMinutes,
                    branchHoursDoc,
                    tableOccupiedNow: String(tbl.availiblity || "").trim().toLowerCase() === "occupied",
                    tableConflictsForDay: resolvedDayReservations,
                })
                : [];

        const enriched = {
            ...tbl,
            layout,
            slotState,
            slotReason,
            isSelectable: slotState === "available",
            conflictingReservation,
            nearbyFreeSlots,
        };

        if (!areaMap.has(aId)) {
            areaMap.set(aId, {
                areaid: aId,
                areaname: tbl.areaname || "Main Area",
                floorCanvas: { gridEnabled: true, widthRatio: 16, heightRatio: 10 },
                tables: [],
            });
        }
        areaMap.get(aId).tables.push(enriched);

        return enriched;
    });

    const areasWithTables = Array.from(areaMap.values()).filter((a) => a.tables.length > 0);

    return {
        valid: true,
        timezone: tz,
        slot: {
            date: slotWindow.dateStr,
            time12h: slotWindow.time12h,
            durationMinutes: slotWindow.durationMinutes,
            bufferMinutes: slotWindow.bufferMinutes,
            slotStartUtc: slotWindow.startUtc,
            slotEndUtc: slotWindow.endWithBufferUtc,
        },
        reservationSettings: settings,
        areas: areasWithTables,
        tables: enrichedTables,
    };
}

/**
 * Batch-attaches `graceInfo` and normalized `reservationSettings` summary onto reservation docs.
 */
async function enrichReservationsWithGraceInfo(ownerDbConnection, reservationsOrSingle) {
    const isArray = Array.isArray(reservationsOrSingle);
    const list = isArray ? reservationsOrSingle : (reservationsOrSingle ? [reservationsOrSingle] : []);
    if (list.length === 0) return isArray ? [] : null;

    const branchIds = [...new Set(list.map((r) => Number(r?.branchid)).filter((n) => Number.isFinite(n) && n > 0))];
    const BranchHoursModel = getOrCompileModel(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompileModel(ownerDbConnection, "BranchSetting", BranchSetting);

    const [hoursDocs, settingDocs] = await Promise.all([
        branchIds.length ? BranchHoursModel.find({ branchid: { $in: branchIds } }).lean() : [],
        branchIds.length ? BranchSettingModel.find({ branchid: { $in: branchIds } }).lean() : [],
    ]);

    const tzByBranch = new Map();
    for (const h of hoursDocs) {
        if (h?.branchid != null) tzByBranch.set(Number(h.branchid), h.timezone || "UTC");
    }
    const settingsByBranch = new Map();
    for (const s of settingDocs) {
        if (s?.branchid != null) settingsByBranch.set(Number(s.branchid), resolveBranchReservationSettings(s));
    }

    const nowDate = new Date();
    const enriched = list.map((item) => {
        const plain = item?.toObject ? item.toObject() : { ...item };
        const bId = Number(plain.branchid);
        const tz = tzByBranch.get(bId) || plain.timezone || "UTC";
        const bSettings = settingsByBranch.get(bId) || resolveBranchReservationSettings(null);
        const graceInfo = evaluateReservationGraceState(plain, tz, bSettings.noShowGraceMinutes, nowDate);
        return {
            ...plain,
            timezone: plain.timezone || tz,
            graceInfo,
        };
    });

    return isArray ? enriched : enriched[0];
}

/**
 * Builds today's non-expired upcoming reservation summaries + POS walk-in warnings per tableId.
 */
async function buildUpcomingTableWarnings({
    ownerDbConnection,
    branchId,
    includeCustomerDetails = true,
}) {
    const numericBranchId = Number(branchId);
    const BranchHoursModel = getOrCompileModel(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompileModel(ownerDbConnection, "BranchSetting", BranchSetting);
    const ReservationModel = getOrCompileModel(ownerDbConnection, "TableReservation", OwnerTableReservation);
    const OrderModel = getOrCompileModel(ownerDbConnection, "Order", Order);

    const [branchHoursDoc, branchSettingDoc] = await Promise.all([
        BranchHoursModel.findOne({ branchid: numericBranchId }).lean(),
        BranchSettingModel.findOne({ branchid: numericBranchId }).lean(),
    ]);

    const tz = branchHoursDoc?.timezone && moment.tz.zone(branchHoursDoc.timezone)
        ? branchHoursDoc.timezone
        : "UTC";
    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const branchNow = moment().tz(tz);
    const nowDate = branchNow.toDate();
    const nowMs = nowDate.getTime();
    const todayStr = branchNow.format("YYYY-MM-DD");
    const candidateDates = [
        branchNow.clone().subtract(1, "day").format("YYYY-MM-DD"),
        todayStr,
        branchNow.clone().add(1, "day").format("YYYY-MM-DD"),
    ];

    const blockingStatuses = getBlockingStatuses(settings.holdPendingSlots);
    const [activeReservations, openOrders] = await Promise.all([
        ReservationModel.find({
            branchid: numericBranchId,
            $or: [
                { status: { $in: blockingStatuses }, reservationdate: { $in: candidateDates } },
                { status: "Seated" },
            ],
        })
            .select(
                "reservationid customername phone guest reservationdate reservationtime status durationMinutes bufferMinutes slotStartUtc slotEndUtc tableid assignedTables linkedOrderNo membership deposit timezone"
            )
            .lean(),
        OrderModel.find({
            branchid: numericBranchId,
            orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] },
        })
            .select("orderno areatabledetails tableno")
            .lean(),
    ]);

    const activeOrderTableIds = new Set();
    const activeOrderTableNos = new Set();
    for (const o of openOrders) {
        if (Array.isArray(o.areatabledetails)) {
            for (const area of o.areatabledetails) {
                for (const tbl of area?.tables || []) {
                    if (tbl?.tableid != null && !isNaN(Number(tbl.tableid))) {
                        activeOrderTableIds.add(Number(tbl.tableid));
                    }
                    if (tbl?.tableno) {
                        activeOrderTableNos.add(String(tbl.tableno).trim().toLowerCase());
                    }
                }
            }
        }
        if (o.tableno) {
            for (const part of String(o.tableno).split(",")) {
                const clean = part.trim().toLowerCase();
                if (clean) activeOrderTableNos.add(clean);
            }
        }
    }

    const warningsByTableId = new Map();
    const seatedByTableId = new Map();
    const warnWindowMins = Math.max(0, Number(settings.posWarningMinutesBefore) || 0);
    const graceMins = Math.max(0, Number(settings.noShowGraceMinutes) || 0);

    for (const r of activeReservations) {
        const tableIds = extractReservationTableIds(r);
        if (tableIds.length === 0) continue;

        const statusLower = String(r.status || "").trim().toLowerCase();
        const win = resolveReservationSlotWindow(
            r,
            tz,
            settings.defaultDurationMinutes,
            settings.bufferMinutes
        );

        if (statusLower === "seated") {
            const seatedSummary = {
                _id: r._id,
                reservationid: r.reservationid,
                guest: r.guest,
                reservationdate: r.reservationdate,
                reservationtime: r.reservationtime,
                linkedOrderNo: r.linkedOrderNo ?? null,
                assignedTables: Array.isArray(r.assignedTables) ? r.assignedTables : [],
                membership: r.membership || null,
                deposit: r.deposit || null,
                ...(includeCustomerDetails
                    ? { customername: r.customername, phone: r.phone }
                    : {}),
            };
            for (const tId of tableIds) {
                if (!seatedByTableId.has(tId)) {
                    seatedByTableId.set(tId, seatedSummary);
                }
            }
        }

        if (!win?.startUtc) continue;

        const startMoment = moment(win.startUtc).tz(tz);
        const resDateStr = startMoment.format("YYYY-MM-DD");
        const startMs = win.startUtc.getTime();
        const endWithBufferMs = win.endWithBufferUtc.getTime();
        const minutesUntil = Math.round((startMs - nowMs) / 60000);
        const graceState = evaluateReservationGraceState(r, tz, graceMins, nowDate);

        if (statusLower !== "seated" && graceState.isGraceExpired) {
            continue;
        }
        if (endWithBufferMs < nowMs) {
            continue;
        }

        const isTodayOrImminent = resDateStr === todayStr || (minutesUntil >= -graceMins && minutesUntil <= Math.max(warnWindowMins, 120));
        if (!isTodayOrImminent) continue;

        const isWithinWarningWindow =
            statusLower !== "seated" &&
            !graceState.isGraceExpired &&
            minutesUntil <= warnWindowMins &&
            (minutesUntil >= 0 || graceState.isWithinGrace);

        const summary = {
            _id: r._id,
            reservationid: r.reservationid,
            guest: r.guest,
            reservationdate: r.reservationdate,
            reservationtime: r.reservationtime,
            status: r.status,
            slotStartUtc: win.startUtc,
            slotEndUtc: win.endWithBufferUtc,
            slotLabel: `${startMoment.format("hh:mm A")} - ${moment(win.endWithBufferUtc).tz(tz).format("hh:mm A")}`,
            minutesUntil,
            isWithinWarningWindow,
            graceStatus: graceState.graceStatus,
            isWithinGrace: graceState.isWithinGrace,
            minutesRemaining: graceState.minutesRemaining,
            minutesOverdue: graceState.minutesOverdue,
            membership: r.membership || null,
            ...(includeCustomerDetails
                ? { customername: r.customername, phone: r.phone }
                : {}),
        };

        for (const tId of tableIds) {
            if (!warningsByTableId.has(tId)) {
                warningsByTableId.set(tId, []);
            }
            warningsByTableId.get(tId).push(summary);
        }
    }

    for (const [, list] of warningsByTableId.entries()) {
        list.sort((a, b) => {
            const ta = a.slotStartUtc ? new Date(a.slotStartUtc).getTime() : 0;
            const tb = b.slotStartUtc ? new Date(b.slotStartUtc).getTime() : 0;
            return ta - tb;
        });
    }

    return {
        timezone: tz,
        reservationSettings: settings,
        warningsByTableId,
        seatedByTableId,
        activeOrderTableIds,
        activeOrderTableNos,
    };
}

/**
 * Attaches `upcomingReservations`, `upcomingReservationWarning`, `seatedReservation`, and `hasActiveOrder` onto tables.
 */
async function attachUpcomingWarningsToTables({
    ownerDbConnection,
    branchId,
    tables = [],
    includeCustomerDetails = true,
}) {
    const {
        timezone,
        reservationSettings,
        warningsByTableId,
        seatedByTableId,
        activeOrderTableIds,
        activeOrderTableNos,
    } = await buildUpcomingTableWarnings({
        ownerDbConnection,
        branchId,
        includeCustomerDetails,
    });

    const enrichedTables = (tables || []).map((t) => {
        const plain = t?.toObject ? t.toObject() : { ...t };
        const numericTableId = Number(plain.tableid);
        const bookings = warningsByTableId.get(numericTableId) || [];
        const warning = bookings.find((b) => b.isWithinWarningWindow) || null;
        const seatedReservation = seatedByTableId.get(numericTableId) || null;
        const hasActiveOrder = Boolean(
            activeOrderTableIds.has(numericTableId) ||
            (plain.tableno && activeOrderTableNos.has(String(plain.tableno).trim().toLowerCase()))
        );
        return {
            ...plain,
            upcomingReservations: bookings,
            upcomingReservationWarning: warning,
            seatedReservation,
            hasActiveOrder,
            posWarningMinutesBefore: reservationSettings.posWarningMinutesBefore,
        };
    });

    return {
        timezone,
        reservationSettings,
        tables: enrichedTables,
    };
}

const branchSlotMutexTails = new Map();

/**
 * Serializes slot conflict check + DB write per (dbName, branchId) so concurrent bookings
 * or table assignments cannot race past conflict checks and double-book the same table/slot.
 */
async function withBranchTableSlotLock(lockScopeKey, fn) {
    const key = String(lockScopeKey || "default");
    const prev = branchSlotMutexTails.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const nextTail = prev.then(() => gate, () => gate);
    branchSlotMutexTails.set(key, nextTail);
    await prev.catch(() => {});
    try {
        return await fn();
    } finally {
        release();
        if (branchSlotMutexTails.get(key) === nextTail) {
            branchSlotMutexTails.delete(key);
        }
    }
}

module.exports = {
    resolveBranchReservationSettings,
    validateDepositPolicySettings,
    computeSlotWindow,
    extractReservationTableIds,
    resolveReservationSlotWindow,
    windowsOverlap,
    findConflictingReservations,
    resolveTableLayout,
    buildFloorAvailability,
    enrichReservationsWithGraceInfo,
    attachUpcomingWarningsToTables,
    withBranchTableSlotLock,
};