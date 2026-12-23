const test = require("node:test");
const assert = require("node:assert/strict");

const {
    supportsReplicaSetTransactions,
    withMongoTransactionIfReplicaSet,
} = require("../utils/mongoTransactionHelper");

test("supportsReplicaSetTransactions returns false for standalone topology and caches result", async () => {
    let adminCalls = 0;
    const standaloneConn = {
        startSession: async () => ({}),
        db: {
            admin: () => ({
                command: async () => {
                    adminCalls += 1;
                    return { isWritablePrimary: true }; // No setName or isdbgrid
                },
            }),
        },
    };

    assert.equal(await supportsReplicaSetTransactions(standaloneConn), false);
    assert.equal(await supportsReplicaSetTransactions(standaloneConn), false);
    assert.equal(adminCalls, 1);
});

test("withMongoTransactionIfReplicaSet commits on replica set when callback succeeds", async () => {
    const events = [];
    const fakeSession = {
        startTransaction: () => events.push("startTransaction"),
        commitTransaction: async () => events.push("commitTransaction"),
        abortTransaction: async () => events.push("abortTransaction"),
        endSession: async () => events.push("endSession"),
    };
    const replicaConn = {
        startSession: async () => fakeSession,
        db: {
            admin: () => ({
                command: async () => ({ setName: "atlas-rs0" }),
            }),
        },
    };

    const result = await withMongoTransactionIfReplicaSet(replicaConn, async (session) => {
        assert.equal(session, fakeSession);
        events.push("work");
        return { ok: true };
    });

    assert.deepEqual(result, { ok: true });
    assert.deepEqual(events, ["startTransaction", "work", "commitTransaction", "endSession"]);
});

test("withMongoTransactionIfReplicaSet aborts cleanly when shouldRollback returns true or callback throws", async () => {
    const events = [];
    const fakeSession = {
        startTransaction: () => events.push("startTransaction"),
        commitTransaction: async () => events.push("commitTransaction"),
        abortTransaction: async () => events.push("abortTransaction"),
        endSession: async () => events.push("endSession"),
    };
    const replicaConn = {
        startSession: async () => fakeSession,
        db: { admin: () => ({ command: async () => ({ setName: "rs0" }) }) },
    };

    const softFail = await withMongoTransactionIfReplicaSet(
        replicaConn,
        async () => ({ errorStatus: 400, message: "Insufficient wallet" }),
        { shouldRollback: (res) => Boolean(res?.errorStatus) }
    );
    assert.equal(softFail.errorStatus, 400);
    assert.deepEqual(events, ["startTransaction", "abortTransaction", "endSession"]);

    events.length = 0;
    await assert.rejects(
        withMongoTransactionIfReplicaSet(replicaConn, async () => {
            throw new Error("DB conflict");
        }),
        /DB conflict/
    );
    assert.deepEqual(events, ["startTransaction", "abortTransaction", "endSession"]);
});

test("withMongoTransactionIfReplicaSet falls back gracefully when server rejects transactions at runtime", async () => {
    let attempts = 0;
    const fakeSession = {
        startTransaction: () => {},
        commitTransaction: async () => {},
        abortTransaction: async () => {},
        endSession: async () => {},
    };
    const trickyConn = {
        startSession: async () => fakeSession,
        db: { admin: () => ({ command: async () => ({ setName: "misreported" }) }) },
    };

    const res = await withMongoTransactionIfReplicaSet(trickyConn, async (session) => {
        attempts += 1;
        if (session !== null) {
            throw new Error("Transaction numbers are only allowed on a replica set member or mongos");
        }
        return "standalone-ok";
    });

    assert.equal(res, "standalone-ok");
    assert.equal(attempts, 2);
    assert.equal(trickyConn._savorySupportsTransactions, false);
});
