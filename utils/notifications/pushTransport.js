"use strict";

// Filter out harmless upstream deprecation warning emitted by google-auth-library
// when invoked internally by firebase-admin SDK's cert() method.
const _origWarn = console.warn;
console.warn = function (...args) {
    if (typeof args[0] === "string" && args[0].includes("fromJSON") && args[0].includes("JWT constructor")) {
        return;
    }
    _origWarn.apply(console, args);
};

const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getMessaging } = require("firebase-admin/messaging");
const path = require("path");
const fs = require("fs");
const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");
const Admin = require("../../models/UserType/admin-model");
const Owner = require("../../models/UserType/owner-model");
const Customer = require("../../models/UserType/customer-model");
const Employee = require("../../models/UserType/employee-model");
const EmployeeOwnerSchema = require("../../models/Owner/HRMS/employee-model");
const CustomerOrderSchema = require("../../models/Customer/Order/order-model");
const CustomerTableReservation = require("../../models/Customer/Profile/tablereservation-model");
const BranchHoursSchema = require("../../models/Owner/Main/branchours-model");
const BusinessSchema = require("../../models/Owner/Main/business-model");
const Notification = require("../../models/AdminPanel/System/notification-model");
const { getDatabaseConnection } = require("../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../src/customerDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../src/employeeDB");
const { formatCurrencyAmount } = require("../signupEmailService");
const {
    notifyCustomerOnWhatsAppOrderCompleted,
    notifyCustomerOnWhatsAppOrderDelivered,
    notifyCustomerOnWhatsAppOrderCancelled,
} = require("../whatsappNotificationService");

let firebaseApp = null;

/**
 * Attempt to initialize Firebase Admin SDK.
 * Checks for Service Account JSON file or environment variables.
 */
function initFirebaseAdmin() {
    const apps = getApps();
    if (apps.length > 0) {
        firebaseApp = apps[0];
        return firebaseApp;
    }

    try {
        let credential = null;

        // 1. Check custom path from env
        if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
            const customPath = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH);
            if (fs.existsSync(customPath)) {
                credential = cert(require(customPath));
            }
        }

        // 2. Check config/firebase-service-account.json
        if (!credential) {
            const configPath = path.join(__dirname, "..", "..", "config", "firebase-service-account.json");
            if (fs.existsSync(configPath)) {
                credential = cert(require(configPath));
            }
        }

        // 3. Check root firebase-service-account.json
        if (!credential) {
            const rootPath = path.join(__dirname, "..", "..", "firebase-service-account.json");
            if (fs.existsSync(rootPath)) {
                credential = cert(require(rootPath));
            }
        }

        // 4. Check FIREBASE_SERVICE_ACCOUNT_KEY env var (JSON string)
        if (!credential && process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
            try {
                const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
                credential = cert(parsed);
            } catch (err) {
                console.warn("[FCM] Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY JSON string:", err.message);
            }
        }

        // 5. Check individual env variables
        if (!credential && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
            credential = cert({
                projectId: process.env.FIREBASE_PROJECT_ID || "savoryops-notification",
                clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
                privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
            });
        }

        if (credential) {
            firebaseApp = initializeApp({
                credential,
                projectId: process.env.FIREBASE_PROJECT_ID || "savoryops-notification",
            });
            console.log("✅ Firebase Admin SDK initialized for FCM push notifications.");
            return firebaseApp;
        } else {
            console.warn(
                "[FCM] Firebase Service Account credentials not found. Web push notifications are currently inactive.\n" +
                "      To enable: Place 'firebase-service-account.json' into the config/ folder or set FIREBASE_SERVICE_ACCOUNT_PATH in .env."
            );
            return null;
        }
    } catch (error) {
        console.error("❌ Error initializing Firebase Admin SDK:", error.message || error);
        return null;
    }
}

// Auto-initialize on module load
initFirebaseAdmin();

/**
 * Send a web push notification to a list of FCM device registration tokens.
 *
 * @param {Object} options
 * @param {string[]} options.tokens - Array of FCM registration tokens
 * @param {string} options.title - Notification title
 * @param {string} options.body - Notification body text
 * @param {string} [options.icon] - Icon URL
 * @param {string} [options.url] - Click action URL
 * @param {Object} [options.data] - Custom data attributes
 */
function isExpoPushToken(token) {
    return typeof token === "string" && (token.startsWith("ExponentPushToken[") || token.startsWith("ExpoPushToken["));
}

