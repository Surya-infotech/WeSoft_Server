"use strict";

const {
    Admin,
    Customer,
    CustomerTableReservation,
    BranchHoursSchema,
    BusinessSchema,
    Notification,
    moment,
    getDatabaseConnection,
    connectCustomerDB,
    getCustomerDBConnection,
    sendWebPushNotification,
    buildAdminPanelUrl,
    buildOwnerWorkspaceUrl,
    buildCustomerWebsiteUrl,
    DEFAULT_NOTIFICATION_ICON,
    pruneFcmTokens,
    resolveActiveFcmTokens,
    dispatchOwnerNotification,
    dispatchEmployeeNotifications,
    dispatchCustomerNotification,
} = require("./pushTransport");

const RESERVATION_STATUS_CONFIG = {
    confirmed: {
        eventKey: "reservation_confirmed",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} Confirmed`,
        buildBody: ({ tableInfo, scheduleInfo, branchSuffix }) =>
            `Your table reservation${tableInfo ? ` (${tableInfo})` : ""}${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} has been confirmed.`,
    },
    rejected: {
        eventKey: "reservation_rejected",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} Rejected`,
        buildBody: ({ scheduleInfo, branchSuffix, reason, depositSuffix }) =>
            `Your table reservation${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} was rejected${reason ? `: ${reason}` : "."}${depositSuffix || ""}`,
    },
    cancelled: {
        eventKey: "reservation_cancelled",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} Cancelled`,
        buildBody: ({ scheduleInfo, branchSuffix, reason, depositSuffix }) =>
            `Your table reservation${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} was cancelled${reason ? ` (${reason})` : ""}.${depositSuffix || ""}`,
    },
    "no show": {
        eventKey: "reservation_no_show",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} - No Show`,
        buildBody: ({ scheduleInfo, branchSuffix, depositSuffix }) =>
            `Your table reservation${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} has been marked as No Show.${depositSuffix || ""}`,
    },
    seated: {
        eventKey: "reservation_seated",
        buildTitle: (resNo) => `Table Ready - Reservation${resNo ? ` #${resNo}` : ""} Seated`,
        buildBody: ({ tableInfo, branchSuffix }) =>
            `Your table${tableInfo ? ` (${tableInfo})` : ""} is now seated${branchSuffix}. Enjoy your dining experience!`,
    },
};

const MEMBERSHIP_EVENT_COPY = {
    activated: {
        type: "MEMBERSHIP_ACTIVATED",
        title: (planName) => `${planName} Activated!`,
        body: ({ planName, businessName, memberCode }) =>
            `Your ${planName} pass (${memberCode}) at ${businessName} is now active.`,
    },
    scheduled: {
        type: "MEMBERSHIP_SCHEDULED",
        title: (planName) => `${planName} Scheduled`,
        body: ({ planName, businessName, memberCode }) =>
            `Your upcoming ${planName} pass (${memberCode}) at ${businessName} is scheduled.`,
    },
    renewed: {
        type: "MEMBERSHIP_RENEWED",
        title: (planName) => `${planName} Renewed`,
        body: ({ planName, businessName, expiryLabel }) =>
            `Your ${planName} at ${businessName} has been extended${expiryLabel ? ` until ${expiryLabel}` : ""}.`,
    },
    tier_upgraded: {
        type: "MEMBERSHIP_TIER_UPGRADED",
        title: (planName) => `Loyalty Tier Unlocked: ${planName}`,
        body: ({ planName, businessName, memberCode }) =>
            `Congrats! You unlocked ${planName} (${memberCode}) at ${businessName}.`,
    },
    renewal_reminder_7d: {
        type: "MEMBERSHIP_RENEWAL_REMINDER",
        title: (planName) => `${planName} Expires in 7 Days`,
        body: ({ planName, businessName, expiryLabel }) =>
            `Renew ${planName} at ${businessName} before ${expiryLabel || "expiry"} to keep your benefits.`,
    },
    renewal_reminder_1d: {
        type: "MEMBERSHIP_RENEWAL_REMINDER",
        title: (planName) => `${planName} Expires Tomorrow`,
        body: ({ planName, businessName }) =>
            `Final reminder: your ${planName} pass at ${businessName} expires within 24 hours.`,
    },
    refunded: {
        type: "MEMBERSHIP_REFUNDED",
        title: (planName) => `${planName} Payment Refunded`,
        body: ({ planName, businessName, amountLabel }) =>
            `Refund${amountLabel ? ` of ${amountLabel}` : ""} processed for ${planName} at ${businessName}.`,
    },
};

