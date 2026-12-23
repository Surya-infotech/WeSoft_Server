const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema({
    recipientType: {
        type: String,
        enum: ["Owner", "Admin", "Customer", "Employee", "All"],
        required: true,
        index: true,
    },
    recipientId: {
        type: String, // String representation of owner._id, admin._id, customer._id, employee._id, "admin", or "all"
        required: true,
        index: true,
    },
    title: {
        type: String,
        required: true,
    },
    body: {
        type: String,
        required: true,
    },
    type: {
        type: String,
        default: "GENERAL", // e.g. "SUBSCRIPTION", "ORDER", "SYSTEM", "GENERAL"
        index: true,
    },
    icon: {
        type: String,
        default: "",
    },
    url: {
        type: String,
        default: "",
    },
    data: {
        type: Object,
        default: {},
    },
    isRead: {
        type: Boolean,
        default: false,
        index: true,
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
        index: true,
    },
});

const { getAdminDBConnection } = require("../../../src/adminDB");
const { MONGO_CONNECTION_OPTIONS } = require("../../../src/mongoConfig");

let fallbackAdminConn = null;
const getAdminConn = () => {
    const shared = getAdminDBConnection();
    if (shared && shared.readyState !== 0 && shared.readyState !== 3) {
        return shared;
    }
    if (!fallbackAdminConn || fallbackAdminConn.readyState === 0 || fallbackAdminConn.readyState === 3) {
        fallbackAdminConn = mongoose.createConnection(process.env.ADMIN_DB_URL, MONGO_CONNECTION_OPTIONS);
    }
    return fallbackAdminConn;
};

const Notification = (db) => {
    const adminDb = (db && typeof db.model === "function") ? db : getAdminConn();
    if (adminDb.models && adminDb.models["Notification"]) {
        return adminDb.models["Notification"];
    }
    return adminDb.model("Notification", notificationSchema);
};

module.exports = Notification;