async function sendExpoPushNotifications({ tokens = [], title, body, data = {} }) {
    if (!Array.isArray(tokens) || tokens.length === 0) {
        return { successCount: 0, failureCount: 0, staleTokens: [] };
    }

    const messages = tokens.map((to) => ({
        to,
        sound: "default",
        title,
        body,
        data,
    }));

    let successCount = 0;
    let failureCount = 0;
    const staleTokens = [];

    try {
        const response = await fetch("https://exp.host/--/api/v2/push/send", {
            method: "POST",
            headers: {
                "Accept": "application/json",
                "Accept-Encoding": "gzip, deflate",
                "Content-Type": "application/json",
            },
            body: JSON.stringify(messages),
        });
        const resJson = await response.json().catch(() => ({}));
        const tickets = Array.isArray(resJson?.data) ? resJson.data : [];

        tokens.forEach((tok, idx) => {
            const ticket = tickets[idx];
            if (ticket?.status === "ok") {
                successCount += 1;
            } else {
                failureCount += 1;
                if (ticket?.details?.error === "DeviceNotRegistered") {
                    staleTokens.push(tok);
                }
            }
        });

        if (tickets.length === 0 && !response.ok) {
            failureCount = tokens.length;
        }
    } catch (err) {
        console.error("[ExpoPush] Error sending push notification:", err.message || err);
        failureCount = tokens.length;
    }

    return { successCount, failureCount, staleTokens };
}

async function sendWebPushNotification({ tokens = [], title, body, icon, url, data = {} }) {
    if (!tokens || tokens.length === 0) {
        return { success: false, reason: "No FCM tokens provided" };
    }

    // Deduplicate and filter tokens
    const uniqueTokens = [...new Set(tokens.filter(t => t && typeof t === "string" && t.trim()))];
    if (uniqueTokens.length === 0) {
        return { success: false, reason: "No valid tokens after filtering" };
    }

    const expoTokens = uniqueTokens.filter((t) => isExpoPushToken(t));
    const fcmTokens = uniqueTokens.filter((t) => !isExpoPushToken(t));

    const envDomainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
    const clickUrl = url || (envDomainName ? `https://${envDomainName}` : "");
    const notificationIcon = icon || DEFAULT_NOTIFICATION_ICON;

    // Build payload data (FCM requires all data values to be strings)
    const stringData = {};
    for (const [key, value] of Object.entries(data)) {
        stringData[key] = String(value);
    }
    stringData.url = clickUrl;
    const notificationTag = stringData.tag || stringData.type || "savoryops_notification";
    stringData.tag = notificationTag;

    let totalSuccess = 0;
    let totalFailure = 0;
    const staleTokens = [];

    if (fcmTokens.length > 0) {
        const app = firebaseApp || initFirebaseAdmin();
        if (!app) {
            if (expoTokens.length === 0) {
                return { success: false, reason: "Firebase Admin SDK not configured" };
            }
        } else {
            const message = {
                tokens: fcmTokens,
                notification: {
                    title,
                    body,
                },
                android: {
                    priority: "high",
                    notification: {
                        sound: "default",
                    },
                },
                webpush: {
                    notification: {
                        title,
                        body,
                        ...(notificationIcon ? { icon: notificationIcon, badge: notificationIcon } : {}),
                        tag: notificationTag,
                        requireInteraction: false,
                    },
                    ...(clickUrl ? { fcmOptions: { link: clickUrl } } : {}),
                },
                data: stringData,
            };

            try {
                const messaging = getMessaging(app);
                const response = await messaging.sendEachForMulticast(message);
                totalSuccess += response.successCount;
                totalFailure += response.failureCount;

                if (response.failureCount > 0) {
                    response.responses.forEach((resp, idx) => {
                        if (!resp.success) {
                            const errorCode = resp.error?.code;
                            console.warn(`[FCM] Token delivery failure: ${errorCode} - ${resp.error?.message}`);
                            if (
                                errorCode === "messaging/invalid-registration-token" ||
                                errorCode === "messaging/registration-token-not-registered"
                            ) {
                                staleTokens.push(fcmTokens[idx]);
                            }
                        }
                    });
                }
            } catch (err) {
                console.error("[FCM] Error sending multicast push notification:", err.message || err);
                if (expoTokens.length === 0) {
                    return { success: false, error: err.message };
                }
                totalFailure += fcmTokens.length;
            }
        }
    }

    if (expoTokens.length > 0) {
        const expoResult = await sendExpoPushNotifications({
            tokens: expoTokens,
            title,
            body,
            data: stringData,
        });
        totalSuccess += expoResult.successCount;
        totalFailure += expoResult.failureCount;
        staleTokens.push(...expoResult.staleTokens);
    }

    return {
        success: totalSuccess > 0 || totalFailure === 0,
        successCount: totalSuccess,
        failureCount: totalFailure,
        staleTokens,
    };
}

