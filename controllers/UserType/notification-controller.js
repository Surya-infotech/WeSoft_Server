"use strict";

const mongoose = require("mongoose");
const Notification = require("../../models/AdminPanel/System/notification-model");
const MiscSetting = require("../../models/AdminPanel/System/Setting/miscsetting-model");
const MiscSetting_Owner = require("../../models/Owner/System/Setting/miscsetting-model");
const DateTime_Customer = require("../../models/Customer/Setting/datetime-model");
const DateTime_Employee = require("../../models/Employee/Setting/datetime-model");
const { getDatabaseConnection } = require("../../src/dbManager");
const {
    resolveAdminConnection,
    resolveCustomerConnection,
    resolveEmployeeConnection,
} = require("../../utils/dbConnectionResolvers");
const moment = require("moment-timezone");
const { getPublicErrorPayload } = require("../../middlewares/securityMiddleware");

const normalizeMomentFormat = (fmt) => {
    if (!fmt || typeof fmt !== "string") return "";
    return fmt
        .replace(/yyyy/g, "YYYY")
        .replace(/yy/g, "YY")
        .replace(/dd/g, "DD")
        .replace(/d/g, "D");
};

/**
 * Resolve date format, time format, and time zone from database Misc Setting.
 */
const resolveDateTimeSettings = async (req) => {
    let dateFormat = "DD/MM/YYYY";
    let timeFormat = "hh:mm A";
    let timeZone = "Asia/Kolkata";

    try {
        if (req.userType === "Owner" || req.user?.ownerid != null || (!req.userType && req.user?.dbName)) {
            let dbName = req.user?.dbName;
            let ownerid = req.user?.ownerid;

            if (!dbName && (req.user?._id || ownerid != null)) {
                const adminDb = req.db || req.app?.locals?.mainDB;
                if (adminDb) {
                    const OwnerModel = require("../../models/UserType/owner-model")(adminDb);
                    const ownerDoc = await OwnerModel.findOne(
                        req.user?._id ? { _id: req.user._id } : { ownerid: Number(ownerid) }
                    ).lean();
                    if (ownerDoc) {
                        dbName = ownerDoc.dbName;
                        ownerid = ownerDoc.ownerid;
                    }
                }
            }

            if (dbName) {
                const ownerDbConnection = await getDatabaseConnection(dbName);
                const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting_Owner);
                const ownerMisc = (await MiscSettingModel.findOne({ ownerid }).lean()) || (await MiscSettingModel.findOne().lean());
                if (ownerMisc) {
                    if (ownerMisc.dateFormat || ownerMisc.dateformat) dateFormat = ownerMisc.dateFormat || ownerMisc.dateformat;
                    if (ownerMisc.timeFormat || ownerMisc.timeformat) timeFormat = ownerMisc.timeFormat || ownerMisc.timeformat;
                    if (ownerMisc.timeZone || ownerMisc.timezone) timeZone = ownerMisc.timeZone || ownerMisc.timezone;
                }
            }
        } else if (req.userType === "Manager") {
            let dbName = req.user?.dbName;
            let ownerid = req.user?.ownerid;
            if (!dbName && ownerid != null) {
                const adminDb = req.db || req.app?.locals?.mainDB;
                if (adminDb) {
                    const OwnerModel = require("../../models/UserType/owner-model")(adminDb);
                    const ownerDoc = await OwnerModel.findOne({ ownerid }).lean();
                    if (ownerDoc?.dbName) dbName = ownerDoc.dbName;
                }
            }
            if (dbName) {
                const ownerDbConnection = await getDatabaseConnection(dbName);
                const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting_Owner);
                const ownerMisc = (await MiscSettingModel.findOne({ ownerid }).lean()) || (await MiscSettingModel.findOne().lean());
                if (ownerMisc) {
                    if (ownerMisc.dateFormat || ownerMisc.dateformat) dateFormat = ownerMisc.dateFormat || ownerMisc.dateformat;
                    if (ownerMisc.timeFormat || ownerMisc.timeformat) timeFormat = ownerMisc.timeFormat || ownerMisc.timeformat;
                    if (ownerMisc.timeZone || ownerMisc.timezone) timeZone = ownerMisc.timeZone || ownerMisc.timezone;
                }
            }
        } else if (req.userType === "Admin" || (req.userRole === "admin" && !req.user?.ownerid)) {
            const adminDb = req.db || req.app?.locals?.mainDB;
            if (adminDb) {
                const MiscSettingModel = MiscSetting(adminDb);
                const adminMisc = await MiscSettingModel.findOne().lean();
                if (adminMisc) {
                    if (adminMisc.dateFormat || adminMisc.dateformat) dateFormat = adminMisc.dateFormat || adminMisc.dateformat;
                    if (adminMisc.timeFormat || adminMisc.timeformat) timeFormat = adminMisc.timeFormat || adminMisc.timeformat;
                    if (adminMisc.timeZone || adminMisc.timezone) timeZone = adminMisc.timeZone || adminMisc.timezone;
                }
            }
        } else if (req.userType === "Customer") {
            const custDb = await resolveCustomerConnection(req);
            if (req.user?.customerid != null && custDb) {
                const DateTimeModel = DateTime_Customer(custDb);
                const customerDt = await DateTimeModel.findOne({ customerid: req.user.customerid }).lean();
                if (customerDt) {
                    if (customerDt.dateformat) dateFormat = customerDt.dateformat;
                    if (customerDt.timeformat) timeFormat = customerDt.timeformat;
                    if (customerDt.timezone) timeZone = customerDt.timezone;
                }
            }
        } else if (req.userType === "Employee" || (req.userType === "Manager" && req.userRole === "employee")) {
            const empDb = await resolveEmployeeConnection(req);
            if (req.user?.employeeid != null && empDb) {
                const DateTimeModel = DateTime_Employee(empDb);
                const employeeDt = await DateTimeModel.findOne({ employeeid: req.user.employeeid }).lean();
                if (employeeDt) {
                    if (employeeDt.dateformat) dateFormat = employeeDt.dateformat;
                    if (employeeDt.timeformat) timeFormat = employeeDt.timeformat;
                    if (employeeDt.timezone) timeZone = employeeDt.timezone;
                }
            }
        }
    } catch (err) {
        console.warn("[NotificationController] Error resolving misc settings for datetime:", err.message);
    }

    return { dateFormat, timeFormat, timeZone };
};

