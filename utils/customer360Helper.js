"use strict";

const moment = require("moment-timezone");
const OwnerCustomerSchema = require("../models/Owner/Main/customer-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const TableReservationSchema = require("../models/Owner/Home/tablereservation-model");
const CustomerMembershipSchema = require("../models/Owner/Marketing/customer-membership-model");
const CustomerRewardAccountSchema = require("../models/Owner/Marketing/customer-reward-account-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../models/Owner/System/Setting/miscsetting-model");
const { getCashbackModels } = require("./cashbackHelpers");
const { getGiftCardModels } = require("./giftCardHelpers");

const PAID_ORDER_STATUSES = new Set(["completed", "complete", "delivered"]);
const SEATED_RESERVATION_STATUSES = new Set(["seated", "completed"]);
const VALID_TIMELINE_TYPES = new Set([
    "all",
    "orders",
    "reservations",
    "membership",
    "rewards",
    "loyalty",
    "reviews",
    "wallet",
    "cashback",
    "giftcard",
    "giftcards",
    "gift_cards",
]);

const normalizePhoneDigits = (rawPhone) => String(rawPhone || "").replace(/\D/g, "");

const sanitizeStringArray = (raw, maxItems = 25, maxLen = 40) => {
    const arr = Array.isArray(raw)
        ? raw
        : typeof raw === "string"
            ? raw.split(",")
            : [];
    const seen = new Set();
    const out = [];
    for (const entry of arr) {
        const clean = String(entry ?? "").trim().slice(0, maxLen);
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
};

const validateOptionalDateStr = (raw) => {
    if (raw === undefined || raw === null || raw === "") return { valid: true, value: "" };
    const clean = String(raw).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !moment(clean, "YYYY-MM-DD", true).isValid()) {
        return { valid: false, value: clean };
    }
    return { valid: true, value: clean };
};

const roundMoney = (val, decimals = 2) => {
    const num = Number(val || 0);
    if (!Number.isFinite(num)) return 0;
    const dec = Number.isFinite(Number(decimals)) ? Number(decimals) : 2;
    return Number(num.toFixed(dec));
};

/**
 * Resolve customer segment classification matching Customer 360 rules:
 * VIP | Frequent | Dormant | New
 */
const computeCustomerSegment = ({
    hasActiveMembership = false,
    lifetimeSpend = 0,
    totalOrdersIn90Days = 0,
    totalOrdersIn30Days = 0,
    totalOrders = 0,
    daysSinceLastVisit = null,
    vipSpendThreshold = 500,
} = {}) => {
    if (hasActiveMembership || lifetimeSpend >= vipSpendThreshold) {
        return "VIP";
    }
    if (totalOrdersIn90Days >= 5) {
        return "Frequent";
    }
    if (daysSinceLastVisit !== null && daysSinceLastVisit > 45) {
        return "Dormant";
    }
    if (totalOrders <= 1 && (daysSinceLastVisit === null || daysSinceLastVisit <= 30)) {
        return "New";
    }
    if (totalOrdersIn30Days <= 1 && totalOrders <= 1) {
        return "New";
    }
    return "Frequent";
};

const buildReservationTimestampUtc = (resDoc, timeZone = "UTC") => {
    if (resDoc?.slotStartUtc) {
        const m = moment(resDoc.slotStartUtc);
        if (m.isValid()) return m.toISOString();
    }
    if (resDoc?.reservationdate) {
        const tz = resDoc.timezone || timeZone || "UTC";
        const timePart = String(resDoc.reservationtime || "12:00").trim();
        const combined = moment.tz(
            `${resDoc.reservationdate} ${timePart}`,
            ["YYYY-MM-DD HH:mm", "YYYY-MM-DD hh:mm A", "YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD"],
            tz
        );
        if (combined.isValid()) return combined.utc().toISOString();
    }
    if (resDoc?.createdAt) {
        const m = moment(resDoc.createdAt);
        if (m.isValid()) return m.toISOString();
    }
    return new Date(0).toISOString();
};

const formatCurrencyFromBranch = (branch = null, firstOrder = null) => {
    if (branch) {
        return {
            currency: branch.currency || firstOrder?.currency || "",
            currencysymbol: branch.currencysymbol || firstOrder?.currencysymbol || "$",
            currencyposition: branch.currencyposition || firstOrder?.currencyposition || "left",
            decimal: branch.decimal ?? firstOrder?.decimal ?? 2,
            thousandseparator: branch.thousandseparator || firstOrder?.thousandseparator || ",",
            decimalseparator: branch.decimalseparator || firstOrder?.decimalseparator || ".",
        };
    }
    if (firstOrder) {
        return {
            currency: firstOrder.currency || "",
            currencysymbol: firstOrder.currencysymbol || "$",
            currencyposition: firstOrder.currencyposition || "left",
            decimal: firstOrder.decimal ?? 2,
            thousandseparator: firstOrder.thousandseparator || ",",
            decimalseparator: firstOrder.decimalseparator || ".",
        };
    }
    return {
        currency: "",
        currencysymbol: "$",
        currencyposition: "left",
        decimal: 2,
        thousandseparator: ",",
        decimalseparator: ".",
    };
};

/**
 * Aggregate 360-degree KPIs, preferences, loyalty/membership, and paginated timeline
 * for a single guest across orders, reservations, memberships, and reviews.
 */
const buildCustomer360Analytics = ({
    customerRecord = null,
    orders = [],
    reservations = [],
    memberships = [],
    reviews = [],
    rewardLedger = [],
    rewardAccounts = [],
    walletLedger = [],
    walletAccounts = [],
    giftCards = [],
    branches = [],
    timeZone = "UTC",
    dateFormat = "DD/MM/YYYY",
    timeFormat = "HH:mm",
    branchIdFilter = null,
    fromDate = null,
    toDate = null,
    timelineType = "all",
    page = 1,
    limit = 20,
    vipSpendThreshold = 500,
    now = new Date(),
}) => {
    const branchMap = new Map((branches || []).map((b) => [Number(b.branchid), b]));
    const parsedBranchId =
        branchIdFilter && branchIdFilter !== "all" ? Number(branchIdFilter) : null;
    const hasBranchFilter = Number.isFinite(parsedBranchId) && parsedBranchId > 0;

    const tz = timeZone || "UTC";
    const startMs = fromDate
        ? moment.tz(String(fromDate).slice(0, 10), "YYYY-MM-DD", tz).startOf("day").valueOf()
        : null;
    const endMs = toDate
        ? moment.tz(String(toDate).slice(0, 10), "YYYY-MM-DD", tz).endOf("day").valueOf()
        : null;

    const inDateWindow = (isoOrDate) => {
        if (startMs === null && endMs === null) return true;
        const ms = new Date(isoOrDate).getTime();
        if (!Number.isFinite(ms)) return false;
        if (startMs !== null && ms < startMs) return false;
        if (endMs !== null && ms > endMs) return false;
        return true;
    };

    const matchesBranch = (bid) => {
        if (!hasBranchFilter) return true;
        return Number(bid) === parsedBranchId;
    };

    const currencyBranch = hasBranchFilter
        ? branchMap.get(parsedBranchId) || null
        : branches?.[0] || null;
    const selectedBusinessId =
        currencyBranch?.businessid != null && Number.isFinite(Number(currencyBranch.businessid))
            ? Number(currencyBranch.businessid)
            : null;
    const selectedBranchCurr = String(currencyBranch?.currency || "").trim().toUpperCase();

    const matchesBranchOrCurrency = (row, currField = "currency") => {
        if (!hasBranchFilter) return true;
        if (selectedBusinessId != null && row?.businessid != null && Number(row.businessid) !== selectedBusinessId) {
            return false;
        }
        if (selectedBranchCurr) {
            const rowCurr = String(row?.[currField] || "").trim().toUpperCase();
            if (rowCurr && rowCurr !== selectedBranchCurr) return false;
        }
        return true;
    };

    const filteredOrders = (orders || []).filter(
        (o) => matchesBranch(o.branchid) && inDateWindow(o.createdAt)
    );
    const filteredReservations = (reservations || []).filter((r) => {
        if (!matchesBranch(r.branchid)) return false;
        const ts = buildReservationTimestampUtc(r, tz);
        return inDateWindow(ts);
    });
    const filteredReviews = (reviews || []).filter(
        (rv) => matchesBranch(rv.branchid) && inDateWindow(rv.createdAt)
    );
    const filteredRewards = (rewardLedger || []).filter((rw) => {
        if (rw.branchid != null && !matchesBranch(rw.branchid)) return false;
        if (hasBranchFilter && selectedBusinessId != null && rw.businessid != null && Number(rw.businessid) !== selectedBusinessId) {
            return false;
        }
        return inDateWindow(rw.createdAt);
    });
    const filteredWalletLedger = (walletLedger || []).filter((wl) => {
        if (wl.branchid != null && !matchesBranch(wl.branchid)) return false;
        if (!matchesBranchOrCurrency(wl)) return false;
        return inDateWindow(wl.createdAt);
    });
    const filteredGiftCards = (giftCards || []).filter((gc) => {
        if (hasBranchFilter && gc.issuedBranchId != null && Number(gc.issuedBranchId) !== parsedBranchId) {
            return false;
        }
        if (!matchesBranchOrCurrency(gc)) return false;
        return inDateWindow(gc.createdAt);
    });
    const filteredMemberships = (memberships || []).filter((m) => {
        if (hasBranchFilter) {
            const matchesDirectBranch = m.branchid && Number(m.branchid) === parsedBranchId;
            const matchesMultiBranch =
                Array.isArray(m.branchids) && m.branchids.map(Number).includes(parsedBranchId);
            if (m.planLevel === "branch" && !matchesDirectBranch && !matchesMultiBranch) {
                return false;
            }
        }
        return inDateWindow(m.createdAt || m.startDate);
    });

    const currencyDetails = formatCurrencyFromBranch(currencyBranch, filteredOrders[0] || orders[0] || null);
    const decimals = currencyDetails.decimal ?? 2;

    const paidOrders = filteredOrders.filter(
        (o) =>
            PAID_ORDER_STATUSES.has(String(o.orderstatus || "").trim().toLowerCase()) &&
            String(o.paymentstatus || "").trim().toLowerCase() === "paid"
    );

    const countedOrderNos = new Set();
    let lifetimeSpend = 0;
    let firstVisitMs = null;
    let lastVisitMs = null;
    const nowMs = now.getTime();
    const ninetyDaysAgoMs = nowMs - 90 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;
    let totalOrdersIn90Days = 0;
    let totalOrdersIn30Days = 0;

    const itemStatsMap = new Map();
    const channelSplit = {};
    const branchVisitCount = new Map();

    const recordVisitTimestamp = (tsIso) => {
        const ms = new Date(tsIso).getTime();
        if (!Number.isFinite(ms)) return;
        if (firstVisitMs === null || ms < firstVisitMs) firstVisitMs = ms;
        if (lastVisitMs === null || ms > lastVisitMs) lastVisitMs = ms;
    };

    for (const ord of paidOrders) {
        if (ord.orderno != null) countedOrderNos.add(Number(ord.orderno));
        const netOrderSpend = Math.max(0, Number(ord.totalprice || 0) - Number(ord.refundAmount || 0));
        lifetimeSpend += netOrderSpend;

        const ordMs = new Date(ord.createdAt).getTime();
        if (Number.isFinite(ordMs)) {
            if (ordMs >= ninetyDaysAgoMs) totalOrdersIn90Days += 1;
            if (ordMs >= thirtyDaysAgoMs) totalOrdersIn30Days += 1;
            recordVisitTimestamp(ord.createdAt);
        }

        const oType = String(ord.ordertype || "Other").trim() || "Other";
        channelSplit[oType] = (channelSplit[oType] || 0) + 1;

        if (ord.branchid != null) {
            const bid = Number(ord.branchid);
            const cur = branchVisitCount.get(bid) || {
                branchid: bid,
                branchname: ord.branchname || branchMap.get(bid)?.branchname || `Branch #${bid}`,
                count: 0,
            };
            cur.count += 1;
            branchVisitCount.set(bid, cur);
        }

        const seenItemKeysInOrder = new Set();
        for (const kot of ord.kotDetails || []) {
            if (String(kot?.kotStatus || "").toLowerCase() === "cancelled") continue;
            for (const item of kot.kotItems || []) {
                if (String(item?.itemStatus || "").toLowerCase() === "cancelled") continue;
                const itemName = String(item?.itemname || "").trim();
                if (!itemName) continue;
                const itemId = item?.itemid != null ? Number(item.itemid) : null;
                const itemKey = itemId ? `id_${itemId}` : `name_${itemName.toLowerCase()}`;
                const qty = Math.max(1, Number(item.qty || 1));
                const amount = Math.max(0, Number(item.amount || (Number(item.price || 0) * qty)));

                const existing = itemStatsMap.get(itemKey) || {
                    itemid: itemId,
                    itemname: itemName,
                    totalQty: 0,
                    orderCount: 0,
                    totalSpent: 0,
                };
                existing.totalQty += qty;
                existing.totalSpent += amount;
                if (!seenItemKeysInOrder.has(itemKey)) {
                    existing.orderCount += 1;
                    seenItemKeysInOrder.add(itemKey);
                }
                itemStatsMap.set(itemKey, existing);
            }
        }
    }

    let unlinkedSeatedReservations = 0;
    let noShowCount = 0;
    for (const resv of filteredReservations) {
        const statusLower = String(resv.status || "").trim().toLowerCase();
        if (/no[\s_-]?show/.test(statusLower)) {
            noShowCount += 1;
        }
        if (SEATED_RESERVATION_STATUSES.has(statusLower)) {
            const linkedOrder = resv.linkedOrderNo != null ? Number(resv.linkedOrderNo) : null;
            if (!linkedOrder || !countedOrderNos.has(linkedOrder)) {
                unlinkedSeatedReservations += 1;
            }
            recordVisitTimestamp(buildReservationTimestampUtc(resv, tz));
            if (resv.branchid != null) {
                const bid = Number(resv.branchid);
                const cur = branchVisitCount.get(bid) || {
                    branchid: bid,
                    branchname: resv.branchname || branchMap.get(bid)?.branchname || `Branch #${bid}`,
                    count: 0,
                };
                cur.count += 1;
                branchVisitCount.set(bid, cur);
            }
        }
    }

    const totalOrders = paidOrders.length;
    const totalVisits = totalOrders + unlinkedSeatedReservations;
    const avgSpend = totalOrders > 0 ? roundMoney(lifetimeSpend / totalOrders, decimals) : 0;
    const daysSinceLastVisit =
        lastVisitMs !== null ? Math.max(0, Math.floor((nowMs - lastVisitMs) / (24 * 60 * 60 * 1000))) : null;

    const ratingValues = filteredReviews
        .map((r) => Number(r.rating))
        .filter((r) => Number.isFinite(r) && r >= 0);
    const avgRating =
        ratingValues.length > 0
            ? Number((ratingValues.reduce((sum, v) => sum + v, 0) / ratingValues.length).toFixed(1))
            : null;

    const favouriteItems = Array.from(itemStatsMap.values())
        .map((it) => ({
            ...it,
            totalSpent: roundMoney(it.totalSpent, decimals),
        }))
        .sort((a, b) => b.totalQty - a.totalQty || b.totalSpent - a.totalSpent)
        .slice(0, 10);

    let preferredOrderType = null;
    let maxChannelCount = 0;
    for (const [ch, cnt] of Object.entries(channelSplit)) {
        if (cnt > maxChannelCount) {
            maxChannelCount = cnt;
            preferredOrderType = ch;
        }
    }

    let preferredBranch = null;
    for (const entry of branchVisitCount.values()) {
        if (!preferredBranch || entry.count > preferredBranch.count) {
            preferredBranch = entry;
        }
    }

    // Active / latest membership scoped to selected branch (or tenant-wide plans)
    const allMemberships = memberships || [];
    const scopedMemberships = hasBranchFilter ? filteredMemberships : allMemberships;
    const activeMembershipDoc =
        scopedMemberships.find((m) => String(m.status).toLowerCase() === "active") ||
        scopedMemberships.find((m) => String(m.status).toLowerCase() === "scheduled") ||
        null;

    const activeMembership = activeMembershipDoc
        ? {
            membershipid: activeMembershipDoc.membershipid,
            memberCode: activeMembershipDoc.memberCode || "",
            planname: activeMembershipDoc.planname || "",
            badgeText: activeMembershipDoc.badgeText || "VIP",
            badgeColor: activeMembershipDoc.badgeColor || "#0d9488",
            status: activeMembershipDoc.status,
            startDate: activeMembershipDoc.startDate || null,
            endDate: activeMembershipDoc.endDate || null,
            totalSaved: roundMoney(activeMembershipDoc.totalSavedAmount || 0, decimals),
            memberOrdersCount: Number(activeMembershipDoc.memberOrdersCount || 0),
        }
        : null;

    const segment = computeCustomerSegment({
        hasActiveMembership: Boolean(activeMembership && activeMembership.status === "active"),
        lifetimeSpend,
        totalOrdersIn90Days,
        totalOrdersIn30Days,
        totalOrders,
        daysSinceLastVisit,
        vipSpendThreshold,
    });

    // Normalized chronological timeline items
    const combinedFormat = `${dateFormat || "DD/MM/YYYY"} ${timeFormat || "HH:mm"}`;
    const fmtTs = (utcStr) => {
        if (!utcStr) return "";
        const m = moment.tz(utcStr, tz);
        return m.isValid() ? m.format(combinedFormat) : String(utcStr);
    };

    const timelineEvents = [];
    const requestedType = VALID_TIMELINE_TYPES.has(String(timelineType || "all").toLowerCase())
        ? String(timelineType || "all").toLowerCase()
        : "all";

    if (requestedType === "all" || requestedType === "orders") {
        for (const ord of filteredOrders) {
            const itemsSummary = [];
            for (const kot of ord.kotDetails || []) {
                for (const it of kot.kotItems || []) {
                    if (it?.itemname) itemsSummary.push(`${it.qty || 1}x ${it.itemname}`);
                }
            }
            const ordStatusLower = String(ord.orderstatus || "").trim().toLowerCase();
            const payStatusLower = String(ord.paymentstatus || "").trim().toLowerCase();
            const refundAmt = roundMoney(ord.refundAmount || 0, decimals);
            const timelineStatus =
                payStatusLower === "refunded" || ordStatusLower === "refunded"
                    ? "Refunded"
                    : ord.orderstatus || "";

            timelineEvents.push({
                id: `ORD-${ord._id || ord.orderno}`,
                type: "ORDER",
                timestampUtc: ord.createdAt || new Date(0).toISOString(),
                localDateTime: fmtTs(ord.createdAt),
                title: `Order #${ord.orderno || ""}`,
                subtitle: `${ord.ordertype || "Order"} · ${itemsSummary.slice(0, 3).join(", ")}${itemsSummary.length > 3 ? ` +${itemsSummary.length - 3} more` : ""}`.trim(),
                branchid: ord.branchid ?? null,
                branchname: ord.branchname || branchMap.get(Number(ord.branchid))?.branchname || "",
                amount: roundMoney(ord.totalprice || 0, decimals),
                status: timelineStatus,
                meta: {
                    mongoId: ord._id ? String(ord._id) : null,
                    orderno: ord.orderno ?? null,
                    ordertype: ord.ordertype || "",
                    paymentstatus: ord.paymentstatus || "",
                    refundAmount: refundAmt,
                    discountAmount: roundMoney(ord.totalDiscountAmount || ord.discountAmount || 0, decimals),
                    itemCount: itemsSummary.length,
                },
            });
        }
    }

    if (requestedType === "all" || requestedType === "reservations") {
        for (const r of filteredReservations) {
            const ts = buildReservationTimestampUtc(r, tz);
            const tablesText =
                Array.isArray(r.assignedTables) && r.assignedTables.length > 0
                    ? r.assignedTables.map((t) => t.tableno).filter(Boolean).join(", ")
                    : r.tableno || "";
            timelineEvents.push({
                id: `RES-${r._id || r.reservationid}`,
                type: "RESERVATION",
                timestampUtc: ts,
                localDateTime: fmtTs(ts),
                title: `Table Reservation #${r.reservationid || ""}`,
                subtitle: `${r.guest || 0} Guests${tablesText ? ` · Table ${tablesText}` : ""}${r.specialnotes ? ` · ${r.specialnotes}` : ""}`,
                branchid: r.branchid ?? null,
                branchname: r.branchname || branchMap.get(Number(r.branchid))?.branchname || "",
                amount: null,
                status: r.status || "",
                meta: {
                    mongoId: r._id ? String(r._id) : null,
                    reservationid: r.reservationid ?? null,
                    reservationdate: r.reservationdate || "",
                    reservationtime: r.reservationtime || "",
                    partysize: Number(r.guest || 0),
                    assignedTables: r.assignedTables || [],
                    specialnotes: r.specialnotes || "",
                    linkedOrderNo: r.linkedOrderNo ?? null,
                },
            });
        }
    }

    if (requestedType === "all" || requestedType === "membership") {
        for (const m of filteredMemberships) {
            const enrollTs = m.createdAt || m.startDate || new Date().toISOString();
            timelineEvents.push({
                id: `MEM-${m._id || m.membershipid}`,
                type: "MEMBERSHIP",
                timestampUtc: enrollTs,
                localDateTime: fmtTs(enrollTs),
                title: `${m.planname || "Membership"} (${m.memberCode || ""})`,
                subtitle: `Membership ${m.status || "active"} · Channel: ${m.enrollmentChannel || "owner_panel"}`,
                branchid: m.branchid ?? null,
                branchname: m.branchname || branchMap.get(Number(m.branchid))?.branchname || "All Eligible Branches",
                amount: roundMoney(m.price || 0, decimals),
                status: m.status || "active",
                meta: {
                    memberCode: m.memberCode || "",
                    planname: m.planname || "",
                    endDate: m.endDate || null,
                    totalSaved: roundMoney(m.totalSavedAmount || 0, decimals),
                },
            });

            for (let idx = 0; idx < (m.redemptionLogs || []).length; idx++) {
                const log = m.redemptionLogs[idx];
                const logTs = log.redeemedAt || enrollTs;
                if (!inDateWindow(logTs)) continue;
                if (hasBranchFilter && log.branchid && Number(log.branchid) !== parsedBranchId) continue;
                const saved =
                    Number(log.discountamount || 0) +
                    Number(log.allowanceSavings || 0);
                timelineEvents.push({
                    id: `MEMLOG-${m.membershipid}-${log.orderId || idx}`,
                    type: "MEMBERSHIP",
                    timestampUtc: logTs,
                    localDateTime: fmtTs(logTs),
                    title: `Membership Benefit (${m.memberCode || ""})`,
                    subtitle: `Order #${log.orderno || ""} · ${log.channel || ""} · Saved ${roundMoney(saved, decimals)}`,
                    branchid: log.branchid ?? null,
                    branchname: branchMap.get(Number(log.branchid))?.branchname || m.branchname || "",
                    amount: roundMoney(saved, decimals),
                    status: log.status || "redeemed",
                    meta: {
                        orderno: log.orderno ?? null,
                        memberCode: m.memberCode || "",
                        saved: roundMoney(saved, decimals),
                    },
                });
            }
        }
    }

    if (requestedType === "all" || requestedType === "reviews") {
        for (const rv of filteredReviews) {
            timelineEvents.push({
                id: `REV-${rv._id || rv.orderno}`,
                type: "REVIEW",
                timestampUtc: rv.createdAt || new Date(0).toISOString(),
                localDateTime: fmtTs(rv.createdAt),
                title: `Guest Review · ${rv.rating || 0}/5`,
                subtitle: rv.review ? String(rv.review) : `Order #${rv.orderno || ""}`,
                branchid: rv.branchid ?? null,
                branchname: rv.branchname || branchMap.get(Number(rv.branchid))?.branchname || "",
                amount: null,
                status: `${rv.rating || 0}★`,
                meta: {
                    rating: Number(rv.rating || 0),
                    comment: rv.review || "",
                    orderno: rv.orderno ?? null,
                },
            });
        }
    }

    if (requestedType === "all" || requestedType === "rewards" || requestedType === "loyalty") {
        const REWARD_EVENT_LABELS = {
            earn: "Points Earned",
            redeem: "Points Redeemed",
            expire: "Points Expired",
            release: "Points Refunded",
            signup_bonus: "Signup Bonus",
            first_order_bonus: "First Order Bonus",
            birthday_bonus: "Birthday Bonus",
            visit_bonus: "Visit Milestone Bonus",
        };
        for (const rw of filteredRewards) {
            const delta = Math.round(Number(rw.pointsDelta || 0));
            const signedPts = `${delta >= 0 ? "+" : ""}${delta} pts`;
            const label = REWARD_EVENT_LABELS[rw.type] || rw.type || "Loyalty";
            const parts = [];
            if (rw.rewardTitle) parts.push(rw.rewardTitle);
            if (rw.orderno != null) parts.push(`Order #${rw.orderno}`);
            if (rw.reason) parts.push(rw.reason);
            timelineEvents.push({
                id: `REW-${rw.ledgerId || rw._id}`,
                type: "REWARD",
                timestampUtc: rw.createdAt || new Date(0).toISOString(),
                localDateTime: fmtTs(rw.createdAt),
                title: `${label} (${signedPts})`,
                subtitle: parts.join(" · ") || `Balance: ${rw.balanceAfter ?? 0} pts`,
                branchid: rw.branchid ?? null,
                branchname: rw.branchid != null ? (branchMap.get(Number(rw.branchid))?.branchname || "") : "",
                amount: delta,
                status: rw.type || "",
                meta: {
                    ledgerId: rw.ledgerId ?? null,
                    eventType: rw.type || "",
                    pointsDelta: delta,
                    balanceAfter: rw.balanceAfter ?? 0,
                    orderno: rw.orderno ?? null,
                    rewardId: rw.rewardId || "",
                    rewardTitle: rw.rewardTitle || "",
                    reason: rw.reason || "",
                },
            });
        }
    }

    if (requestedType === "all" || requestedType === "wallet" || requestedType === "cashback") {
        const WALLET_EVENT_LABELS = {
            cashback_earn: "Cashback Earned",
            redeem: "Wallet Spent",
            refund_credit: "Wallet Refunded",
            order_refund: "Order Refund Credited",
            deposit_refund: "Deposit Refund Credited",
            clawback: "Cashback Clawed Back",
            release: "Wallet Released",
            expire: "Cashback Expired",
        };
        for (const wl of filteredWalletLedger) {
            const delta = roundMoney(Number(wl.amountDelta || 0), decimals);
            const signedAmt = `${delta >= 0 ? "+" : ""}${delta.toFixed(decimals)}`;
            const label = WALLET_EVENT_LABELS[wl.type] || wl.type || "Wallet";
            const parts = [];
            if (wl.ruleTitle) parts.push(wl.ruleTitle);
            if (wl.orderno != null) parts.push(`Order #${wl.orderno}`);
            if (wl.reservationno != null) parts.push(`Reservation #${wl.reservationno}`);
            if (wl.reason) parts.push(wl.reason);
            timelineEvents.push({
                id: `WAL-${wl.ledgerId || wl._id}`,
                type: "WALLET",
                timestampUtc: wl.createdAt || new Date(0).toISOString(),
                localDateTime: fmtTs(wl.createdAt),
                title: `${label} (${signedAmt})`,
                subtitle: parts.join(" · ") || `Balance: ${roundMoney(wl.balanceAfter ?? 0, decimals)}`,
                branchid: wl.branchid ?? null,
                branchname: wl.branchid != null ? (branchMap.get(Number(wl.branchid))?.branchname || "") : "",
                amount: delta,
                status: wl.type || "",
                meta: {
                    ledgerId: wl.ledgerId ?? null,
                    eventType: wl.type || "",
                    amountDelta: delta,
                    balanceAfter: roundMoney(wl.balanceAfter ?? 0, decimals),
                    orderno: wl.orderno ?? null,
                    reservationno: wl.reservationno ?? null,
                    ruleId: wl.ruleId ?? null,
                    ruleTitle: wl.ruleTitle || "",
                    reason: wl.reason || "",
                },
            });
        }
    }

    if (requestedType === "all" || requestedType === "giftcard" || requestedType === "giftcards" || requestedType === "gift_cards") {
        for (const gc of filteredGiftCards) {
            const roleLabel =
                customerRecord?.customerid != null && Number(gc.claimedByCustomerId) === Number(customerRecord.customerid)
                    ? "Claimed Card"
                    : "Purchased Card";
            timelineEvents.push({
                id: `GC-${gc.giftCardId || gc._id}`,
                type: "GIFTCARD",
                timestampUtc: gc.createdAt || new Date(0).toISOString(),
                localDateTime: fmtTs(gc.createdAt),
                title: `Gift Card ${gc.maskedCode || ""} (${roleLabel})`.trim(),
                subtitle: `Initial ${roundMoney(gc.initialAmount || 0, decimals)} · Balance ${roundMoney(gc.currentBalance || 0, decimals)} · Status: ${gc.status || "active"}`,
                branchid: gc.issuedBranchId ?? null,
                branchname: gc.issuedBranchId != null ? (branchMap.get(Number(gc.issuedBranchId))?.branchname || "") : "",
                amount: roundMoney(gc.currentBalance ?? 0, decimals),
                status: gc.status || "active",
                meta: {
                    giftCardId: gc.giftCardId ?? null,
                    maskedCode: gc.maskedCode || "",
                    initialAmount: roundMoney(gc.initialAmount || 0, decimals),
                    currentBalance: roundMoney(gc.currentBalance || 0, decimals),
                    currency: gc.currency || "",
                    status: gc.status || "active",
                },
            });
        }
    }

    timelineEvents.sort((a, b) => new Date(b.timestampUtc).getTime() - new Date(a.timestampUtc).getTime());

    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const totalRecords = timelineEvents.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / safeLimit));
    const currentPage = Math.max(1, Math.min(totalPages, Number(page) || 1));
    const slicedItems = timelineEvents.slice((currentPage - 1) * safeLimit, currentPage * safeLimit);

    const cust = customerRecord || {};
    const firstOrderMeta = filteredOrders[0] || orders[0] || {};
    const firstResMeta = filteredReservations[0] || reservations[0] || {};
    const fullName =
        `${cust.customerfirstname || ""} ${cust.customerlastname || ""}`.trim() ||
        firstOrderMeta.customername ||
        firstResMeta.customername ||
        `Guest #${cust.customerid || ""}`;

    const matchingRewardAccounts = (Array.isArray(rewardAccounts) ? rewardAccounts : []).filter((acc) => {
        if (hasBranchFilter && selectedBusinessId != null && acc?.businessid != null && Number(acc.businessid) !== selectedBusinessId) {
            return false;
        }
        return true;
    });
    const matchingWalletAccounts = (Array.isArray(walletAccounts) ? walletAccounts : []).filter((acc) =>
        matchesBranchOrCurrency(acc)
    );
    const matchingGiftCards = (Array.isArray(giftCards) ? giftCards : []).filter((gc) =>
        matchesBranchOrCurrency(gc)
    );

    return {
        profile: {
            customerid: cust.customerid != null ? Number(cust.customerid) : null,
            _id: cust._id || null,
            fullname: fullName,
            customerfirstname: cust.customerfirstname || "",
            customerlastname: cust.customerlastname || "",
            profileurl: cust.profileurl || "",
            phone: cust.phone || firstResMeta.phone || "",
            email: cust.email || "",
            gender: cust.gender || "",
            address: cust.address || "",
            cityname: cust.cityname || "",
            statename: cust.statename || "",
            countryname: cust.countryname || "",
            internalNotes: cust.internalNotes || "",
            tags: Array.isArray(cust.tags) ? cust.tags : [],
            dietaryPreferences: Array.isArray(cust.dietaryPreferences) ? cust.dietaryPreferences : [],
            birthday: cust.birthday || "",
            anniversary: cust.anniversary || "",
            lastUpdatedByName: cust.lastUpdatedByName || "",
            updatedAt: cust.updatedAt || null,
            segment,
        },
        kpis: {
            totalVisits,
            totalOrders,
            lifetimeSpend: roundMoney(lifetimeSpend, decimals),
            avgSpend,
            firstVisitAt: firstVisitMs !== null ? new Date(firstVisitMs).toISOString() : null,
            lastVisitAt: lastVisitMs !== null ? new Date(lastVisitMs).toISOString() : null,
            daysSinceLastVisit,
            totalReservations: filteredReservations.length,
            noShowCount,
            avgRating,
        },
        loyaltyAndMembership: {
            activeMembership,
            totalMemberships: scopedMemberships.length,
            loyaltyPointsBalance:
                matchingRewardAccounts.length > 0
                    ? matchingRewardAccounts.reduce((sum, acc) => sum + Math.max(0, Math.round(Number(acc?.availablePoints || 0))), 0)
                    : (Array.isArray(rewardAccounts) && rewardAccounts.length > 0 ? 0 : Number(cust.loyaltyPointsBalance || 0)),
            rewardAccountsCount: matchingRewardAccounts.length,
            walletBalance:
                matchingWalletAccounts.length > 0
                    ? roundMoney(
                        matchingWalletAccounts.reduce((sum, acc) => sum + Math.max(0, Number(acc?.availableBalance || 0)), 0),
                        decimals
                    )
                    : (Array.isArray(walletAccounts) && walletAccounts.length > 0
                        ? 0
                        : roundMoney(cust.walletBalance || 0, decimals)),
            lifetimeCashbackEarned: matchingWalletAccounts.length > 0
                ? roundMoney(matchingWalletAccounts.reduce((sum, acc) => sum + Math.max(0, Number(acc?.lifetimeCashbackEarned || 0)), 0), decimals)
                : 0,
            lifetimeWalletRedeemed: matchingWalletAccounts.length > 0
                ? roundMoney(matchingWalletAccounts.reduce((sum, acc) => sum + Math.max(0, Number(acc?.lifetimeRedeemed || 0)), 0), decimals)
                : 0,
            giftCardsCount: matchingGiftCards.length,
            claimedGiftCardsBalance: matchingGiftCards.length > 0
                ? roundMoney(
                    matchingGiftCards
                        .filter((c) => ["active", "frozen"].includes(c.status))
                        .reduce((sum, c) => sum + Math.max(0, Number(c?.currentBalance || 0)), 0),
                    decimals
                )
                : 0,
            claimedGiftCards: matchingGiftCards.slice(0, 10).map((c) => ({
                giftCardId: c.giftCardId,
                maskedCode: c.maskedCode,
                currentBalance: roundMoney(c.currentBalance || 0, decimals),
                status: c.status,
            })),
        },
        preferences: {
            favouriteItems,
            preferredOrderType,
            channelSplit,
            preferredBranch: preferredBranch
                ? { branchid: preferredBranch.branchid, branchname: preferredBranch.branchname }
                : null,
        },
        timeline: {
            items: slicedItems,
            totalRecords,
            currentPage,
            totalPages,
            pageSize: safeLimit,
        },
        selectedBranchId: hasBranchFilter ? parsedBranchId : null,
        currencyDetails,
        timeZone: tz,
        dateFormat,
        timeFormat,
        branches: (branches || []).map((b) => ({
            branchid: b.branchid,
            branchname: b.branchname,
        })),
    };
};