const envWebsiteDomainClean = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/\.$/, "");
const DEFAULT_NOTIFICATION_ICON = process.env.NOTIFICATION_ICON_URL || (envWebsiteDomainClean ? `https://${envWebsiteDomainClean}/public/logo.png` : "");

function buildAdminPanelUrl(relativePath = "") {
    const cleanRel = String(relativePath || "").startsWith("/") ? String(relativePath || "") : `/${relativePath}`;
    const base = (process.env.ADMIN_PANEL_URL || (process.env.WEBSITE_DOMAIN_NAME ? `https://adminpanel.${process.env.WEBSITE_DOMAIN_NAME.replace(/\.$/, "")}` : "")).replace(/\/$/, "");
    return base ? `${base}${cleanRel}` : cleanRel;
}

/**
 * Build the Owner Panel base URL for an owner (subdomain-aware).
 *
 * @param {Object} owner
 * @returns {string}
 */
function buildOwnerWorkspaceUrl(owner) {
    const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
    if (!domainName) return "";
    return owner?.subdomain
        ? `https://${owner.subdomain}.${domainName}`
        : `https://${domainName}`;
}

/**
 * Normalize branch/currency position values into formatCurrencyAmount format.
 *
 * @param {string} rawPosition
 * @returns {string}
 */
function normalizeCurrencyPosition(rawPosition) {
    if (!rawPosition) return "left";
    const normalized = String(rawPosition).trim().toLowerCase().replace(/_/g, "-");
    if (normalized === "before") return "left";
    if (normalized === "after") return "right";
    if (normalized === "leftspace" || normalized === "left space") return "left-space";
    if (normalized === "rightspace" || normalized === "right space") return "right-space";
    return normalized;
}

/**
 * Remove specific FCM token strings from an in-memory document and atomically in MongoDB.
 *
 * @param {Object} doc
 * @param {Object|null} Model
 * @param {string[]} tokensToRemove
 */
async function pruneFcmTokens(doc, Model, tokensToRemove) {
    if (!Array.isArray(tokensToRemove) || tokensToRemove.length === 0) return;

    let hadMatchingToken = true;
    if (Array.isArray(doc?.fcmTokens)) {
        const beforeCount = doc.fcmTokens.length;
        doc.fcmTokens = doc.fcmTokens.filter((t) => !tokensToRemove.includes(t?.token || t));
        hadMatchingToken = doc.fcmTokens.length !== beforeCount;
    }
    if (hadMatchingToken && doc?._id && Model) {
        await Model.updateOne(
            { _id: doc._id },
            { $pull: { fcmTokens: { token: { $in: tokensToRemove } } } }
        ).catch((cleanErr) => {
            console.warn("[FCM] Could not clean up stale/expired tokens:", cleanErr.message);
        });
    }
}

/**
 * Resolve active, unexpired FCM tokens for an Owner or Admin document and prune
 * expired/revoked tokens atomically from the database.
 *
 * @param {Object} params
 * @param {Object} params.doc - Owner or Admin document
 * @param {Object|null} params.Model - Mongoose model bound to the Admin DB
 * @param {boolean} [params.allowManagerAuthTokens=false] - Allow unexpired Manager JWTs in owner.fcmTokens
 * @param {boolean} [params.strictPerEntryAuth=true] - Require each entry's authToken to be active when present
 * @param {boolean} [params.allowNonExpiringTokens=false] - Treat valid JWTs without an exp claim (e.g. Employee App sessions) as active
 * @returns {Promise<string[]>}
 */
