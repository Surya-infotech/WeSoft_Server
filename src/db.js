const mongoose = require("mongoose");
const dns = require("dns");

// Force Node.js to use Google & Cloudflare DNS for SRV record lookups
dns.setServers(["8.8.8.8", "8.8.4.4", "1.1.1.1"]);

const connectDBs = async () => {
    try {
        const mainDB = await mongoose.createConnection(process.env.ADMIN_DB_URL, {});
        const employeeDB = await mongoose.createConnection(process.env.MONGODB_EMPLOYEE_URI, {});
        const customerDB = await mongoose.createConnection(process.env.MONGODB_CUSTOMER_URI, {});

        console.log("✅ Main Database (SavoryOps) Connected");
        console.log("✅ Employee Database (EmployeeDB) Connected");
        console.log("✅ Customer Database (CustomerDB) Connected");

        return { mainDB, employeeDB, customerDB };
    } catch (error) {
        console.log("❌ Database Connection Failed:", error);
        process.exit(1);
    }
};

module.exports = connectDBs;