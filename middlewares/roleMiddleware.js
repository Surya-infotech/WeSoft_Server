const { connectAdminDB } = require("../src/adminDB");
const { connectEmployeeDB } = require("../src/employeeDB");
const { connectCustomerDB } = require("../src/customerDB");
const { getPublicErrorPayload } = require("./securityMiddleware");
const { createLogger } = require("../utils/logger");

const logger = createLogger("roleMiddleware");

const DB_CONNECTORS = {
    admin: connectAdminDB,
    employee: connectEmployeeDB,
    customer: connectCustomerDB,
};

const connectToDB = async (userRole) => {
    const connector = DB_CONNECTORS[userRole];
    if (!connector) {
        throw new Error("Invalid database role");
    }
    return connector();
};

const roleMiddleware = async (req, res, next) => {
    try {
        const userRole = req.headers["x-user"];

        if (!userRole || !DB_CONNECTORS[userRole]) return res.status(403).json({ message: "Invalid or missing x-user header" });

        req.db = await connectToDB(userRole);
        req.userRole = userRole;

        next();
    } catch (error) {
        logger.error("Database connection error", error);
        return res.status(500).json(getPublicErrorPayload(error, "Database connection failed"));
    }
};

module.exports = roleMiddleware;