async function resolveActiveFcmTokens({
    doc,
    Model,
    allowManagerAuthTokens = false,
    strictPerEntryAuth = true,
    allowNonExpiringTokens = false,
}) {
    if (!doc) return [];

    const nowInSeconds = Math.floor(Date.now() / 1000);
    const activeSessionTokens = new Set();

    const isTokenActive = (decoded) => {
        if (!decoded) return false;
        if (decoded.exp) return decoded.exp > nowInSeconds;
        return Boolean(allowNonExpiringTokens);
    };

    for (const item of doc.tokens || []) {
        try {
            const decoded = jwt.decode(item.token);
            if (isTokenActive(decoded)) {
                activeSessionTokens.add(item.token);
            }
        } catch {
            // Ignore malformed JWT
        }
    }

    const hasActiveSession = activeSessionTokens.size > 0;
    const rawFcmTokens = Array.isArray(doc.fcmTokens) ? doc.fcmTokens : [];
    if (rawFcmTokens.length === 0) {
        return [];
    }

    const validTokens = [];
    const expiredTokenStrings = [];

    for (const entry of rawFcmTokens) {
        const tokenStr = typeof entry === "string" ? entry : entry?.token;
        if (!tokenStr || typeof tokenStr !== "string" || !tokenStr.trim()) continue;

        const cleanToken = tokenStr.trim();
        const authToken = typeof entry === "object" ? entry?.authToken : "";

        if (strictPerEntryAuth && authToken) {
            try {
                const decoded = jwt.decode(authToken);
                const isUnexpired = isTokenActive(decoded);
                const isManagerToken = allowManagerAuthTokens && Boolean(decoded?.employeeId);
                // Owner JWTs must still exist in doc.tokens; Manager JWTs live in CentralEmp.
                const isSessionValid = isUnexpired && (isManagerToken || activeSessionTokens.has(authToken));
                if (isSessionValid) {
                    validTokens.push(cleanToken);
                } else {
                    expiredTokenStrings.push(cleanToken);
                }
            } catch {
                expiredTokenStrings.push(cleanToken);
            }
        } else if (hasActiveSession) {
            validTokens.push(cleanToken);
        } else {
            expiredTokenStrings.push(cleanToken);
        }
    }

    if (expiredTokenStrings.length > 0) {
        await pruneFcmTokens(doc, Model, expiredTokenStrings);
    }

    return [...new Set(validTokens)];
}

/**
 * Save an in-app notification for an Owner and dispatch an FCM web push notification
 * to any active sessions.
 *
 * @param {Object} params
 * @param {Object} params.owner
 * @param {string} params.title
 * @param {string} params.body
 * @param {string} params.type
 * @param {string} params.inAppUrl
 * @param {string} params.pushUrl
 * @param {string} [params.icon]
 * @param {Object} [params.data]
 * @param {Object|null} [params.adminDb]
 * @param {boolean} [params.waitForPush=true]
 */
async function dispatchOwnerNotification({
    owner,
    title,
    body,
    type,
    inAppUrl,
    pushUrl,
    icon = DEFAULT_NOTIFICATION_ICON,
    data = {},
    adminDb = null,
    waitForPush = true,
}) {
    if (!owner) return;

    // 1. Save in-app notification in database for Owner
    try {
        const NotificationModel = Notification(adminDb);
        await NotificationModel.create({
            recipientType: "Owner",
            recipientId: String(owner._id || owner.ownerid),
            title,
            body,
            type,
            url: inAppUrl,
            data,
            isRead: false,
            createdAt: new Date().toISOString(),
        });
    } catch (saveErr) {
        console.error("[Notification] Error saving owner in-app notification:", saveErr.message || saveErr);
    }

    // 2. Dispatch FCM Web Push to active Owner Panel sessions
    const triggerPush = async () => {
        const OwnerModel = Owner(adminDb);
        const fcmTokens = await resolveActiveFcmTokens({
            doc: owner,
            Model: OwnerModel,
            allowManagerAuthTokens: true,
        });
        if (fcmTokens.length === 0) return;

        const result = await sendWebPushNotification({
            tokens: fcmTokens,
            title,
            body,
            icon,
            url: pushUrl,
            data,
        });

        if (result.staleTokens && result.staleTokens.length > 0) {
            await pruneFcmTokens(owner, OwnerModel, result.staleTokens);
        }
    };

    if (waitForPush) {
        await triggerPush();
    } else {
        triggerPush().catch((pushErr) => {
            console.error("[FCM] Async error sending owner push notification:", pushErr.message || pushErr);
        });
    }
}

/**
 * Notify the Owner that their subscription has been successfully activated.
 *
 * @param {Object} owner - Owner mongoose document or object
 * @param {Object} details
 * @param {string} details.planName
 * @param {string} details.duration
 * @param {string} details.expiryDate
 * @param {number|string} details.amount
 * @param {string} details.currencySymbol
 * @param {Object|null} [adminDb=null]
 */

const escapeRegex = (str) => String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isDineInOrderType = (orderType = "") => /^\s*dine[\s-]*in\s*$/i.test(String(orderType || ""));