const escapeRegex = (str) => String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Compute lightweight guest insight payload for POS checkout and Hostess reservation details.
 */
const computeLightweightGuestInsight = async ({
    ownerDbConnection,
    ownerId,
    branchId = null,
    customerId = null,
    phone = "",
} = {}) => {
    if (!ownerDbConnection) return null;

    const cleanPhone = String(phone || "").trim();
    const digits = normalizePhoneDigits(cleanPhone);
    const parsedCid = customerId != null && customerId !== "" ? Number(customerId) : null;
    const hasCid = Number.isFinite(parsedCid) && parsedCid > 0;
    if (!hasCid && digits.length < 6 && !cleanPhone) return null;

    const OwnerCustomerModel =
        ownerDbConnection.models.OwnerCustomer ||
        ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
    const OrderModel =
        ownerDbConnection.models.Order ||
        ownerDbConnection.model("Order", OrderSchema);
    const ReservationModel =
        ownerDbConnection.models.TableReservation ||
        ownerDbConnection.model("TableReservation", TableReservationSchema);
    const MembershipModel =
        ownerDbConnection.models.CustomerMembership ||
        ownerDbConnection.model("CustomerMembership", CustomerMembershipSchema);
    const CustomerRewardAccountModel =
        ownerDbConnection.models.CustomerRewardAccount ||
        ownerDbConnection.model("CustomerRewardAccount", CustomerRewardAccountSchema);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);
    const MiscSettingModel =
        ownerDbConnection.models.MiscSetting ||
        ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    const tailDigits = digits.length >= 6 ? digits.slice(-8) : "";
    const phoneRegex = tailDigits ? new RegExp(`${escapeRegex(tailDigits)}$`) : null;

    const custClauses = [];
    if (hasCid) custClauses.push({ customerid: parsedCid });
    if (cleanPhone) custClauses.push({ phone: cleanPhone });
    if (phoneRegex) custClauses.push({ phone: { $regex: phoneRegex } });

    const customerDoc =
        custClauses.length > 0
            ? await OwnerCustomerModel.findOne(
                custClauses.length > 1 ? { $or: custClauses } : custClauses[0],
                {
                    _id: 1,
                    customerid: 1,
                    customerfirstname: 1,
                    customerlastname: 1,
                    phone: 1,
                    email: 1,
                    internalNotes: 1,
                    tags: 1,
                    dietaryPreferences: 1,
                    loyaltyPointsBalance: 1,
                    walletBalance: 1,
                }
            ).lean()
            : null;

    const effectiveCid =
        customerDoc?.customerid != null && Number(customerDoc.customerid) > 0
            ? Number(customerDoc.customerid)
            : hasCid
                ? parsedCid
                : null;
    const effectivePhone = customerDoc?.phone || cleanPhone;
    const effDigits = normalizePhoneDigits(effectivePhone);
    const effTail = effDigits.length >= 6 ? effDigits.slice(-8) : "";
    const effPhoneRegex = effTail ? new RegExp(`${escapeRegex(effTail)}$`) : phoneRegex;

    const orderClauses = [];
    if (effectiveCid) orderClauses.push({ customerid: effectiveCid });
    if (effectivePhone) {
        orderClauses.push({ customerphone: effectivePhone }, { phone: effectivePhone });
    }
    if (effPhoneRegex) {
        orderClauses.push({ customerphone: { $regex: effPhoneRegex } }, { phone: { $regex: effPhoneRegex } });
    }

    const resClauses = [];
    if (effectiveCid) resClauses.push({ customerid: effectiveCid });
    if (effectivePhone) resClauses.push({ phone: effectivePhone });
    if (effPhoneRegex) resClauses.push({ phone: { $regex: effPhoneRegex } });

    const memClauses = [];
    if (effectiveCid) memClauses.push({ customerid: effectiveCid });
    if (effectivePhone) memClauses.push({ customerphone: effectivePhone });
    if (effPhoneRegex) memClauses.push({ customerphone: { $regex: effPhoneRegex } });

    const ownerNum = Number(ownerId);
    const branchNum = branchId != null && branchId !== "" ? Number(branchId) : null;
    const { CustomerWalletAccountModel } = getCashbackModels(ownerDbConnection);
    const { GiftCardModel } = getGiftCardModels(ownerDbConnection);

    const [branches, miscSetting, paidOrders, reservations, memberships, rewardAccounts, walletAccounts, customerGiftCards] = await Promise.all([
        BranchModel.find(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}).lean(),
        MiscSettingModel.findOne(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}).lean(),
        orderClauses.length > 0
            ? OrderModel.find(
                {
                    ...(orderClauses.length > 1 ? { $or: orderClauses } : orderClauses[0]),
                    orderstatus: { $in: ["Completed", "Complete", "Delivered"] },
                    paymentstatus: "Paid",
                },
                {
                    orderno: 1,
                    customername: 1,
                    totalprice: 1,
                    refundAmount: 1,
                    kotDetails: 1,
                    branchid: 1,
                    currency: 1,
                    currencysymbol: 1,
                    currencyposition: 1,
                    decimal: 1,
                    thousandseparator: 1,
                    decimalseparator: 1,
                    createdAt: 1,
                }
            )
                .sort({ createdAt: -1 })
                .lean()
            : Promise.resolve([]),
        resClauses.length > 0
            ? ReservationModel.find(
                resClauses.length > 1 ? { $or: resClauses } : resClauses[0],
                {
                    reservationdate: 1,
                    reservationtime: 1,
                    timezone: 1,
                    slotStartUtc: 1,
                    status: 1,
                    linkedOrderNo: 1,
                    customername: 1,
                    createdAt: 1,
                }
            )
                .sort({ reservationdate: -1, createdAt: -1 })
                .lean()
            : Promise.resolve([]),
        memClauses.length > 0
            ? MembershipModel.find(
                {
                    ...(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}),
                    ...(memClauses.length > 1 ? { $or: memClauses } : memClauses[0]),
                },
                {
                    membershipid: 1,
                    memberCode: 1,
                    planname: 1,
                    badgeText: 1,
                    badgeColor: 1,
                    status: 1,
                }
            )
                .sort({ createdAt: -1 })
                .lean()
            : Promise.resolve([]),
        memClauses.length > 0
            ? CustomerRewardAccountModel.find({
                ...(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}),
                ...(memClauses.length > 1 ? { $or: memClauses } : memClauses[0]),
            })
                .select("accountId businessid availablePoints")
                .lean()
            : Promise.resolve([]),
        memClauses.length > 0
            ? CustomerWalletAccountModel.find({
                ...(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}),
                ...(memClauses.length > 1 ? { $or: memClauses } : memClauses[0]),
            })
                .select("accountId businessid availableBalance currency")
                .lean()
            : Promise.resolve([]),
        effectiveCid != null || effPhoneRegex
            ? GiftCardModel.find({
                ...(Number.isFinite(ownerNum) ? { ownerid: ownerNum } : {}),
                status: { $in: ["active", "frozen"] },
                $or: [
                    ...(effectiveCid != null ? [{ claimedByCustomerId: effectiveCid }, { purchaserCustomerId: effectiveCid }] : []),
                    ...(effPhoneRegex ? [{ purchaserPhone: { $regex: effPhoneRegex } }] : []),
                ],
            })
                .select("giftCardId maskedCode currentBalance status currency")
                .lean()
            : Promise.resolve([]),
    ]);

    if (
        !customerDoc &&
        paidOrders.length === 0 &&
        reservations.length === 0 &&
        memberships.length === 0
    ) {
        return null;
    }

    const tz = miscSetting?.timeZone || "UTC";
    const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
    const targetBranch =
        (Number.isFinite(branchNum)
            ? (branches || []).find((b) => Number(b.branchid) === branchNum)
            : null) || (branches || [])[0] || null;
    const currencyDetails = formatCurrencyFromBranch(targetBranch, paidOrders[0] || null);
    const decimals = currencyDetails.decimal ?? 2;

    const nowMs = Date.now();
    const ninetyDaysAgoMs = nowMs - 90 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;

    let lifetimeSpend = 0;
    let lastVisitMs = null;
    let totalOrdersIn90Days = 0;
    let totalOrdersIn30Days = 0;
    const countedOrderNos = new Set();
    const itemQtyMap = new Map();

    for (const ord of paidOrders) {
        if (ord.orderno != null) countedOrderNos.add(Number(ord.orderno));
        lifetimeSpend += Math.max(0, Number(ord.totalprice || 0) - Number(ord.refundAmount || 0));
        const ms = new Date(ord.createdAt).getTime();
        if (Number.isFinite(ms)) {
            if (ms >= ninetyDaysAgoMs) totalOrdersIn90Days += 1;
            if (ms >= thirtyDaysAgoMs) totalOrdersIn30Days += 1;
            if (lastVisitMs === null || ms > lastVisitMs) lastVisitMs = ms;
        }
        for (const kot of ord.kotDetails || []) {
            if (String(kot?.kotStatus || "").toLowerCase() === "cancelled") continue;
            for (const it of kot.kotItems || []) {
                if (String(it?.itemStatus || "").toLowerCase() === "cancelled") continue;
                const name = String(it?.itemname || "").trim();
                if (!name) continue;
                const qty = Math.max(1, Number(it.qty || 1));
                const key = name.toLowerCase();
                const existing = itemQtyMap.get(key) || { itemname: name, qty: 0 };
                existing.qty += qty;
                itemQtyMap.set(key, existing);
            }
        }
    }

    let unlinkedSeated = 0;
    let noShowCount = 0;
    for (const r of reservations) {
        const sLower = String(r.status || "").trim().toLowerCase();
        if (/no[\s_-]?show/.test(sLower)) noShowCount += 1;
        if (SEATED_RESERVATION_STATUSES.has(sLower)) {
            const linked = r.linkedOrderNo != null ? Number(r.linkedOrderNo) : null;
            if (!linked || !countedOrderNos.has(linked)) {
                unlinkedSeated += 1;
            }
            const ts = buildReservationTimestampUtc(r, tz);
            const ms = new Date(ts).getTime();
            if (Number.isFinite(ms) && (lastVisitMs === null || ms > lastVisitMs)) {
                lastVisitMs = ms;
            }
        }
    }

    let topItemName = "";
    let maxQty = 0;
    for (const entry of itemQtyMap.values()) {
        if (entry.qty > maxQty) {
            maxQty = entry.qty;
            topItemName = entry.itemname;
        }
    }

    const totalOrders = paidOrders.length;
    const totalVisits = totalOrders + unlinkedSeated;
    const avgSpend = totalOrders > 0 ? roundMoney(lifetimeSpend / totalOrders, decimals) : 0;
    const daysSinceLastVisit =
        lastVisitMs !== null ? Math.max(0, Math.floor((nowMs - lastVisitMs) / (24 * 60 * 60 * 1000))) : null;

    const activeMembershipDoc =
        memberships.find((m) => String(m.status).toLowerCase() === "active") || null;

    const segment = computeCustomerSegment({
        hasActiveMembership: Boolean(activeMembershipDoc),
        lifetimeSpend,
        totalOrdersIn90Days,
        totalOrdersIn30Days,
        totalOrders,
        daysSinceLastVisit,
    });

    const fullname =
        `${customerDoc?.customerfirstname || ""} ${customerDoc?.customerlastname || ""}`.trim() ||
        paidOrders[0]?.customername ||
        reservations[0]?.customername ||
        "";

    return {
        customerMongoId: customerDoc?._id ? String(customerDoc._id) : null,
        customerid: effectiveCid,
        fullname,
        phone: effectivePhone,
        segment,
        totalVisits,
        totalOrders,
        avgSpend,
        currencyDetails,
        lastVisitAt: lastVisitMs !== null ? new Date(lastVisitMs).toISOString() : null,
        lastVisitDate: lastVisitMs !== null ? moment.tz(lastVisitMs, tz).format(dateFormat) : null,
        daysSinceLastVisit,
        topItemName,
        activeMembershipBadge: activeMembershipDoc
            ? {
                planname: activeMembershipDoc.planname || "",
                badgeText: activeMembershipDoc.badgeText || "VIP",
                badgeColor: activeMembershipDoc.badgeColor || "#0d9488",
                memberCode: activeMembershipDoc.memberCode || "",
            }
            : null,
        loyaltyPointsBalance:
            Array.isArray(rewardAccounts) && rewardAccounts.length > 0
                ? Math.max(
                    Number(customerDoc?.loyaltyPointsBalance || 0),
                    rewardAccounts.reduce((s, a) => s + Math.max(0, Math.round(Number(a?.availablePoints || 0))), 0)
                )
                : Number(customerDoc?.loyaltyPointsBalance || 0),
        walletBalance: (() => {
            const branchCurr = String(targetBranch?.currency || "").trim().toUpperCase();
            const matchingWallets = (Array.isArray(walletAccounts) ? walletAccounts : []).filter((a) => {
                if (!branchCurr) return true;
                const wCurr = String(a?.currency || "").trim().toUpperCase();
                return !wCurr || wCurr === branchCurr;
            });
            if (matchingWallets.length > 0) {
                return roundMoney(
                    matchingWallets.reduce((s, a) => s + Math.max(0, Number(a?.availableBalance || 0)), 0),
                    decimals
                );
            }
            return Array.isArray(walletAccounts) && walletAccounts.length > 0
                ? 0
                : roundMoney(customerDoc?.walletBalance || 0, decimals);
        })(),
        claimedGiftCards: Array.isArray(customerGiftCards) ? customerGiftCards : [],
        internalNotes: customerDoc?.internalNotes || "",
        dietaryTags: Array.isArray(customerDoc?.dietaryPreferences) ? customerDoc.dietaryPreferences : [],
        tags: Array.isArray(customerDoc?.tags) ? customerDoc.tags : [],
        noShowCount,
    };
};

module.exports = {
    normalizePhoneDigits,
    sanitizeStringArray,
    validateOptionalDateStr,
    buildCustomer360Analytics,
    computeLightweightGuestInsight,
};
