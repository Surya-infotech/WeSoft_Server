"use strict";

const { createLogger } = require("../utils/logger");

const logger = createLogger("mongoConfig");

/**
 * Shared Mongoose connection options tailored for MongoDB Atlas behind Windows/NAT/firewall
 * idle timeouts. `minPoolSize: 0` + `maxIdleTimeMS: 45000` cleanly retires idle sockets
 * before NAT or Atlas drops them (`write ECONNRESET`).
 */
const SHARED_MONGO_POOL_BASE = {
    minPoolSize: 0,
    maxIdleTimeMS: 45000,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    connectTimeoutMS: 15000,
    heartbeatFrequencyMS: 10000,
    retryReads: true,
    retryWrites: true,
};

const MONGO_CONNECTION_OPTIONS = Object.freeze({
    ...SHARED_MONGO_POOL_BASE,
    maxPoolSize: Math.max(10, Number(process.env.MONGO_MAX_POOL_SIZE)),
});

const TENANT_MONGO_CONNECTION_OPTIONS = Object.freeze({
    ...SHARED_MONGO_POOL_BASE,
    maxPoolSize: Math.max(4, Number(process.env.TENANT_MAX_POOL_SIZE)),
});

const TRANSIENT_NETWORK_REGEX =
    /ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|socket|connection closed|timed out|topology/i;

const isTransientMongoNetworkError = (err) => {
    if (!err) return false;
    const code = String(err.code || "");
    const name = String(err.name || "");
    const msg = String(err.message || err || "");
    if (
        name === "MongoNetworkError" ||
        name === "MongoNetworkTimeoutError" ||
        name === "MongoServerSelectionError"
    ) {
        return true;
    }
    return TRANSIENT_NETWORK_REGEX.test(`${code} ${name} ${msg}`);
};

/**
 * Retries a Mongo operation when a pooled socket encounters a transient `ECONNRESET`
 * or sleep/wake network hiccup so a fresh socket can serve the query cleanly.
 */
const withTransientMongoRetry = async (fn, { retries = 2, delayMs = 750 } = {}) => {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err;
            if (attempt >= retries || !isTransientMongoNetworkError(err)) {
                throw err;
            }
            const waitMs = delayMs * (attempt + 1);
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
    }
    throw lastErr;
};

const attachConnectionListeners = (conn, label) => {
    if (!conn || conn._wesoftListenersAttached) return conn;
    conn._wesoftListenersAttached = true;

    conn.on("error", (err) => {
        logger.error(`MongoDB Error (${label})`, err?.message || err);
    });
    return conn;
};

/**
 * Ensures repeated `conn.model(name, schema)` calls return the existing compiled model
 * instead of throwing `OverwriteModelError` across shared pooled connections.
 */
const attachModelIdempotencyGuard = (conn) => {
    if (!conn || conn._wesoftModelGuardAttached || typeof conn.model !== "function") {
        return conn;
    }
    conn._wesoftModelGuardAttached = true;
    const origModel = conn.model.bind(conn);
    conn.model = function (name, schema, collection) {
        if (this.models && this.models[name]) {
            return this.models[name];
        }
        return origModel(name, schema, collection);
    };
    return conn;
};

module.exports = {
    MONGO_CONNECTION_OPTIONS,
    TENANT_MONGO_CONNECTION_OPTIONS,
    withTransientMongoRetry,
    attachConnectionListeners,
    attachModelIdempotencyGuard,
};