const buildOrderDetailsSnapshot = (order = {}) => {
    const orderId = order._id ? String(order._id) : "";
    const orderNo = order.orderno != null ? String(order.orderno) : "";
    const orderType = order.ordertype ? String(order.ordertype).trim() : "";
    const branchId = order.branchid != null ? String(order.branchid) : "";
    const branchName = order.branchname ? String(order.branchname).trim() : "";
    const customerName = order.customername ? String(order.customername).trim() : "Customer";

    let tableNo = order.tableno != null ? String(order.tableno).trim() : "";
    if (!tableNo && Array.isArray(order.areatabledetails)) {
        const tableList = [];
        for (const area of order.areatabledetails) {
            if (Array.isArray(area?.tables)) {
                for (const t of area.tables) {
                    if (t?.tableno != null && String(t.tableno).trim()) {
                        tableList.push(String(t.tableno).trim());
                    }
                }
            }
        }
        tableNo = tableList.join(", ");
    }

    const orderTypeLabel = isDineInOrderType(orderType) && tableNo
        ? `${orderType} (Table ${tableNo})`
        : (orderType || "Order");

    return {
        orderId,
        orderNo,
        orderType,
        tableNo,
        branchId,
        branchName,
        customerName,
        orderTypeLabel,
    };
};

/**
 * Resolve matching Central Employee documents in EmployeeDB along with their branch roles.
 */
async function resolveBranchCentralEmployees({
    owner,
    ownerDbConnection = null,
    employeeDbConnection = null,
    branchId = null,
    roles = [],
    employeeIds = [],
    excludeEmployeeIds = [],
} = {}) {
    const empDb = employeeDbConnection || getEmployeeDBConnection() || (await connectEmployeeDB());
    if (!empDb) return { empDb: null, targets: [] };

    const CentralEmployeeModel = Employee(empDb);
    const excludeSet = new Set(
        (Array.isArray(excludeEmployeeIds) ? excludeEmployeeIds : [])
            .filter((v) => v != null && v !== "")
            .map(String)
    );

    const cleanRoles = (Array.isArray(roles) ? roles : [])
        .map((r) => String(r || "").trim())
        .filter(Boolean);
    if (cleanRoles.some((r) => r.toLowerCase() === "cashier") && !cleanRoles.some((r) => r.toLowerCase() === "pos operator")) {
        cleanRoles.push("POS Operator");
    }
    const cleanEmployeeIds = (Array.isArray(employeeIds) ? employeeIds : [])
        .filter((id) => id != null && id !== "");

    let ownerEmployees = [];
    if (owner) {
        const ownerDb = ownerDbConnection || (owner.dbName ? await getDatabaseConnection(owner.dbName) : null);
        if (ownerDb) {
            const EmployeeOwnerModel = (ownerDb.models && ownerDb.models.Employee)
                || ownerDb.model("Employee", EmployeeOwnerSchema);

            const ownerQuery = {
                ownerid: owner.ownerid,
                status: true,
                availabilitystatus: "Active",
            };

            if (branchId != null && branchId !== "" && !Number.isNaN(Number(branchId))) {
                ownerQuery.branchid = { $in: [Number(branchId), String(branchId)] };
            }

            if (cleanRoles.length > 0 && cleanEmployeeIds.length > 0) {
                const numericIds = cleanEmployeeIds.map(Number).filter((n) => Number.isFinite(n));
                ownerQuery.$or = [
                    { role: { $in: cleanRoles.map((r) => new RegExp(`^\\s*${escapeRegex(r)}\\s*$`, "i")) } },
                    ...(numericIds.length > 0 ? [{ employeeid: { $in: numericIds } }] : []),
                ];
            } else if (cleanRoles.length > 0) {
                ownerQuery.role = {
                    $in: cleanRoles.map((r) => new RegExp(`^\\s*${escapeRegex(r)}\\s*$`, "i")),
                };
            } else if (cleanEmployeeIds.length > 0) {
                const numericIds = cleanEmployeeIds.map(Number).filter((n) => Number.isFinite(n));
                if (numericIds.length > 0) {
                    ownerQuery.employeeid = { $in: numericIds };
                }
            }

            if (cleanRoles.length > 0 || cleanEmployeeIds.length > 0) {
                ownerEmployees = await EmployeeOwnerModel.find(ownerQuery)
                    .select("employeeid email phone role employeefirstname employeelastname")
                    .lean();
            }
        }
    }

    const numericIds = [];
    const fallbackEmails = [];
    const fallbackPhones = [];
    const roleByKey = new Map();

    for (const empRow of ownerEmployees) {
        const numId = empRow?.employeeid != null && empRow.employeeid !== "" ? Number(empRow.employeeid) : NaN;
        if (!Number.isNaN(numId) && excludeSet.has(String(numId))) continue;
        if (!Number.isNaN(numId)) {
            numericIds.push(numId);
            roleByKey.set(`id:${numId}`, empRow.role || "");
        }
        if (typeof empRow?.email === "string" && empRow.email.trim()) {
            const cleanEmail = empRow.email.trim().toLowerCase();
            fallbackEmails.push(cleanEmail);
            roleByKey.set(`email:${cleanEmail}`, empRow.role || "");
        }
        if (typeof empRow?.phone === "string" && empRow.phone.trim()) {
            const cleanPhone = empRow.phone.trim();
            fallbackPhones.push(cleanPhone);
            roleByKey.set(`phone:${cleanPhone}`, empRow.role || "");
        }
    }

    // Fallback direct numeric / ObjectId lookup in CentralEmployeeModel if caller passed employeeIds
    const objectIds = [];
    if (cleanEmployeeIds.length > 0 && ownerEmployees.length === 0) {
        for (const rawId of cleanEmployeeIds) {
            const str = String(rawId).trim();
            if (!str || excludeSet.has(str)) continue;
            if (/^[a-f\d]{24}$/i.test(str)) {
                objectIds.push(str);
            } else if (!Number.isNaN(Number(str))) {
                numericIds.push(Number(str));
            }
        }
    }

    const matchConditions = [];
    if (numericIds.length > 0) matchConditions.push({ employeeid: { $in: [...new Set(numericIds)] } });
    if (objectIds.length > 0) matchConditions.push({ _id: { $in: [...new Set(objectIds)] } });
    if (fallbackEmails.length > 0) matchConditions.push({ email: { $in: [...new Set(fallbackEmails)] } });
    if (fallbackPhones.length > 0) matchConditions.push({ phone: { $in: [...new Set(fallbackPhones)] } });
    if (matchConditions.length === 0) return { empDb, targets: [] };

    const centralEmployees = await CentralEmployeeModel.find({
        $or: matchConditions,
        status: { $ne: false },
    });

    const targets = [];
    const seenIds = new Set();
    for (const emp of centralEmployees) {
        const key = String(emp._id || emp.employeeid || "");
        if (!key || seenIds.has(key)) continue;
        if (excludeSet.has(key) || (emp.employeeid != null && excludeSet.has(String(emp.employeeid)))) continue;
        seenIds.add(key);

        const resolvedRole =
            roleByKey.get(`id:${emp.employeeid}`) ||
            roleByKey.get(`email:${String(emp.email || "").trim().toLowerCase()}`) ||
            roleByKey.get(`phone:${String(emp.phone || "").trim()}`) ||
            emp.role ||
            "";
        targets.push({ emp, role: resolvedRole });
    }

    return { empDb, targets };
}

