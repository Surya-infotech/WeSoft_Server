const mongoose = require("mongoose");

const dbConnections = {
    admin: process.env.ADMIN_DB_URL,
    employee: process.env.MONGODB_EMPLOYEE_URI,
    customer: process.env.MONGODB_CUSTOMER_URI,
};

const activeConnections = {};

const connectToDB = async (userRole) => {
    if (!activeConnections[userRole]) {
        activeConnections[userRole] = mongoose.createConnection(dbConnections[userRole], {});

        activeConnections[userRole].on("connected", () => console.log(`${userRole} database connected.`));
        activeConnections[userRole].on("error", (err) =>console.log(`Error connecting to ${userRole} database:`, err));
    }
    return activeConnections[userRole];
};

const roleMiddleware = async (req, res, next) => {
    try {
        const userRole = req.headers["x-user"];

        if (!userRole || !dbConnections[userRole]) return res.status(403).json({ message: "Invalid or missing x-user header" });

        req.db = await connectToDB(userRole);
        req.userRole = userRole;

        next();
    } catch (error) {
       console.log("Database connection error:", error);
        return res.status(500).json({ message: "Database connection failed", error: error.message });
    }
};

module.exports = roleMiddleware;