async function notifyOwnerOnSubscription(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const title = "Subscription Activated! 🎉";
    const body = `Congratulations! You have successfully subscribed to the "${details.planName || "Plan"}". Your workspace is active and ready.`;

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "SUBSCRIPTION",
        inAppUrl: "/System/Subscription",
        pushUrl: `${ownerWorkspaceUrl}/System/Subscription`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_SUBSCRIPTION_SUCCESS",
            planName: details.planName || "",
            duration: details.duration || "",
            expiryDate: details.expiryDate || "",
            amount: details.amount,
            currencySymbol: details.currencySymbol || "$",
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: true,
    });
}

/**
 * Notify the Owner that their subscription has been cancelled.
 *
 * @param {Object} owner - Owner mongoose document or object
 * @param {Object} details
 * @param {string} details.planName
 * @param {string} [details.cancellationDate]
 * @param {string} [details.invoiceNumber]
 * @param {Object} [adminDb] - Optional Admin DB connection
 */
async function notifyOwnerOnSubscriptionCancellation(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const planLabel = details.planName ? `"${details.planName}"` : "your plan";
    const title = "Subscription Cancelled ⚠️";
    const body = `Your subscription for ${planLabel} has been cancelled. You can renew or choose a new plan anytime from your workspace.`;

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "SUBSCRIPTION",
        inAppUrl: "/System/Subscription",
        pushUrl: `${ownerWorkspaceUrl}/System/Subscription`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_SUBSCRIPTION_CANCELLED",
            planName: details.planName || "",
            invoiceNumber: details.invoiceNumber || "",
            cancellationDate: details.cancellationDate || "",
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: true,
    });
}

/**
 * Notify the Owner when a customer creates a new order.
 * Saves an in-app notification and dispatches a non-blocking FCM web push.
 *
 * @param {Object} owner - Owner mongoose document or object
 * @param {Object} details
 * @param {string|Object} [details.orderId]
 * @param {number|string} [details.orderNo]
 * @param {number|string} [details.kotNo]
 * @param {string} [details.orderType]
 * @param {string} [details.tableNo]
 * @param {number|string} [details.branchId]
 * @param {string} [details.branchName]
 * @param {string} [details.customerName]
 * @param {string} [details.customerPhone]
 * @param {number|string} [details.totalPrice]
 * @param {string} [details.currencySymbol]
 * @param {string} [details.currencyPosition]
 * @param {number} [details.decimal]
 * @param {string} [details.thousandSeparator]
 * @param {string} [details.decimalSeparator]
 * @param {string} [details.paymentMethod]
 * @param {string} [details.paymentStatus]
 * @param {number} [details.itemCount]
 * @param {Object|null} [adminDb=null]
 */
/**
 * Format shared new-order notification title, body, and base metadata payload.
 *
 * @param {Object} [details={}]
 * @returns {{ orderId: string, orderNo: string, title: string, body: string, baseData: Object }}
 */

const normalizeReservationStatusKey = (status = "") => {
    const normalized = String(status || "").trim().toLowerCase().replace(/-/g, " ");
    return normalized === "noshow" ? "no show" : normalized;
};

const buildReservationSummary = (reservation = {}, ownerReservationId = null) => {
    const resolvedReservationId = String(ownerReservationId || reservation._id || "");
    const resNo = reservation.reservationid != null && reservation.reservationid !== ""
        ? String(reservation.reservationid)
        : "";
    const customerName = reservation.customername || "Guest";
    const guestCount = reservation.guest != null
        ? `${reservation.guest} guest${Number(reservation.guest) === 1 ? "" : "s"}`
        : "";
    const tableInfo = reservation.tableno ? `Table ${reservation.tableno}` : (reservation.areaname || "");
    const scheduleInfo = [reservation.reservationdate, reservation.reservationtime].filter(Boolean).join(" at ");
    const branchName = reservation.branchname ? String(reservation.branchname).trim() : "";
    const branchSuffix = branchName ? ` at ${branchName}` : "";

    return {
        resolvedReservationId,
        resNo,
        customerName,
        guestCount,
        tableInfo,
        scheduleInfo,
        branchName,
        branchSuffix,
    };
};

/**
 * Notify Owner Panel (in-app + Web Push) when a customer creates or cancels a table reservation.
 */
