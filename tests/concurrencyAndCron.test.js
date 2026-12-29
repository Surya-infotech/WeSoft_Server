"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { getNextSequence } = require("../utils/atomicCounterHelper");
const { withCronLeaseLock } = require("../utils/cronLeaseLock");

const createMockCounterConnection = (initialMax = 0) => {
    const counters = new Map();

    const CounterModel = {
        findById(id) {
            return {
                select() {
                    return {
                        lean: async () => (counters.has(id) ? { ...counters.get(id) } : null),
                    };
                },
            };
        },
        async findOneAndUpdate(filter, update, opts) {
            const key = filter._id;
            if (!counters.has(key)) {
                if (opts?.upsert && update?.$setOnInsert) {
                    counters.set(key, { _id: key, seq: update.$setOnInsert.seq || 0 });
                } else {
                    return null;
                }
            }
            const doc = counters.get(key);
            if (update?.$inc?.seq) {
                doc.seq += update.$inc.seq;
            }
            return { ...doc };
        },
    };

    const seedModel = {
        findOne() {
            return {
                sort() {
                    return {
                        select() {
                            return {
                                lean: async () => (initialMax > 0 ? { orderno: initialMax } : null),
                            };
                        },
                    };
                },
            };
        },
    };

    const conn = {
        models: { AtomicCounter: CounterModel },
    };

    return { conn, seedModel, counters };
};

test("getNextSequence seeds from existing max and emits unique monotonic sequences under concurrency", async () => {
    const { conn, seedModel } = createMockCounterConnection(41);

    const results = await Promise.all(
        Array.from({ length: 10 }, () =>
            getNextSequence(conn, "orderno:b:1:fy:1", {
                seedModel,
                seedField: "orderno",
            })
        )
    );

    const unique = new Set(results);
    assert.equal(unique.size, 10);
    assert.deepEqual([...results].sort((a, b) => a - b), [42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
});

test("getNextSequence reserves contiguous block when incrementBy > 1 (multi-station KOT)", async () => {
    const { conn, seedModel } = createMockCounterConnection(99);

    const start1 = await getNextSequence(conn, "kotno:b:2:fy:1", {
        seedModel,
        seedField: "orderno",
        incrementBy: 3,
    });
    const start2 = await getNextSequence(conn, "kotno:b:2:fy:1", {
        seedModel,
        seedField: "orderno",
        incrementBy: 2,
    });

    assert.equal(start1, 100); // Caller assigns 100, 101, 102
    assert.equal(start2, 103); // Caller assigns 103, 104
});

test("withCronLeaseLock permits one holder at a time and releases lock afterwards", async () => {
    const locks = new Map();

    const MockLockModel = {
        async findOneAndUpdate(filter, update, opts) {
            const key = filter._id;
            const now = new Date();
            const current = locks.get(key);

            const canAcquire =
                !current ||
                current.expiresAt <= now ||
                current.holderId === update.$set.holderId;

            if (!canAcquire) {
                if (opts?.upsert && !current) {
                    const err = new Error("Duplicate key");
                    err.code = 11000;
                    throw err;
                }
                return current; // Held by someone else -> caller sees holderId mismatch
            }

            const nextDoc = {
                _id: key,
                holderId: update.$set.holderId,
                expiresAt: update.$set.expiresAt,
                updatedAt: update.$set.updatedAt,
            };
            locks.set(key, nextDoc);
            return nextDoc;
        },
        async deleteOne(filter) {
            const current = locks.get(filter._id);
            if (current && current.holderId === filter.holderId) {
                locks.delete(filter._id);
            }
        },
    };

    const adminDb = {
        models: { CronLeaseLock: MockLockModel },
    };

    let ranCount = 0;
    const result = await withCronLeaseLock(adminDb, "cron:test", 60000, async () => {
        ranCount += 1;
        return { processed: 5 };
    });

    assert.equal(ranCount, 1);
    assert.deepEqual(result, { processed: 5 });
    assert.equal(locks.has("cron:test"), false);

    // Simulate active foreign lock not expired yet
    locks.set("cron:test", {
        _id: "cron:test",
        holderId: "other-worker:999:abcd",
        expiresAt: new Date(Date.now() + 60000),
        updatedAt: new Date(),
    });

    const skipped = await withCronLeaseLock(adminDb, "cron:test", 60000, async () => {
        ranCount += 1;
        return { processed: 1 };
    });

    assert.equal(ranCount, 1);
    assert.deepEqual(skipped, { skipped: true, reason: "lock_held" });
});

test("buildTenantConnectionUrl handles Atlas SRV and self-hosted authSource=admin cleanly", () => {
    const { buildTenantConnectionUrl } = require("../src/dbManager");
    const { MONGO_CONNECTION_OPTIONS, TENANT_MONGO_CONNECTION_OPTIONS } = require("../src/mongoConfig");

    assert.equal(
        buildTenantConnectionUrl("mongodb+srv://user:pass@cluster.mongodb.net/", "Tenant_1"),
        "mongodb+srv://user:pass@cluster.mongodb.net/Tenant_1?retryWrites=true&w=majority"
    );
    assert.equal(
        buildTenantConnectionUrl("mongodb://wesoftAdmin:pass@127.0.0.1:27017", "Tenant_2"),
        "mongodb://wesoftAdmin:pass@127.0.0.1:27017/Tenant_2?retryWrites=true&w=majority&authSource=admin"
    );
    assert.ok(MONGO_CONNECTION_OPTIONS.maxPoolSize >= 10);
    assert.ok(TENANT_MONGO_CONNECTION_OPTIONS.maxPoolSize >= 4);
    assert.equal(TENANT_MONGO_CONNECTION_OPTIONS.minPoolSize, 0);
});