/**
 * Persist Employee in-app Notifications into EmployeeDB and dispatch FCM/Expo push notifications.
 */
async function dispatchEmployeeNotifications({
    owner,
    branchId = null,
    roles = [],
    employeeIds = [],
    excludeEmployeeIds = [],
    title = "",
    body = "",
    type = "GENERAL",
    inAppUrl = "/Notifications",
    data = {},
    resolveRecipientPayload = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
    logLabel = "dispatchEmployeeNotifications",
} = {}) {
    try {
        const { empDb, targets } = await resolveBranchCentralEmployees({
            owner,
            ownerDbConnection,
            employeeDbConnection,
            branchId,
            roles,
            employeeIds,
            excludeEmployeeIds,
        });

        if (!empDb || targets.length === 0) {
            return { sentCount: 0, targetsCount: 0 };
        }

        const CentralEmployeeModel = Employee(empDb);
        const NotificationModel = Notification(empDb);
        const createdAt = new Date().toISOString();

        const preparedTargets = await Promise.all(
            targets.map(async ({ emp, role }) => {
                const override = typeof resolveRecipientPayload === "function"
                    ? resolveRecipientPayload({ emp, role })
                    : null;
                if (override === false) return null;

                const finalTitle = override?.title || title;
                const finalBody = override?.body || body;
                const finalType = override?.type || type;
                const finalUrl = override?.inAppUrl || inAppUrl;
                const finalData = {
                    ...data,
                    ...(override?.data || {}),
                    ...(role ? { targetRole: role } : {}),
                };

                if (!finalTitle || !finalBody) return null;

                let savedDoc = null;
                try {
                    savedDoc = await NotificationModel.create({
                        recipientType: "Employee",
                        recipientId: String(emp._id),
                        title: finalTitle,
                        body: finalBody,
                        type: finalType,
                        icon: DEFAULT_NOTIFICATION_ICON,
                        url: finalUrl,
                        data: finalData,
                        isRead: false,
                        createdAt,
                    });
                } catch (saveErr) {
                    console.error(
                        `[Notification] ${logLabel} error saving in-app notification (${emp._id}):`,
                        saveErr.message || saveErr
                    );
                }

                return {
                    emp,
                    title: finalTitle,
                    body: finalBody,
                    url: finalUrl,
                    pushData: {
                        ...finalData,
                        ...(savedDoc?._id ? { notificationId: String(savedDoc._id) } : {}),
                    },
                };
            })
        );

        const activeTargets = preparedTargets.filter(Boolean);
        const triggerPush = async () => {
            await Promise.all(
                activeTargets.map(async (item) => {
                    const pushTokens = await resolveActiveFcmTokens({
                        doc: item.emp,
                        Model: CentralEmployeeModel,
                        strictPerEntryAuth: true,
                        allowNonExpiringTokens: true,
                    });
                    if (pushTokens.length === 0) return;

                    const result = await sendWebPushNotification({
                        tokens: pushTokens,
                        title: item.title,
                        body: item.body,
                        icon: DEFAULT_NOTIFICATION_ICON,
                        url: item.url,
                        data: item.pushData,
                    });

                    if (result.staleTokens && result.staleTokens.length > 0) {
                        await pruneFcmTokens(item.emp, CentralEmployeeModel, result.staleTokens);
                    }
                })
            );
        };

        if (waitForPush) {
            await triggerPush();
        } else {
            triggerPush().catch((pushErr) => {
                console.error(`[FCM] ${logLabel} async push error:`, pushErr.message || pushErr);
            });
        }

        return { sentCount: activeTargets.length, targetsCount: targets.length };
    } catch (err) {
        console.error(`[Notification] ${logLabel} error:`, err.message || err);
        return { sentCount: 0, targetsCount: 0, error: err.message };
    }
}

