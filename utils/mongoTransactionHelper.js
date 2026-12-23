"use strict";

const { createLogger } = require("./logger");

const logger = createLogger("mongoTransactionHelper");

const TX_UNSUPPORTED_REGEX =
    /Transaction numbers are only allowed on a replica set member or mongos|replica set|IllegalOperation|transactions are not supported|does not support transactions/i;

/**
 * Checks whether a Mongoose connection points to a MongoDB replica set or mongos
 * capable of multi-document ACID transactions. Caches the result per connection.
 */
const supportsReplicaSetTransactions = async (conn) => {
    if (!conn || typeof conn.startSession !== "function") return false;
    if (typeof conn._savorySupportsTransactions === "boolean") {
        return conn._savorySupportsTransactions;
    }

    const nativeDb = conn.db;
    if (!nativeDb || typeof nativeDb.admin !== "function") {
        conn._savorySupportsTransactions = false;
        return false;
    }

    try {
        const admin = nativeDb.admin();
        const hello =
            typeof admin.command === "function"
                ? await admin.command({ hello: 1 }).catch(() => admin.command({ isMaster: 1 }))
                : null;
        const supported = Boolean(hello && (hello.setName || hello.msg === "isdbgrid"));
        conn._savorySupportsTransactions = supported;
        return supported;
    } catch (err) {
        logger.debug("Topology check fell back to non-transactional mode", err?.message || err);
        conn._savorySupportsTransactions = false;
        return false;
    }
};

/**
 * Executes `workFn(session)` inside a MongoDB ACID transaction when connected to a
 * replica set / Atlas cluster, or runs `workFn(null)` seamlessly on standalone local dev DBs.
 *
 * Options:
 * - `shouldRollback(result)`: optional predicate returning true to abort the transaction
 *   without throwing (e.g., when a step returns `{ errorStatus: 400 }`).
 */
const withMongoTransactionIfReplicaSet = async (
    conn,
    workFn,
    { shouldRollback = null } = {}
) => {
    if (typeof workFn !== "function") {
        throw new TypeError("withMongoTransactionIfReplicaSet requires a workFn callback");
    }

    const canTransact = await supportsReplicaSetTransactions(conn);
    if (!canTransact) {
        return workFn(null);
    }

    let session;
    try {
        session = await conn.startSession();
    } catch (startErr) {
        if (TX_UNSUPPORTED_REGEX.test(String(startErr?.message || ""))) {
            conn._savorySupportsTransactions = false;
            return workFn(null);
        }
        throw startErr;
    }

    try {
        session.startTransaction();
        const result = await workFn(session);

        if (typeof shouldRollback === "function" && shouldRollback(result)) {
            await session.abortTransaction().catch(() => {});
            return result;
        }

        await session.commitTransaction();
        return result;
    } catch (txErr) {
        await session.abortTransaction().catch(() => {});

        if (TX_UNSUPPORTED_REGEX.test(String(txErr?.message || ""))) {
            logger.warn("MongoDB topology does not support transactions; running fallback path.");
            conn._savorySupportsTransactions = false;
            return workFn(null);
        }
        throw txErr;
    } finally {
        await session.endSession().catch(() => {});
    }
};

module.exports = {
    supportsReplicaSetTransactions,
    withMongoTransactionIfReplicaSet,
};
