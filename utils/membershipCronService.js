"use strict";

const Owner = require("../models/UserType/owner-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    getMembershipModels,
    syncMembershipLifecycleStates,
    syncMembershipDocToCustomerDB,
    dispatchMembershipNotificationAndEmail,
} = require("./membershipHelpers");
const { withCronLeaseLock } = require("./cronLeaseLock");

const ONE_HOUR_MS = 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;

/**
 * Evaluates lifecycle state transitions (expiring overdue passes, promoting scheduled passes)
 * and sends 7-day / 1-day renewal reminders via FCM push + email for active paid memberships.
 */
const runMembershipLifecycleAndReminders = async (mainDB) => {
    if (!mainDB || isCronRunning) return { skipped: true };
    isCronRunning = true;

    const summary = {
        ownersChecked: 0,
        reminders7d: 0,
        reminders1d: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName")
                .lean()
        );

        const nowMs = Date.now();
        const plus7dIso = new Date(nowMs + SEVEN_DAYS_MS).toISOString();
        const plus1dMs = nowMs + ONE_DAY_MS;
        const nowIso = new Date(nowMs).toISOString();

        for (const owner of owners) {
            try {
                const enabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "membership")
                );
                if (!enabled) continue;

                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

                // 1) Auto-expire ended passes & promote scheduled passes whose startDate arrived
                await syncMembershipLifecycleStates(CustomerMembershipModel, owner.ownerid);

                // 2) Dispatch 7-day / 1-day renewal reminders for expiring paid passes
                const expiringDocs = await CustomerMembershipModel.find({
                    ownerid: Number(owner.ownerid),
                    status: "active",
                    planType: "paid",
                    endDate: { $ne: null, $gt: nowIso, $lte: plus7dIso },
                    $or: [
                        { "renewalRemindersSent.d1": { $ne: true } },
                        { "renewalRemindersSent.d7": { $ne: true } },
                    ],
                });

                for (const doc of expiringDocs) {
                    const endMs = new Date(doc.endDate).getTime();
                    if (!Number.isFinite(endMs) || endMs <= nowMs) continue;

                    const sent = doc.renewalRemindersSent || {};
                    let eventType = null;

                    if (endMs <= plus1dMs && !sent.d1) {
                        eventType = "renewal_reminder_1d";
                        doc.renewalRemindersSent = { d7: true, d1: true };
                        summary.reminders1d += 1;
                    } else if (endMs > plus1dMs && !sent.d7) {
                        eventType = "renewal_reminder_7d";
                        doc.renewalRemindersSent = { ...sent, d7: true };
                        summary.reminders7d += 1;
                    }

                    if (!eventType) continue;

                    doc.updatedAt = new Date().toISOString();
                    await doc.save();
                    await syncMembershipDocToCustomerDB(doc);

                    await dispatchMembershipNotificationAndEmail({
                        membership: doc,
                        eventType,
                        owner,
                        ownerDbConnection,
                    });
                }
            } catch (ownerErr) {
                console.error(`[MembershipCron] Error processing owner #${owner?.ownerid}:`, ownerErr.message || ownerErr);
            }
        }
    } catch (err) {
        console.error("[MembershipCron] Fatal sweep error:", err.message || err);
    } finally {
        isCronRunning = false;
    }

    return summary;
};

/**
 * Starts the periodic background sweep for membership expiry/promotion & renewal reminders.
 */
const startMembershipCron = (mainDB) => {
    if (!mainDB || intervalHandle) return;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:membership_lifecycle", 30 * 60 * 1000, () =>
            runMembershipLifecycleAndReminders(mainDB)
        ).catch(() => {});

    const initialTimer = setTimeout(runLocked, 20000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, ONE_HOUR_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();
};

module.exports = {
    startMembershipCron,
};