async function notifyOwnerOnReservationEvent({
    owner,
    reservation,
    ownerReservationId = null,
    eventType = "created",
    reason = "",
    adminDb = null,
    waitForPush = false,
} = {}) {
    if (!owner || !reservation) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const summary = buildReservationSummary(reservation, ownerReservationId);
    const isCancelled = eventType === "cancelled";

    const title = isCancelled
        ? `Table Reservation${summary.resNo ? ` #${summary.resNo}` : ""} Cancelled`
        : `New Table Reservation${summary.resNo ? ` #${summary.resNo}` : ""}`;
    const body = isCancelled
        ? `${summary.customerName} cancelled reservation${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${summary.branchSuffix}${reason ? ` (${reason})` : ""}.`
        : `${summary.customerName}${summary.guestCount ? ` (${summary.guestCount})` : ""} requested ${summary.tableInfo || "a table"}${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${summary.branchSuffix}.`;

    const inAppUrl = summary.resolvedReservationId
        ? `/Home/TableReservationDetails/${summary.resolvedReservationId}`
        : "/Home/TableReservation";

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "RESERVATION",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: isCancelled ? "OWNER_RESERVATION_CANCELLED" : "OWNER_RESERVATION_NEW",
            reservationId: summary.resolvedReservationId,
            reservationid: summary.resNo,
            customerName: summary.customerName,
            tableNo: reservation.tableno ? String(reservation.tableno) : "",
            reservationDate: reservation.reservationdate || "",
            reservationTime: reservation.reservationtime || "",
            branchId: reservation.branchid != null ? String(reservation.branchid) : "",
            subdomain: owner.subdomain || "",
            tag: `owner_reservation_${summary.resolvedReservationId || summary.resNo || Date.now()}_${eventType}`,
        },
        adminDb,
        waitForPush,
    });
}

/**
 * Classify inventory branch stock into "out_of_stock", "low_stock", or "in_stock".
 */

const normalizeReservationDateString = (rawDate = "") => {
    const clean = String(rawDate || "").trim();
    if (!clean) return "";

    const prefixMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (prefixMatch) {
        const [, y, m, d] = prefixMatch;
        return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }

    const parsed = moment(clean);
    return parsed.isValid() ? parsed.format("YYYY-MM-DD") : "";
};

/**
 * Verify whether a reservation's date matches the current date in the assigned branch's BranchHours timezone.
 */
async function isReservationForCurrentBranchDate({
    owner = null,
    reservation = null,
    ownerDbConnection = null,
} = {}) {
    const reservationDate = normalizeReservationDateString(reservation?.reservationdate);
    if (!reservationDate) {
        return { matches: false, reason: "missing_reservation_date" };
    }

    const rawBranchId = reservation?.branchid;
    let branchTimezone = "";
    try {
        const ownerDb = ownerDbConnection || (owner?.dbName ? await getDatabaseConnection(owner.dbName) : null);
        if (ownerDb && rawBranchId != null && rawBranchId !== "") {
            const BranchHoursModel = ownerDb.models?.BranchHours || ownerDb.model("BranchHours", BranchHoursSchema);
            const numericBranchId = Number(rawBranchId);
            const branchFilter = Number.isFinite(numericBranchId)
                ? { $in: [numericBranchId, String(rawBranchId)] }
                : String(rawBranchId);
            const query = {
                ...(owner?.ownerid != null ? { ownerid: owner.ownerid } : {}),
                branchid: branchFilter,
            };
            const branchHours = await BranchHoursModel.findOne(query).select("timezone").lean();
            if (branchHours?.timezone) {
                branchTimezone = String(branchHours.timezone).trim();
            }
        }
    } catch (err) {
        console.warn("[Notification] Could not resolve BranchHours timezone for reservation:", err.message || err);
    }

    const timezone = branchTimezone || String(reservation?.timezone || "").trim();
    if (!timezone || !moment.tz.zone(timezone)) {
        return {
            matches: false,
            reason: "branch_timezone_not_found",
            reservationDate,
            timezone,
        };
    }

    const currentDateInBranchTz = moment().tz(timezone).format("YYYY-MM-DD");
    return {
        matches: reservationDate === currentDateInBranchTz,
        reason: reservationDate === currentDateInBranchTz ? "matched" : "not_current_branch_date",
        reservationDate,
        currentDateInBranchTz,
        timezone,
    };
}

/**
 * Notify branch Hosts when a customer creates or cancels a table reservation for the current branch date.
 */
