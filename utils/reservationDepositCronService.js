"use strict";

const Owner = require("../models/UserType/owner-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { expireStalePendingPaymentReservations } = require("./reservationDepositHelper");
const { withCronLeaseLock } = require("./cronLeaseLock");

const FIVE_MINUTES_MS = 5 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;

/**
 * Sweeps all owner databases every 5 minutes to release unpaid `pending_payment`
 * reservation holds whose `pendingPaymentHoldMinutes` window has elapsed.
 */
const runReservationDepositHoldExpiry = async (mainDB) => {
    if (!mainDB || isCronRunning) return { skipped: true };
    isCronRunning = true;

    const summary = {
        ownersChecked: 0,
        expiredCount: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName")
                .lean()
        );

        const nowDate = new Date();
        for (const owner of owners) {
            try {
                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const result = await withTransientMongoRetry(() =>
                    expireStalePendingPaymentReservations({
                        ownerDbConnection,
                        nowDate,
                    })
                );
                summary.expiredCount += Number(result?.expiredCount || 0);
            } catch (ownerErr) {
                console.error(
                    `[ReservationDepositCron] Error processing owner ${owner.ownerid}:`,
                    ownerErr?.message || ownerErr
                );
            }
        }
    } catch (err) {
        console.error("[ReservationDepositCron] Global sweep error:", err?.message || err);
    } finally {
        isCronRunning = false;
    }

    return summary;
};

const startReservationDepositCron = (mainDB) => {
    if (intervalHandle) return intervalHandle;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:reservation_deposit_hold", 4 * 60 * 1000, () =>
            runReservationDepositHoldExpiry(mainDB)
        ).catch(() => {});

    // Initial pass 45s after startup, then every 5 minutes
    const initialTimer = setTimeout(runLocked, 45 * 1000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, FIVE_MINUTES_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();

    console.log("🕒 Reservation Deposit Hold Expiry Cron scheduled (every 5 minutes).");
    return intervalHandle;
};

module.exports = {
    startReservationDepositCron,
};
