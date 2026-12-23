"use strict";

const Owner = require("../../models/UserType/owner-model");
const AiSetting = require("../../models/AdminPanel/System/Setting/ai-setting-model");
const { getDatabaseConnection } = require("../../src/dbManager");
const { withTransientMongoRetry } = require("../../src/mongoConfig");
const { isOwnerModuleEnabled } = require("../subscriptionModuleHelper");
const { withCronLeaseLock } = require("../cronLeaseLock");
const { runInsightsForOwner } = require("./aiForecastService");
const { notifyOwnerOnAiAnomalyDigest } = require("../fcmNotificationService");

const ONE_HOUR_MS = 60 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;
let lastCompletedUtcDate = "";

/**
 * Runs nightly AI Demand Forecast, BOM Reorder Alerts & Anomaly Detection for all Owners
 * whose active subscription includes `aiassistant`.
 */
const runNightlyAiInsightsBatch = async (mainDB, { force = false, now = new Date() } = {}) => {
    if (!mainDB || isCronRunning) return { skipped: true, reason: "already_running" };

    const settingDoc = await withTransientMongoRetry(() => AiSetting(mainDB).findOne().lean());
    if (!force && settingDoc && settingDoc.enableNightlyForecastCron === false) {
        return { skipped: true, reason: "cron_disabled" };
    }

    const targetHourUtc = Math.min(23, Math.max(0, Number(settingDoc?.cronHourUtc ?? 2)));
    const currentUtcHour = now.getUTCHours();
    const todayUtc = now.toISOString().slice(0, 10);

    if (!force && currentUtcHour !== targetHourUtc) {
        return { skipped: true, reason: "not_scheduled_hour", targetHourUtc, currentUtcHour };
    }
    if (!force && lastCompletedUtcDate === todayUtc) {
        return { skipped: true, reason: "already_completed_today", todayUtc };
    }

    isCronRunning = true;
    const summary = {
        ownersChecked: 0,
        ownersProcessed: 0,
        insightsGenerated: 0,
        notificationsSent: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName subdomain ownerfirstname ownerlastname")
                .lean()
        );

        for (const owner of owners) {
            try {
                const enabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "aiassistant")
                );
                if (!enabled) continue;
                summary.ownersChecked += 1;

                const ownerDb = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const result = await runInsightsForOwner(ownerDb, { ownerId: owner.ownerid, now });
                summary.ownersProcessed += 1;
                summary.insightsGenerated += result.insightsGenerated || 0;

                const highAlerts = (result.insights || []).filter((ins) =>
                    ["critical", "warning"].includes(ins.severity)
                );
                if (highAlerts.length > 0) {
                    const reorderCount = highAlerts.filter((i) => i.insightType === "REORDER_SUGGESTION").length;
                    const criticalCount = highAlerts.filter((i) => i.severity === "critical").length;
                    await notifyOwnerOnAiAnomalyDigest({
                        owner,
                        ownerId: owner.ownerid,
                        adminDb: mainDB,
                        alertCount: highAlerts.length,
                        criticalCount,
                        reorderCount,
                        topHeadline: highAlerts[0].title,
                    }).catch(() => { });
                    summary.notificationsSent += 1;
                }
            } catch (err) {
                console.warn(
                    `[AiInsightCron] Failed owner ${owner.ownerid}:`,
                    err?.message || err
                );
            }
        }

        lastCompletedUtcDate = todayUtc;
        return summary;
    } finally {
        isCronRunning = false;
    }
};

/**
 * Starts the hourly check cron wrapped in a distributed Mongo lease lock.
 */
const startAiInsightCron = (mainDB) => {
    if (!mainDB || intervalHandle) return;
    intervalHandle = setInterval(() => {
        const todayUtc = new Date().toISOString().slice(0, 10);
        withCronLeaseLock(mainDB, `ai_nightly_insights_${todayUtc}`, 45 * 60 * 1000, () =>
            runNightlyAiInsightsBatch(mainDB)
        ).catch((err) => {
            console.error("[AiInsightCron] Scheduled run error:", err?.message || err);
        });
    }, ONE_HOUR_MS);
    if (typeof intervalHandle.unref === "function") {
        intervalHandle.unref();
    }
};

module.exports = {
    startAiInsightCron,
};