async function notifyHostsOnReservationEvent({
    owner,
    reservation,
    ownerReservationId = null,
    eventType = "created",
    reason = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !reservation || reservation.branchid == null) {
        return { skipped: true, reason: "missing_reservation_context" };
    }

    const dateCheck = await isReservationForCurrentBranchDate({
        owner,
        reservation,
        ownerDbConnection,
    });
    if (!dateCheck.matches) {
        return {
            skipped: true,
            reason: dateCheck.reason || "not_current_branch_date",
            reservationDate: dateCheck.reservationDate || "",
            currentDateInBranchTz: dateCheck.currentDateInBranchTz || "",
            timezone: dateCheck.timezone || "",
        };
    }

    const summary = buildReservationSummary(reservation, ownerReservationId);
    const isCancelled = eventType === "cancelled";

    const title = isCancelled
        ? `Reservation #${summary.resNo} Cancelled`.trim()
        : `New Table Reservation #${summary.resNo}`.trim();
    const body = isCancelled
        ? `${summary.customerName} cancelled reservation${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${reason ? ` (${reason})` : ""}.`
        : `${summary.customerName}${summary.guestCount ? ` (${summary.guestCount})` : ""} requested ${summary.tableInfo || "a table"}${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}.`;

    return dispatchEmployeeNotifications({
        owner,
        branchId: reservation.branchid,
        roles: ["Host"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title,
        body,
        type: "RESERVATION",
        inAppUrl: summary.resolvedReservationId ? `/ReservationDetails/${summary.resolvedReservationId}` : "/Reservations",
        data: {
            type: isCancelled ? "RESERVATION_CANCELLED" : "RESERVATION_NEW",
            screen: "ReservationDetails",
            reservationId: summary.resolvedReservationId,
            _id: summary.resolvedReservationId,
            reservationid: summary.resNo,
            customerName: summary.customerName,
            tableNo: reservation.tableno ? String(reservation.tableno) : "",
            reservationDate: reservation.reservationdate || "",
            reservationTime: reservation.reservationtime || "",
            branchId: String(reservation.branchid),
            tag: `host_reservation_${summary.resolvedReservationId}_${eventType}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyHostsOnReservationEvent",
    });
}

/**
 * Notify involved branch staff when an order, KOT, or item is cancelled.
 */

async function notifySuperAdminsOnSubscription(adminDb, details = {}) {
    try {
        const symbol = details.currencySymbol || "$";
        const formattedAmount = details.amount !== undefined ? `${symbol}${Number(details.amount).toFixed(2)}` : "";
        const ownerDisplay = details.ownerName || details.ownerEmail || "A restaurant owner";

        const title = "New Subscription Purchased! 🚀";
        const body = `${ownerDisplay} has subscribed to "${details.planName || "Plan"}" (${formattedAmount}).`;

        // 1. Save in-app notification in database for Super Admins
        try {
            const NotificationModel = Notification(adminDb);
            await NotificationModel.create({
                recipientType: "Admin",
                recipientId: "admin",
                title,
                body,
                type: "SUBSCRIPTION",
                url: "/Reports/SubscriptionHistory",
                data: {
                    ownerName: details.ownerName || "",
                    ownerEmail: details.ownerEmail || "",
                    planName: details.planName || "",
                    amount: String(details.amount || 0),
                    invoiceNumber: details.invoiceNumber || "",
                },
                isRead: false,
                createdAt: new Date().toISOString(),
            });
        } catch (saveErr) {
            console.error("[Notification] Error saving admin in-app notification:", saveErr.message || saveErr);
        }

        // 2. Dispatch FCM Web Push to Super Admins (if tokens exist)
        if (!adminDb) return;
        const AdminModel = Admin(adminDb);
        const adminDocs = await AdminModel.find({ "fcmTokens.0": { $exists: true } });

        const allAdminTokens = [];
        for (const doc of adminDocs) {
            const validDocTokens = await resolveActiveFcmTokens({
                doc,
                Model: AdminModel,
                allowManagerAuthTokens: false,
                strictPerEntryAuth: false,
            });
            allAdminTokens.push(...validDocTokens);
        }

        const uniqueAdminTokens = [...new Set(allAdminTokens)];
        if (uniqueAdminTokens.length === 0) {
            return;
        }

        const result = await sendWebPushNotification({
            tokens: uniqueAdminTokens,
            title,
            body,
            icon: DEFAULT_NOTIFICATION_ICON,
            url: buildAdminPanelUrl("/Reports/SubscriptionHistory"),
            data: {
                type: "ADMIN_NEW_SUBSCRIPTION",
                ownerName: details.ownerName || "",
                ownerEmail: details.ownerEmail || "",
                planName: details.planName || "",
                amount: String(details.amount || 0),
                invoiceNumber: details.invoiceNumber || "",
            },
        });

        // Cleanup stale tokens from admin docs if any
        if (result.staleTokens && result.staleTokens.length > 0) {
            for (const doc of adminDocs) {
                await pruneFcmTokens(doc, AdminModel, result.staleTokens);
            }
        }
    } catch (err) {
        console.error("[FCM] Error notifying super admins:", err.message || err);
    }
}

async function notifySuperAdminsOnSubscriptionCancellation(adminDb, details = {}) {
    try {
        const ownerDisplay = details.ownerName || details.ownerEmail || "A restaurant owner";
        const title = "Subscription Cancelled ⚠️";
        const body = `${ownerDisplay} has cancelled their subscription for "${details.planName || "Plan"}".`;

        // 1. Save in-app notification in database for Super Admins
        try {
            const NotificationModel = Notification(adminDb);
            await NotificationModel.create({
                recipientType: "Admin",
                recipientId: "admin",
                title,
                body,
                type: "SUBSCRIPTION",
                url: "/Reports/SubscriptionHistory",
                data: {
                    ownerName: details.ownerName || "",
                    ownerEmail: details.ownerEmail || "",
                    planName: details.planName || "",
                    invoiceNumber: details.invoiceNumber || "",
                    type: "ADMIN_SUBSCRIPTION_CANCELLED",
                },
                isRead: false,
                createdAt: new Date().toISOString(),
            });
        } catch (saveErr) {
            console.error("[Notification] Error saving admin in-app notification on cancellation:", saveErr.message || saveErr);
        }

        // 2. Dispatch FCM Web Push to Super Admins (if tokens exist)
        if (!adminDb) return;
        const AdminModel = Admin(adminDb);
        const adminDocs = await AdminModel.find({ "fcmTokens.0": { $exists: true } });

        const allAdminTokens = [];
        for (const doc of adminDocs) {
            const validDocTokens = await resolveActiveFcmTokens({
                doc,
                Model: AdminModel,
                allowManagerAuthTokens: false,
                strictPerEntryAuth: false,
            });
            allAdminTokens.push(...validDocTokens);
        }

        const uniqueAdminTokens = [...new Set(allAdminTokens)];
        if (uniqueAdminTokens.length === 0) {
            return;
        }

        const result = await sendWebPushNotification({
            tokens: uniqueAdminTokens,
            title,
            body,
            icon: DEFAULT_NOTIFICATION_ICON,
            url: buildAdminPanelUrl("/Reports/SubscriptionHistory"),
            data: {
                type: "ADMIN_SUBSCRIPTION_CANCELLED",
                ownerName: details.ownerName || "",
                ownerEmail: details.ownerEmail || "",
                planName: details.planName || "",
                invoiceNumber: details.invoiceNumber || "",
            },
        });

        if (result.staleTokens && result.staleTokens.length > 0) {
            for (const doc of adminDocs) {
                await pruneFcmTokens(doc, AdminModel, result.staleTokens);
            }
        }
    } catch (err) {
        console.error("[FCM] Error notifying super admins of subscription cancellation:", err.message || err);
    }
}


async function notifyCustomerOnReservationStatusUpdate({
    reservation,
    customerReservation = null,
    status = "",
    reason = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const statusKey = normalizeReservationStatusKey(status);
    const config = RESERVATION_STATUS_CONFIG[statusKey];
    if (!config) {
        return { skipped: true, reason: "unsupported_status" };
    }

    const summary = buildReservationSummary(reservation || customerReservation);

    return dispatchCustomerNotification({
        sourceDoc: reservation || customerReservation,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: "/reservation",
        logLabel: "notifyCustomerOnReservationStatusUpdate",
        resolveEntityId: async ({ resolvedCustomerDb, targetCustomerId }) => {
            if (customerReservation?._id) return String(customerReservation._id);
            if (reservation?.reservationid == null) return null;
            const CustomerResModel = CustomerTableReservation(resolvedCustomerDb);
            const matched = await CustomerResModel.findOne({
                customerid: targetCustomerId,
                reservationid: reservation.reservationid,
                businessid: reservation.businessid,
                fiscalyearid: reservation.fiscalyearid,
            }).select("_id").lean();
            return matched?._id ? String(matched._id) : null;
        },
        buildPayload: ({ entityId: customerReservationId, subdomain }) => {
            const relPath = customerReservationId
                ? `/reservation/${customerReservationId}`
                : "/reservation";
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, relPath);

            const dep = (reservation || customerReservation)?.deposit;
            let depositSuffix = "";
            if (dep?.required && Number(dep.amount) > 0) {
                const cur = dep.currency ? `${dep.currency} ` : "";
                if ((dep.status === "refunded" || dep.status === "partially_refunded") && Number(dep.refundedAmount) > 0) {
                    const isWalletRefund = String(dep.refundMethod || "").toLowerCase().includes("wallet");
                    depositSuffix = isWalletRefund
                        ? ` Deposit refund of ${cur}${Number(dep.refundedAmount).toFixed(2)} credited to your Wallet.`
                        : ` Deposit refund of ${cur}${Number(dep.refundedAmount).toFixed(2)} processed.`;
                } else if (dep.status === "forfeited") {
                    depositSuffix = " Booking deposit was forfeited per cancellation/no-show policy.";
                } else if (dep.refundStatus === "failed") {
                    depositSuffix = " Deposit refund is pending manual completion.";
                }
            }

            return {
                title: config.buildTitle(summary.resNo),
                body: config.buildBody({
                    tableInfo: summary.tableInfo,
                    scheduleInfo: summary.scheduleInfo,
                    branchSuffix: summary.branchSuffix,
                    reason: String(reason || reservation?.cancelreason || "").trim(),
                    depositSuffix,
                }),
                url: fullUrl,
                data: {
                    type: config.eventKey,
                    reservationId: customerReservationId || "",
                    reservationid: summary.resNo,
                    status: status || "",
                    depositStatus: dep?.status || "",
                    refundedAmount: dep?.refundedAmount != null ? String(dep.refundedAmount) : "0",
                    tableNo: reservation?.tableno ? String(reservation.tableno) : "",
                    reservationDate: reservation?.reservationdate || "",
                    reservationTime: reservation?.reservationtime || "",
                    path: cleanPath,
                    url: fullUrl,
                    tag: `customer_reservation_${customerReservationId || summary.resNo || Date.now()}_${config.eventKey}`,
                },
            };
        },
    });
}


async function notifyCustomerOnMembershipEvent({
    membership,
    eventType = "activated",
    expiryLabel = "",
    amountLabel = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    if (!membership || membership.customerid == null) {
        return { skipped: true, reason: "no_customer_id" };
    }
    const cfg = MEMBERSHIP_EVENT_COPY[eventType] || MEMBERSHIP_EVENT_COPY.activated;
    const planName = membership.planname || "Membership";
    const businessName = membership.businessname || "Restaurant";
    const memberCode = membership.memberCode || "";
    const path = "/membershiphistory";

    return dispatchCustomerNotification({
        sourceDoc: membership,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: path,
        logLabel: `notifyCustomerOnMembershipEvent(${eventType})`,
        buildPayload: ({ subdomain }) => {
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, path);
            return {
                title: cfg.title(planName),
                body: cfg.body({ planName, businessName, memberCode, expiryLabel, amountLabel }),
                url: fullUrl,
                data: {
                    type: cfg.type,
                    eventType,
                    membershipId: String(membership.membershipid || ""),
                    memberCode: String(memberCode),
                    planName: String(planName),
                    path: cleanPath,
                    url: fullUrl,
                },
            };
        },
    });
}

const LOYALTY_EVENT_COPY = {
    points_earned: {
        type: "LOYALTY_POINTS_EARNED",
        title: ({ points }) => `+${Number(points || 0)} Loyalty Points Earned!`,
        body: ({ points, businessName, orderno, availablePoints }) =>
            `You earned ${Number(points || 0)} pts${orderno ? ` on Order #${orderno}` : ""} at ${businessName || "SavoryOps"}. Balance: ${Number(availablePoints || 0)} pts.`,
    },
    reward_redeemed: {
        type: "LOYALTY_REWARD_REDEEMED",
        title: ({ points }) => `Reward Redeemed (-${Number(points || 0)} pts)`,
        body: ({ points, businessName, rewardTitle, availablePoints }) =>
            `${rewardTitle ? `Redeemed ${rewardTitle} (${Number(points || 0)} pts)` : `Redeemed ${Number(points || 0)} pts`} at ${businessName || "SavoryOps"}. Remaining balance: ${Number(availablePoints || 0)} pts.`,
    },
    birthday_bonus: {
        type: "LOYALTY_BIRTHDAY_BONUS",
        title: ({ points }) => `Happy Birthday! +${Number(points || 0)} Bonus Points`,
        body: ({ points, businessName, availablePoints }) =>
            `${businessName || "SavoryOps"} gifted you ${Number(points || 0)} birthday loyalty points! Balance: ${Number(availablePoints || 0)} pts.`,
    },
    expiring_soon: {
        type: "LOYALTY_EXPIRING_SOON",
        title: ({ points }) => `${Number(points || 0)} Loyalty Points Expiring Soon`,
        body: ({ points, businessName, expiryLabel }) =>
            `You have ${Number(points || 0)} points at ${businessName || "SavoryOps"} expiring${expiryLabel ? ` on ${expiryLabel}` : " within 7 days"}. Redeem before they expire!`,
    },
};

/**
 * Resolves a customer from CustomerDB by numeric customerid or normalized phone fallback
 * when a loyalty account only has customerphone attached.
 */
async function resolveCustomerForLoyaltyPush({ account, customerDb = null }) {
    let resolvedCustomerDb = customerDb;
    if (!resolvedCustomerDb) {
        await connectCustomerDB();
        resolvedCustomerDb = getCustomerDBConnection();
    }
    if (!resolvedCustomerDb) return { resolvedCustomerDb: null, customerDoc: null };

    const CustomerModel = Customer(resolvedCustomerDb);
    const numericCustId = Number(account?.customerid);
    if (Number.isFinite(numericCustId) && numericCustId > 0) {
        const byId = await CustomerModel.findOne({ customerid: numericCustId });
        if (byId) return { resolvedCustomerDb, customerDoc: byId };
    }

    const rawPhone = String(account?.customerphone || "").trim();
    const digits = rawPhone.replace(/\D/g, "");
    if (!rawPhone && !digits) {
        return { resolvedCustomerDb, customerDoc: null };
    }

    const orClauses = [];
    if (rawPhone) orClauses.push({ phone: rawPhone });
    if (digits) {
        orClauses.push({ phone: digits });
        if (digits.length >= 7) {
            const tail = digits.slice(-10).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            orClauses.push({ phone: { $regex: `${tail}$` } });
        }
    }
    const customerDoc = orClauses.length > 0
        ? await CustomerModel.findOne(orClauses.length === 1 ? orClauses[0] : { $or: orClauses })
        : null;
    return { resolvedCustomerDb, customerDoc };
}

/**
 * Dispatches in-app notification + FCM push to a customer for loyalty events
 * (points earned, reward redeemed, birthday bonus, expiring-soon reminder).
 */
async function notifyCustomerOnLoyaltyEvent({
    account,
    eventType = "points_earned",
    points = 0,
    availablePoints = null,
    orderno = null,
    rewardTitle = "",
    businessName = "Restaurant",
    expiryLabel = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    if (!account) {
        return { skipped: true, reason: "no_account" };
    }

    const cfg = LOYALTY_EVENT_COPY[eventType] || LOYALTY_EVENT_COPY.points_earned;
    const resolvedPoints = Math.max(0, Math.round(Number(points || 0)));
    const resolvedBalance = availablePoints != null
        ? Math.max(0, Math.round(Number(availablePoints)))
        : Math.max(0, Math.round(Number(account.availablePoints || 0)));

    const { resolvedCustomerDb, customerDoc } = await resolveCustomerForLoyaltyPush({
        account,
        customerDb,
    });
    if (!customerDoc || !Number.isFinite(Number(customerDoc.customerid))) {
        return { skipped: true, reason: "customer_not_found" };
    }

    let resolvedBizName = String(businessName || "").trim();
    if ((!resolvedBizName || resolvedBizName === "Restaurant") && ownerDbConnection && account.businessid != null) {
        try {
            const BusinessModel = ownerDbConnection.models?.Business || ownerDbConnection.model("Business", BusinessSchema);
            const biz = await BusinessModel.findOne({ businessid: Number(account.businessid) }).select("businessname").lean();
            if (biz?.businessname) resolvedBizName = String(biz.businessname).trim();
        } catch {
            // fallback safely
        }
    }
    if (!resolvedBizName) resolvedBizName = "Restaurant";

    const path = "/rewards";
    return dispatchCustomerNotification({
        sourceDoc: {
            ...account,
            customerid: customerDoc.customerid,
        },
        customer: customerDoc,
        owner,
        ownerDbConnection,
        customerDb: resolvedCustomerDb,
        defaultUrl: path,
        logLabel: `notifyCustomerOnLoyaltyEvent(${eventType})`,
        buildPayload: ({ subdomain }) => {
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, path);
            return {
                title: cfg.title({ points: resolvedPoints, businessName: resolvedBizName }),
                body: cfg.body({
                    points: resolvedPoints,
                    businessName: resolvedBizName,
                    orderno,
                    rewardTitle,
                    availablePoints: resolvedBalance,
                    expiryLabel,
                }),
                url: fullUrl,
                data: {
                    type: cfg.type,
                    eventType,
                    accountId: account.accountId != null ? String(account.accountId) : "",
                    businessid: account.businessid != null ? String(account.businessid) : "",
                    points: String(resolvedPoints),
                    availablePoints: String(resolvedBalance),
                    orderno: orderno != null ? String(orderno) : "",
                    path: cleanPath,
                    url: fullUrl,
                },
            };
        },
    });
}

const WALLET_GIFTCARD_EVENT_COPY = {
    cashback_earned: {
        type: "CASHBACK_EARNED",
        title: ({ amountLabel }) => `Cashback Earned (+${amountLabel})`,
        body: ({ amountLabel, businessName, orderno, balanceLabel }) =>
            `You earned ${amountLabel} cashback${orderno ? ` on Order #${orderno}` : ""} at ${businessName || "SavoryOps"}. Wallet balance: ${balanceLabel}.`,
    },
    wallet_expiring_soon: {
        type: "WALLET_EXPIRING_SOON",
        title: ({ amountLabel }) => `${amountLabel} Wallet Cashback Expiring Soon`,
        body: ({ amountLabel, businessName, expiryLabel }) =>
            `You have ${amountLabel} cashback at ${businessName || "SavoryOps"} expiring${expiryLabel ? ` on ${expiryLabel}` : " within 7 days"}. Spend it on your next order!`,
    },
    gift_card_received: {
        type: "GIFT_CARD_RECEIVED",
        title: ({ amountLabel }) => `You Received a ${amountLabel} Gift Card!`,
        body: ({ businessName, amountLabel, maskedCode }) =>
            `You received a Gift Card worth ${amountLabel} from ${businessName || "SavoryOps"}${maskedCode ? ` (${maskedCode})` : ""}. Tap to claim it to your wallet.`,
    },
};

/**
 * Dispatches in-app notification + FCM push to a customer for Cashback Wallet & Gift Card events.
 */
async function notifyCustomerOnCashbackWalletEvent({
    account = null,
    customerId = null,
    customerphone = "",
    businessid = null,
    eventType = "cashback_earned",
    amountLabel = "$0.00",
    balanceLabel = "$0.00",
    orderno = null,
    maskedCode = "",
    businessName = "Restaurant",
    expiryLabel = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const resolvedCustId = account?.customerid ?? customerId ?? null;
    const resolvedPhone = account?.customerphone ?? customerphone ?? "";
    if (!resolvedCustId && !resolvedPhone) {
        return { skipped: true, reason: "no_customer" };
    }

    const syntheticAccount = {
        accountId: account?.accountId ?? "",
        businessid: account?.businessid ?? businessid ?? "",
        customerid: resolvedCustId,
        customerphone: resolvedPhone,
    };

    const { resolvedCustomerDb, customerDoc } = await resolveCustomerForLoyaltyPush({
        account: syntheticAccount,
        customerDb,
    });
    if (!customerDoc || !Number.isFinite(Number(customerDoc.customerid))) {
        return { skipped: true, reason: "customer_not_found" };
    }

    let resolvedBizName = String(businessName || "").trim();
    if ((!resolvedBizName || resolvedBizName === "Restaurant") && ownerDbConnection && syntheticAccount.businessid !== "") {
        try {
            const BusinessModel = ownerDbConnection.models?.Business || ownerDbConnection.model("Business", BusinessSchema);
            const biz = await BusinessModel.findOne({ businessid: Number(syntheticAccount.businessid) }).select("businessname").lean();
            if (biz?.businessname) resolvedBizName = String(biz.businessname).trim();
        } catch {
            // fallback safely
        }
    }
    if (!resolvedBizName) resolvedBizName = "Restaurant";

    const cfg = WALLET_GIFTCARD_EVENT_COPY[eventType] || WALLET_GIFTCARD_EVENT_COPY.cashback_earned;
    const path = eventType === "gift_card_received" ? "/giftcards" : "/cashback";
    return dispatchCustomerNotification({
        sourceDoc: {
            ...syntheticAccount,
            customerid: customerDoc.customerid,
        },
        customer: customerDoc,
        owner,
        ownerDbConnection,
        customerDb: resolvedCustomerDb,
        defaultUrl: path,
        logLabel: `notifyCustomerOnCashbackWalletEvent(${eventType})`,
        buildPayload: ({ subdomain }) => {
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, path);
            return {
                title: cfg.title({ amountLabel, businessName: resolvedBizName }),
                body: cfg.body({
                    amountLabel,
                    balanceLabel,
                    businessName: resolvedBizName,
                    orderno,
                    maskedCode,
                    expiryLabel,
                }),
                url: fullUrl,
                data: {
                    type: cfg.type,
                    eventType,
                    businessid: syntheticAccount.businessid !== "" ? String(syntheticAccount.businessid) : "",
                    orderno: orderno != null ? String(orderno) : "",
                    path: cleanPath,
                    url: fullUrl,
                },
            };
        },
    });
}


module.exports = {
    notifyOwnerOnSubscription,
    notifyOwnerOnSubscriptionCancellation,
    notifyOwnerOnReservationEvent,
    notifyHostsOnReservationEvent,
    notifySuperAdminsOnSubscription,
    notifySuperAdminsOnSubscriptionCancellation,
    notifyCustomerOnReservationStatusUpdate,
    notifyCustomerOnMembershipEvent,
    notifyCustomerOnLoyaltyEvent,
    notifyCustomerOnCashbackWalletEvent,
};
