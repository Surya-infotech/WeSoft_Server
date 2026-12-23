const mongoose = require("mongoose");
require("dotenv").config();
const { MONGO_CONNECTION_OPTIONS, attachConnectionListeners, attachModelIdempotencyGuard } = require("./mongoConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("CustomerDB");

let customerDBConnection = null;

const connectCustomerDB = async () => {
    if (!customerDBConnection || customerDBConnection.readyState === 0 || customerDBConnection.readyState === 3) {
        try {
            customerDBConnection = await mongoose.createConnection(process.env.MONGODB_CUSTOMER_URI, MONGO_CONNECTION_OPTIONS).asPromise();
            attachModelIdempotencyGuard(customerDBConnection);
            attachConnectionListeners(customerDBConnection, "CustomerDB");
            logger.info("✅ Customer Database (CustomerDB) Connected");
        } catch (error) {
            customerDBConnection = null;
            logger.error("❌ Customer Database Connection Failed", error);
            throw error;
        }
    }
    return customerDBConnection;
};

const getCustomerDBConnection = () => customerDBConnection;

module.exports = { connectCustomerDB, getCustomerDBConnection };