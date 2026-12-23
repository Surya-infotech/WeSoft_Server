"use strict";

const mongoose = require("mongoose");

const counterSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        seq: { type: Number, default: 0 },
    },
    { versionKey: false, collection: "atomic_counters" }
);

const getCounterModel = (conn) => {
    if (conn?.models?.AtomicCounter) return conn.models.AtomicCounter;
    return conn.model("AtomicCounter", counterSchema, "atomic_counters");
};

/**
 * Extracts a numeric integer field from the latest record in `seedModel` so migrating an existing
 * live database onto atomic `$inc` counters never resets sequence numbers to 1.
 */
const readInitialMaxSeq = async ({ seedModel, seedField, seedMatch = {}, extractMaxFn = null }) => {
    if (!seedModel || !seedField) return 0;
    const latestDoc = await seedModel
        .findOne(seedMatch)
        .sort({ [seedField]: -1 })
        .select(seedField)
        .lean();
    if (!latestDoc) return 0;
    if (typeof extractMaxFn === "function") {
        const extracted = Number(extractMaxFn(latestDoc));
        return Number.isFinite(extracted) && extracted > 0 ? extracted : 0;
    }
    const raw = Number(latestDoc[seedField]);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
};

/**
 * Atomically generates the next integer sequence for `counterKey` in `conn`.
 * Initializes the counter document once from `seedModel` (`$setOnInsert`) so concurrent inserts
 * always receive strictly unique, monotonic IDs without `sort(-1) + 1` race conditions.
 */
const getNextSequence = async (
    conn,
    counterKey,
    { seedModel = null, seedField = null, seedMatch = {}, extractMaxFn = null, incrementBy = 1 } = {}
) => {
    if (!conn || !counterKey) {
        throw new Error("Connection and counterKey are required for getNextSequence");
    }

    const incStep = Math.max(1, parseInt(incrementBy, 10) || 1);
    const CounterModel = getCounterModel(conn);
    const existing = await CounterModel.findById(counterKey).select("seq").lean();

    if (!existing) {
        const seedVal = await readInitialMaxSeq({ seedModel, seedField, seedMatch, extractMaxFn });
        try {
            await CounterModel.findOneAndUpdate(
                { _id: counterKey },
                { $setOnInsert: { seq: seedVal } },
                { upsert: true, new: true }
            );
        } catch (err) {
            // Concurrent upsert initializer won the race (`E11000`); safe to continue to `$inc`.
            if (err?.code !== 11000) throw err;
        }
    }

    const updated = await CounterModel.findOneAndUpdate(
        { _id: counterKey },
        { $inc: { seq: incStep } },
        { upsert: true, new: true }
    );
    const endSeq = Number(updated?.seq || incStep);
    return incStep === 1 ? endSeq : endSeq - incStep + 1;
};

/**
 * Convenience wrapper when callers already have a Mongoose Model bound to a tenant/admin connection.
 * Falls back safely to `findOne().sort(-1) + 1` only if `Model.db` is unavailable (e.g., plain mocks).
 */
const getNextModelSequence = async (
    Model,
    idField,
    { keyPrefix = null, seedMatch = {}, extractMaxFn = null } = {}
) => {
    const modelConn = Model?.db;
    const modelName = Model?.modelName || keyPrefix || "model";
    if (modelConn && typeof modelConn.model === "function") {
        const counterKey = `${keyPrefix || modelName}:${idField}`;
        return getNextSequence(modelConn, counterKey, {
            seedModel: Model,
            seedField: idField,
            seedMatch,
            extractMaxFn,
        });
    }
    const last = await Model.findOne(seedMatch).sort({ [idField]: -1 }).select(idField).lean();
    const current = Number(last?.[idField]);
    return Number.isFinite(current) && current > 0 ? current + 1 : 1;
};

module.exports = {
    getNextSequence,
    getNextModelSequence,
};
