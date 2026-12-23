const mongoose = require("mongoose");
require("dotenv").config();
const { MONGO_CONNECTION_OPTIONS, attachConnectionListeners, attachModelIdempotencyGuard } = require("./mongoConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("EmployeeDB");

let employeeDBConnection = null;

const connectEmployeeDB = async () => {
    if (!employeeDBConnection || employeeDBConnection.readyState === 0 || employeeDBConnection.readyState === 3) {
        try {
            employeeDBConnection = await mongoose.createConnection(process.env.MONGODB_EMPLOYEE_URI, MONGO_CONNECTION_OPTIONS).asPromise();
            attachModelIdempotencyGuard(employeeDBConnection);
            attachConnectionListeners(employeeDBConnection, "EmployeeDB");
            logger.info("✅ Employee Database (EmployeeDB) Connected");
        } catch (error) {
            employeeDBConnection = null;
            logger.error("❌ Employee Database Connection Failed", error);
            throw error;
        }
    }
    return employeeDBConnection;
};

const getEmployeeDBConnection = () => employeeDBConnection;

module.exports = { connectEmployeeDB, getEmployeeDBConnection };