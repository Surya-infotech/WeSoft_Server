const mongoose = require("mongoose");
require("dotenv").config();
const { MONGO_CONNECTION_OPTIONS, attachConnectionListeners, attachModelIdempotencyGuard } = require("./mongoConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("AdminDB");

let adminDBConnection = null;

const connectAdminDB = async () => {
    if (!adminDBConnection || adminDBConnection.readyState === 0 || adminDBConnection.readyState === 3) {
        try {
            adminDBConnection = await mongoose.createConnection(process.env.ADMIN_DB_URL, MONGO_CONNECTION_OPTIONS).asPromise();
            attachModelIdempotencyGuard(adminDBConnection);
            attachConnectionListeners(adminDBConnection, "AdminDB");
            logger.info("✅ Admin Database (AdminDB) Connected");
        } catch (error) {
            adminDBConnection = null;
            logger.error("❌ Admin Database Connection Failed", error);
            throw error;
        }
    }
    return adminDBConnection;
};

const getAdminDBConnection = () => adminDBConnection;

module.exports = { connectAdminDB, getAdminDBConnection };