/**
 * Notify branch kitchen (Head Chef) and floor (Waiter for Dine-in, optional Cashier) on new orders.
 */

function buildCustomerWebsiteUrl(subdomain, relativePath = "/orders") {
    const cleanPath = String(relativePath || "/orders").startsWith("/")
        ? String(relativePath || "/orders")
        : `/${relativePath}`;
    const websiteDomain = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/\.$/, "");
    if (!websiteDomain) {
        return { fullUrl: cleanPath, path: cleanPath };
    }
    const cleanSubdomain = subdomain ? String(subdomain).trim().toLowerCase() : "";
    const fullUrl = cleanSubdomain
        ? `https://${cleanSubdomain}.${websiteDomain}${cleanPath}`
        : `https://${websiteDomain}${cleanPath}`;
    return { fullUrl, path: cleanPath };
}


async function resolveWebsiteSubdomain({ order, owner, ownerDbConnection }) {
    try {
        if (ownerDbConnection && order?.businessid != null) {
            const BusinessModel = ownerDbConnection.models?.Business || ownerDbConnection.model("Business", BusinessSchema);
            const business = await BusinessModel.findOne({ businessid: Number(order.businessid) }).select("subdomain").lean();
            if (business?.subdomain) {
                return String(business.subdomain).trim().toLowerCase();
            }
        }
    } catch (err) {
        console.warn("[FCM] Could not resolve business subdomain for customer URL:", err.message || err);
    }
    return owner?.subdomain ? String(owner.subdomain).trim().toLowerCase() : "";
}

/**
 * Persist an in-app notification record for a Customer in CustomerDB.
 */
async function saveCustomerInAppNotification({
    customerDb,
    recipientId,
    title,
    body,
    type = "ORDER",
    icon = DEFAULT_NOTIFICATION_ICON,
    url = "",
    data = {},
}) {
    if (!customerDb || !recipientId) return null;

    try {
        const NotificationModel = Notification(customerDb);
        return await NotificationModel.create({
            recipientType: "Customer",
            recipientId: String(recipientId),
            title,
            body,
            type,
            icon,
            url,
            data,
            isRead: false,
            createdAt: new Date().toISOString(),
        });
    } catch (saveErr) {
        console.error("[Notification] Error saving customer in-app notification:", saveErr.message || saveErr);
        return null;
    }
}

/**
 * Core helper to persist a customer in-app notification in CustomerDB and dispatch FCM pushes.
 */