/**
 * Build MongoDB query filter matching notifications belonging to the authenticated user.
 * Returns null if the userType or recipient identity is not authorized.
 */
const buildNotificationRecipientFilter = (req) => {
    if (req.userType === "Owner") {
        const ownerIdStr = req.user?._id ? req.user._id.toString() : "";
        const ownerNumId = req.user?.ownerid != null ? String(req.user.ownerid) : "";
        const recipientIds = [ownerIdStr, ownerNumId].filter(Boolean);
        if (recipientIds.length === 0) return null;

        return {
            $or: [
                { recipientType: "Owner", recipientId: { $in: recipientIds } },
                { recipientType: "All" },
            ],
        };
    }

    if (req.userType === "Admin" || req.userRole === "admin" || req.headers?.["x-user"] === "admin") {
        return {
            $or: [
                { recipientType: "Admin" },
                { recipientType: "All" },
            ],
        };
    }

    if (req.userType === "Customer") {
        const customerIdStr = req.user?._id ? req.user._id.toString() : "";
        const customerNumId = req.user?.customerid != null ? String(req.user.customerid) : "";
        const recipientIds = [customerIdStr, customerNumId].filter(Boolean);
        if (recipientIds.length === 0) return null;

        const baseFilter = {
            $or: [
                { recipientType: "Customer", recipientId: { $in: recipientIds } },
                { recipientType: "All" },
            ],
        };

        const subdomainHeader = typeof req.headers?.["x-subdomain"] === "string"
            ? req.headers["x-subdomain"].trim().toLowerCase()
            : "";

        if (subdomainHeader) {
            return {
                $and: [
                    baseFilter,
                    {
                        $or: [
                            { "data.subdomain": subdomainHeader },
                            { "data.subdomain": { $exists: false } },
                            { "data.subdomain": "" },
                        ],
                    },
                ],
            };
        }

        return baseFilter;
    }

    if (req.userType === "Employee" || (req.userType === "Manager" && req.userRole === "employee")) {
        const employeeIdStr = req.user?._id ? req.user._id.toString() : "";
        const employeeNumId = req.user?.employeeid != null ? String(req.user.employeeid) : "";
        const employeeCode = req.user?.empid ? String(req.user.empid) : "";
        const recipientIds = [...new Set([employeeIdStr, employeeNumId, employeeCode].filter(Boolean))];
        if (recipientIds.length === 0) return null;

        return {
            $or: [
                { recipientType: "Employee", recipientId: { $in: recipientIds } },
                { recipientType: "All" },
            ],
        };
    }

    return null;
};

