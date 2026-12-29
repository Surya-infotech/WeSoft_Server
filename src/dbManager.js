const mongoose = require("mongoose");
require("dotenv").config();
const {
    TENANT_MONGO_CONNECTION_OPTIONS,
    attachConnectionListeners,
    attachModelIdempotencyGuard,
} = require("./mongoConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("dbManager");

const MAX_TENANT_CONNECTIONS = Math.max(10, Number(process.env.MAX_TENANT_CONNECTIONS));
const connections = new Map();
const pendingConnections = new Map();

const evictLeastRecentlyUsedConnection = (excludeDbName) => {
    while (connections.size >= MAX_TENANT_CONNECTIONS) {
        let lruKey = null;
        let oldestAccess = Infinity;
        for (const [key, entry] of connections.entries()) {
            if (key === excludeDbName) continue;
            if (entry.lastUsedAt < oldestAccess) {
                oldestAccess = entry.lastUsedAt;
                lruKey = key;
            }
        }
        if (!lruKey) break;
        const evicted = connections.get(lruKey);
        connections.delete(lruKey);
        if (evicted?.conn && typeof evicted.conn.close === "function") {
            evicted.conn.close().catch(() => {});
        }
    }
};

const buildTenantConnectionUrl = (baseUri, dbName) => {
    const cleanBase = String(baseUri || "").trim();
    const [baseWithoutQuery, rawQuery = ""] = cleanBase.split("?");
    const normalizedBase = baseWithoutQuery.endsWith("/") ? baseWithoutQuery : `${baseWithoutQuery}/`;
    const params = new URLSearchParams(rawQuery);
    if (!params.has("retryWrites")) params.set("retryWrites", "true");
    if (!params.has("w")) params.set("w", "majority");
    if (!cleanBase.startsWith("mongodb+srv://") && !params.has("authSource")) {
        params.set("authSource", "admin");
    }
    return `${normalizedBase}${dbName}?${params.toString()}`;
};

const getDatabaseConnection = async (dbName) => {
    if (!dbName) throw new Error("Database name is missing!");

    const existing = connections.get(dbName);
    if (existing?.conn && (existing.conn.readyState === 1 || existing.conn.readyState === 2)) {
        existing.lastUsedAt = Date.now();
        return existing.conn;
    }

    if (pendingConnections.has(dbName)) {
        return pendingConnections.get(dbName);
    }

    const connectPromise = (async () => {
        try {
            const MONGODB_CONNECTION_STRING = process.env.MONGODB_CONNECTION_STRING;
            if (!MONGODB_CONNECTION_STRING) {
                throw new Error("MONGODB_CONNECTION_STRING environment variable is not set. Please add it to your .env file.");
            }

            evictLeastRecentlyUsedConnection(dbName);

            const connectionUrl = buildTenantConnectionUrl(MONGODB_CONNECTION_STRING, dbName);
            const newConnection = await mongoose.createConnection(connectionUrl, TENANT_MONGO_CONNECTION_OPTIONS).asPromise();

            attachModelIdempotencyGuard(newConnection);
            attachConnectionListeners(newConnection, dbName);
            newConnection.on("connected", () => logger.debug(`Connected to DB: ${dbName}`));
            newConnection.on("disconnected", () => logger.debug(`Disconnected from DB: ${dbName}`));

            connections.set(dbName, { conn: newConnection, lastUsedAt: Date.now() });
            return newConnection;
        } catch (error) {
            connections.delete(dbName);
            logger.error(`Error connecting to DB ${dbName}`, error?.message || error);
            throw error;
        } finally {
            pendingConnections.delete(dbName);
        }
    })();

    pendingConnections.set(dbName, connectPromise);
    return connectPromise;
};

module.exports = { getDatabaseConnection, buildTenantConnectionUrl };