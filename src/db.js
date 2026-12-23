const dns = require("dns");
const { connectAdminDB } = require("./adminDB");
const { connectEmployeeDB } = require("./employeeDB");
const { connectCustomerDB } = require("./customerDB");
const { createLogger } = require("../utils/logger");

const logger = createLogger("db");

// Force Node.js to use Google & Cloudflare DNS for SRV record lookups
dns.setServers(["8.8.8.4", "1.1.1.1", "8.8.8.8"]);

const connectDBs = async () => {
    try {
        const [mainDB, employeeDB, customerDB] = await Promise.all([
            connectAdminDB(),
            connectEmployeeDB(),
            connectCustomerDB(),
        ]);

        logger.info("✅ Shared Database Pools Connected (AdminDB, EmployeeDB, CustomerDB)");
        return { mainDB, employeeDB, customerDB };
    } catch (error) {
        logger.error("❌ Database Connection Failed", error);
        process.exit(1);
    }
};

module.exports = connectDBs;