async function dispatchCustomerNotification({
    sourceDoc = null,
    customer = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    resolveEntityId = null,
    defaultUrl = "/orders",
    buildPayload,
    logLabel = "dispatchCustomerNotification",
} = {}) {
    try {
        const rawCustomerId =
            sourceDoc?.customerid != null && Number(sourceDoc.customerid) > 0
                ? sourceDoc.customerid
                : customer?.customerid;
        const targetCustomerId = Number(rawCustomerId);
        if (!Number.isFinite(targetCustomerId) || targetCustomerId <= 0) {
            return { skipped: true, reason: "no_customer_id" };
        }

        let resolvedCustomerDb = customerDb;
        if (!resolvedCustomerDb) {
            await connectCustomerDB();
            resolvedCustomerDb = getCustomerDBConnection();
        }
        if (!resolvedCustomerDb) {
            return { skipped: true, reason: "customer_db_unavailable" };
        }

        const CustomerModel = Customer(resolvedCustomerDb);
        const resolvedCustomer = customer || await CustomerModel.findOne({ customerid: targetCustomerId });
        if (!resolvedCustomer) {
            return { skipped: true, reason: "customer_not_found" };
        }

        const entityId = typeof resolveEntityId === "function"
            ? await resolveEntityId({ resolvedCustomerDb, targetCustomerId })
            : null;
        const subdomain = await resolveWebsiteSubdomain({ order: sourceDoc, owner, ownerDbConnection });
        const payload = buildPayload({ entityId, subdomain });

        const notificationData = {
            ...payload.data,
            subdomain: subdomain || "",
            ownerid: sourceDoc?.ownerid != null ? String(sourceDoc.ownerid) : "",
            businessid: sourceDoc?.businessid != null ? String(sourceDoc.businessid) : "",
            branchid: sourceDoc?.branchid != null ? String(sourceDoc.branchid) : "",
            customerid: String(targetCustomerId),
        };

        const savedNotification = await saveCustomerInAppNotification({
            customerDb: resolvedCustomerDb,
            recipientId: resolvedCustomer._id,
            title: payload.title,
            body: payload.body,
            type: payload.data.type,
            icon: DEFAULT_NOTIFICATION_ICON,
            url: payload.data.path || defaultUrl,
            data: notificationData,
        });

        const pushData = {
            ...payload.data,
            ...(savedNotification?._id ? { notificationId: String(savedNotification._id) } : {}),
        };

        const activeTokens = await resolveActiveFcmTokens({
            doc: resolvedCustomer,
            Model: CustomerModel,
            strictPerEntryAuth: true,
        });

        if (activeTokens.length === 0) {
            return {
                skipped: true,
                reason: "no_active_fcm_tokens",
                savedInApp: Boolean(savedNotification),
            };
        }

        const pushResult = await sendWebPushNotification({
            tokens: activeTokens,
            title: payload.title,
            body: payload.body,
            url: payload.url,
            data: pushData,
        });

        if (pushResult?.staleTokens?.length > 0) {
            await pruneFcmTokens(resolvedCustomer, CustomerModel, pushResult.staleTokens);
        }

        return {
            skipped: false,
            successCount: pushResult?.successCount || 0,
            failureCount: pushResult?.failureCount || 0,
        };
    } catch (error) {
        console.error(`[FCM] ${logLabel} error:`, error);
        return { skipped: true, reason: "error", error: error.message };
    }
}

/**
 * Persist an in-app customer order notification and dispatch push notifications to active customer sessions.
 */

module.exports = {
    Admin,
    Owner,
    Customer,
    CustomerOrderSchema,
    CustomerTableReservation,
    BranchHoursSchema,
    BusinessSchema,
    Notification,
    moment,
    getDatabaseConnection,
    connectCustomerDB,
    getCustomerDBConnection,
    formatCurrencyAmount,
    notifyCustomerOnWhatsAppOrderCompleted,
    notifyCustomerOnWhatsAppOrderDelivered,
    notifyCustomerOnWhatsAppOrderCancelled,
    sendWebPushNotification,
    buildAdminPanelUrl,
    buildOwnerWorkspaceUrl,
    buildCustomerWebsiteUrl,
    DEFAULT_NOTIFICATION_ICON,
    normalizeCurrencyPosition,
    pruneFcmTokens,
    resolveActiveFcmTokens,
    dispatchOwnerNotification,
    isDineInOrderType,
    buildOrderDetailsSnapshot,
    dispatchEmployeeNotifications,
    dispatchCustomerNotification,
};