const isEmployeeNotificationRequest = (req) =>
    req.userType === "Employee" || (req.userType === "Manager" && req.userRole === "employee");

const buildEmployeeLegacyFilter = (req) => {
    if (!isEmployeeNotificationRequest(req)) return null;
    const employeeIdStr = req.user?._id ? req.user._id.toString() : "";
    const employeeNumId = req.user?.employeeid != null ? String(req.user.employeeid) : "";
    const employeeCode = req.user?.empid ? String(req.user.empid) : "";
    const recipientIds = [...new Set([employeeIdStr, employeeNumId, employeeCode].filter(Boolean))];
    if (recipientIds.length === 0) return null;

    return {
        recipientType: "Employee",
        recipientId: { $in: recipientIds },
    };
};

const resolveNotificationPrimaryDb = async (req) => {
    if (req.userType === "Customer") {
        return resolveCustomerConnection(req);
    }
    if (isEmployeeNotificationRequest(req)) {
        return resolveEmployeeConnection(req);
    }
    return (await resolveAdminConnection(req)) || req.db;
};

const getLegacyEmployeeMainDb = (req) => {
    if (!isEmployeeNotificationRequest(req)) return null;
    const mainDB = req.app?.locals?.mainDB;
    if (!mainDB || mainDB === req.db || typeof mainDB.model !== "function") return null;
    return mainDB;
};

/**
 * Format a single notification record with resolved datetime and timezone settings.
 */
const formatNotificationRecord = (item, dateFormat, timeFormat, timeZone) => {
    let createdAtFormatted = "";
    let dateFormatted = "";
    let timeFormatted = "";

    const raw = item.createdAtRaw || item.createdAt;
    if (raw) {
        const m = moment(raw);
        if (m.isValid()) {
            const targetTz = timeZone && moment.tz.zone(timeZone) ? timeZone : "Asia/Kolkata";
            const tzMoment = m.tz(targetTz);
            const normDateFormat = normalizeMomentFormat(dateFormat) || "DD/MM/YYYY";
            const normTimeFormat = timeFormat || "hh:mm A";
            createdAtFormatted = tzMoment.format(`${normDateFormat} ${normTimeFormat}`);
            dateFormatted = tzMoment.format(normDateFormat);
            timeFormatted = tzMoment.format(normTimeFormat);
        }
    }

    return {
        ...item,
        createdAtRaw: raw,
        createdAtFormatted: createdAtFormatted || item.createdAtFormatted || item.createdAt,
        createdAt: createdAtFormatted || item.createdAt,
        dateFormatted: dateFormatted || item.dateFormatted,
        timeFormatted: timeFormatted || item.timeFormatted,
        timeZone: timeZone || "Asia/Kolkata",
    };
};

/**
 * Get all notifications for the authenticated user (Owner, Admin, Customer, or Employee).
 */
