const mongoose = require("mongoose");
require("dotenv").config();

let adminDBConnection = null;

const connectAdminDB = async () => {
    if (!adminDBConnection || adminDBConnection.readyState !== 1) {
        try {
            adminDBConnection = await mongoose.createConnection(process.env.ADMIN_DB_URL, {});
            console.log("✅ Admin Database (AdminDB) Connected");
        } catch (error) {
            console.log("❌ Admin Database Connection Failed:", error);
        }
    }
    return adminDBConnection;
};

const getAdminDBConnection = () => adminDBConnection;

module.exports = { connectAdminDB, getAdminDBConnection };