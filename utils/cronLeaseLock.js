"use strict";

const os = require("os");
const crypto = require("crypto");
const mongoose = require("mongoose");

const cronLeaseLockSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        holderId: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        updatedAt: { type: Date, required: true },
    },
    { versionKey: false, collection: "cron_lease_locks" }
);

cronLeaseLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const getCronLockModel = (db) => {
    if (db?.models?.CronLeaseLock) return db.models.CronLeaseLock;
    return db.model("CronLeaseLock", cronLeaseLockSchema, "cron_lease_locks");
};

const INSTANCE_ID = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`;

/**
 * Executes `jobFn` only if this process atomically acquires the distributed Mongo lease lock
 * for `lockName`, preventing duplicate cron execution across clustered PM2 instances.
 */
const withCronLeaseLock = async (adminDb, lockName, ttlMs, jobFn) => {
    if (!adminDb || !lockName || typeof jobFn !== "function") {
        return { skipped: true, reason: "invalid_args" };
    }

    const LockModel = getCronLockModel(adminDb);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(10000, Number(ttlMs) || 300000));

    let acquired;
    try {
        acquired = await LockModel.findOneAndUpdate(
            {
                _id: lockName,
                $or: [{ expiresAt: { $lte: now } }, { holderId: INSTANCE_ID }],
            },
            {
                $set: {
                    holderId: INSTANCE_ID,
                    expiresAt,
                    updatedAt: now,
                },
            },
            { upsert: true, new: true }
        );
    } catch (err) {
        if (err?.code === 11000) {
            return { skipped: true, reason: "lock_held" };
        }
        throw err;
    }

    if (!acquired || acquired.holderId !== INSTANCE_ID) {
        return { skipped: true, reason: "lock_held" };
    }

    try {
        return await jobFn();
    } finally {
        try {
            await LockModel.deleteOne({ _id: lockName, holderId: INSTANCE_ID });
        } catch {
            // Lease expires automatically via expiresAt if cleanup fails.
        }
    }
};

module.exports = {
    withCronLeaseLock,
};