const getNotifications = async (req, res) => {
    try {
        const filter = buildNotificationRecipientFilter(req);
        if (!filter) {
            return res.status(403).json({ success: false, message: "Unauthorized user type for notifications" });
        }

        const primaryDb = await resolveNotificationPrimaryDb(req);
        const NotificationModel = Notification(primaryDb || req.db);
        const legacyDb = getLegacyEmployeeMainDb(req);
        const legacyFilter = legacyDb ? buildEmployeeLegacyFilter(req) : null;

        let activeFilter = { ...filter };
        if (req.query.search) {
            const rawSearch = String(req.query.search).trim();
            if (rawSearch) {
                const escaped = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const searchRegex = new RegExp(escaped, 'i');
                const searchOr = [
                    { title: searchRegex },
                    { body: searchRegex },
                    { message: searchRegex },
                    { type: searchRegex }
                ];
                if (activeFilter.$or) {
                    activeFilter = { $and: [{ ...activeFilter }, { $or: searchOr }] };
                } else {
                    activeFilter.$or = searchOr;
                }
            }
        }

        const isPaginatedRequest = req.query.page !== undefined || req.query.search !== undefined || req.query.sortBy !== undefined;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || (isPaginatedRequest ? 10 : 50)));

        let sortObj = { createdAt: -1 };
        if (req.query.sortBy) {
            const sortBy = String(req.query.sortBy).trim();
            const order = req.query.order === 'asc' ? 1 : -1;
            sortObj = { [sortBy]: order };
        }

        const totalRecords = await NotificationModel.countDocuments(activeFilter);
        const totalPages = Math.ceil(totalRecords / limit) || 1;

        const [primaryDocs, primaryUnreadCount, dtSettings, legacyData] = await Promise.all([
            NotificationModel.find(activeFilter)
                .sort(sortObj)
                .skip(isPaginatedRequest ? (page - 1) * limit : 0)
                .limit(limit)
                .lean(),
            legacyDb && legacyFilter
                ? NotificationModel.find({ ...activeFilter, isRead: false }).select("_id").lean()
                : NotificationModel.countDocuments({
                    ...activeFilter,
                    isRead: false,
                }),
            resolveDateTimeSettings(req),
            (async () => {
                if (!legacyDb || !legacyFilter) return null;
                const LegacyModel = Notification(legacyDb);
                const [docs, unreadDocs] = await Promise.all([
                    LegacyModel.find(legacyFilter).sort(sortObj).limit(limit).lean(),
                    LegacyModel.find({ ...legacyFilter, isRead: false }).select("_id").lean(),
                ]);
                return { docs, unreadDocs };
            })(),
        ]);

        let notifications = primaryDocs;
        let unreadCount = typeof primaryUnreadCount === "number" ? primaryUnreadCount : 0;

        if (legacyData) {
            const seenIds = new Set();
            const merged = [];
            for (const doc of [...primaryDocs, ...legacyData.docs]) {
                const key = doc?._id ? String(doc._id) : "";
                if (!key || seenIds.has(key)) continue;
                seenIds.add(key);
                merged.push(doc);
            }
            merged.sort((a, b) => {
                const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
                const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
                return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
            });
            notifications = merged.slice(0, limit);

            const unreadIdSet = new Set();
            for (const doc of [...(Array.isArray(primaryUnreadCount) ? primaryUnreadCount : []), ...legacyData.unreadDocs]) {
                if (doc?._id) unreadIdSet.add(String(doc._id));
            }
            unreadCount = unreadIdSet.size;
        }

        const formattedNotifications = notifications.map((n) =>
            formatNotificationRecord(n, dtSettings.dateFormat, dtSettings.timeFormat, dtSettings.timeZone)
        );

        return res.status(200).json({
            success: true,
            notifications: formattedNotifications,
            unreadCount,
            totalRecords: isPaginatedRequest ? totalRecords : undefined,
            totalPages: isPaginatedRequest ? totalPages : undefined,
            currentPage: isPaginatedRequest ? page : undefined,
            pageSize: isPaginatedRequest ? limit : undefined,
            dateFormat: dtSettings.dateFormat,
            timeFormat: dtSettings.timeFormat,
            timeZone: dtSettings.timeZone,
        });
    } catch (error) {
        console.error("[NotificationController] Error getting notifications:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error") });
    }
};

/**
 * Mark a single notification as read.
 */
const markAsRead = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) return res.status(400).json({ success: false, message: "Notification ID is required" });
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: "Invalid notification ID" });
        }

        const recipientFilter = buildNotificationRecipientFilter(req);
        if (!recipientFilter) {
            return res.status(403).json({ success: false, message: "Unauthorized user type" });
        }

        const primaryDb = await resolveNotificationPrimaryDb(req);
        const NotificationModel = Notification(primaryDb || req.db);
        let updated = await NotificationModel.findOneAndUpdate(
            { _id: id, ...recipientFilter },
            { $set: { isRead: true } },
            { new: true }
        ).lean();

        const legacyDb = getLegacyEmployeeMainDb(req);
        const legacyFilter = legacyDb ? buildEmployeeLegacyFilter(req) : null;
        if (!updated && legacyDb && legacyFilter) {
            const LegacyModel = Notification(legacyDb);
            updated = await LegacyModel.findOneAndUpdate(
                { _id: id, ...legacyFilter },
                { $set: { isRead: true } },
                { new: true }
            ).lean();
        }

        if (!updated) {
            return res.status(404).json({ success: false, message: "Notification not found" });
        }

        const dtSettings = await resolveDateTimeSettings(req);
        const formattedNotification = formatNotificationRecord(
            updated,
            dtSettings.dateFormat,
            dtSettings.timeFormat,
            dtSettings.timeZone
        );

        return res.status(200).json({ success: true, notification: formattedNotification });
    } catch (error) {
        console.error("[NotificationController] Error marking as read:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error") });
    }
};

/**
 * Delete a single notification.
 */
const deleteNotification = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) return res.status(400).json({ success: false, message: "Notification ID is required" });
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: "Invalid notification ID" });
        }

        const recipientFilter = buildNotificationRecipientFilter(req);
        if (!recipientFilter) {
            return res.status(403).json({ success: false, message: "Unauthorized user type" });
        }

        const primaryDb = await resolveNotificationPrimaryDb(req);
        const NotificationModel = Notification(primaryDb || req.db);
        const legacyDb = getLegacyEmployeeMainDb(req);
        const legacyFilter = legacyDb ? buildEmployeeLegacyFilter(req) : null;

        await Promise.all([
            NotificationModel.findOneAndDelete({ _id: id, ...recipientFilter }),
            legacyDb && legacyFilter
                ? Notification(legacyDb).findOneAndDelete({ _id: id, ...legacyFilter })
                : Promise.resolve(null),
        ]);

        return res.status(200).json({ success: true, message: "Notification deleted" });
    } catch (error) {
        console.error("[NotificationController] Error deleting notification:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error") });
    }
};

/**
 * Clear all notifications for the current user.
 */
const clearAll = async (req, res) => {
    try {
        const filter = buildNotificationRecipientFilter(req);
        if (!filter) {
            return res.status(403).json({ success: false, message: "Unauthorized user type" });
        }

        const primaryDb = await resolveNotificationPrimaryDb(req);
        const NotificationModel = Notification(primaryDb || req.db);
        const legacyDb = getLegacyEmployeeMainDb(req);
        const legacyFilter = legacyDb ? buildEmployeeLegacyFilter(req) : null;

        const [result, legacyResult] = await Promise.all([
            NotificationModel.deleteMany(filter),
            legacyDb && legacyFilter
                ? Notification(legacyDb).deleteMany(legacyFilter)
                : Promise.resolve({ deletedCount: 0 }),
        ]);

        return res.status(200).json({
            success: true,
            message: "Notifications cleared",
            deletedCount: (result?.deletedCount || 0) + (legacyResult?.deletedCount || 0),
        });
    } catch (error) {
        console.error("[NotificationController] Error clearing notifications:", error);
        return res.status(500).json({ success: false, ...getPublicErrorPayload(error, "Server error") });
    }
};

module.exports = {
    getNotifications,
    markAsRead,
    deleteNotification,
    clearAll,
};