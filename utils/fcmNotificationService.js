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
const Admin = require("../models/UserType/admin-model");
const Owner = require("../models/UserType/owner-model");
const Customer = require("../models/UserType/customer-model");
const Employee = require("../models/UserType/employee-model");
const EmployeeOwnerSchema = require("../models/Owner/Main/employee-model");
const CustomerOrderSchema = require("../models/Customer/Order/order-model");
const CustomerTableReservation = require("../models/Customer/Profile/tablereservation-model");
const BranchHoursSchema = require("../models/Owner/Main/branchours-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const Notification = require("../models/AdminPanel/System/notification-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const { formatCurrencyAmount } = require("./signupEmailService");
const {
    notifyCustomerOnWhatsAppOrderCompleted,
    notifyCustomerOnWhatsAppOrderDelivered,
    notifyCustomerOnWhatsAppOrderCancelled,
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
} = require("./whatsappNotificationService");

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
            const configPath = path.join(__dirname, "..", "config", "firebase-service-account.json");
            if (fs.existsSync(configPath)) {
                credential = cert(require(configPath));
            }
        }

        // 3. Check root firebase-service-account.json
        if (!credential) {
            const rootPath = path.join(__dirname, "..", "firebase-service-account.json");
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
async function notifyOwnerOnSubscription(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const title = "Subscription Activated! 🎉";
    const body = `Congratulations! You have successfully subscribed to the "${details.planName || "Plan"}". Your workspace is active and ready.`;

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "SUBSCRIPTION",
        inAppUrl: "/System/Subscription",
        pushUrl: `${ownerWorkspaceUrl}/System/Subscription`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_SUBSCRIPTION_SUCCESS",
            planName: details.planName || "",
            duration: details.duration || "",
            expiryDate: details.expiryDate || "",
            amount: details.amount,
            currencySymbol: details.currencySymbol || "$",
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: true,
    });
}

/**
 * Notify the Owner that their subscription has been cancelled.
 *
 * @param {Object} owner - Owner mongoose document or object
 * @param {Object} details
 * @param {string} details.planName
 * @param {string} [details.cancellationDate]
 * @param {string} [details.invoiceNumber]
 * @param {Object} [adminDb] - Optional Admin DB connection
 */
async function notifyOwnerOnSubscriptionCancellation(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const planLabel = details.planName ? `"${details.planName}"` : "your plan";
    const title = "Subscription Cancelled ⚠️";
    const body = `Your subscription for ${planLabel} has been cancelled. You can renew or choose a new plan anytime from your workspace.`;

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "SUBSCRIPTION",
        inAppUrl: "/System/Subscription",
        pushUrl: `${ownerWorkspaceUrl}/System/Subscription`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_SUBSCRIPTION_CANCELLED",
            planName: details.planName || "",
            invoiceNumber: details.invoiceNumber || "",
            cancellationDate: details.cancellationDate || "",
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: true,
    });
}

/**
 * Notify the Owner when a customer creates a new order.
 * Saves an in-app notification and dispatches a non-blocking FCM web push.
 *
 * @param {Object} owner - Owner mongoose document or object
 * @param {Object} details
 * @param {string|Object} [details.orderId]
 * @param {number|string} [details.orderNo]
 * @param {number|string} [details.kotNo]
 * @param {string} [details.orderType]
 * @param {string} [details.tableNo]
 * @param {number|string} [details.branchId]
 * @param {string} [details.branchName]
 * @param {string} [details.customerName]
 * @param {string} [details.customerPhone]
 * @param {number|string} [details.totalPrice]
 * @param {string} [details.currencySymbol]
 * @param {string} [details.currencyPosition]
 * @param {number} [details.decimal]
 * @param {string} [details.thousandSeparator]
 * @param {string} [details.decimalSeparator]
 * @param {string} [details.paymentMethod]
 * @param {string} [details.paymentStatus]
 * @param {number} [details.itemCount]
 * @param {Object|null} [adminDb=null]
 */
/**
 * Format shared new-order notification title, body, and base metadata payload.
 *
 * @param {Object} [details={}]
 * @returns {{ orderId: string, orderNo: string, title: string, body: string, baseData: Object }}
 */
function buildNewOrderSummary(details = {}) {
    const orderId = details.orderId ? String(details.orderId) : "";
    const orderNo = details.orderNo != null ? String(details.orderNo) : "";
    const kotNo = details.kotNo != null ? String(details.kotNo) : "";
    const orderType = details.orderType ? String(details.orderType).trim() : "";
    const tableNo = details.tableNo != null ? String(details.tableNo).trim() : "";
    const branchId = details.branchId != null ? String(details.branchId) : "";
    const branchName = details.branchName ? String(details.branchName).trim() : "";
    const customerName = details.customerName ? String(details.customerName).trim() : "Customer";
    const itemCount = Number(details.itemCount) || 0;

    const formattedTotal = formatCurrencyAmount(details.totalPrice || 0, {
        currencysymbol: details.currencySymbol || "$",
        currencyposition: normalizeCurrencyPosition(details.currencyPosition),
        decimal: details.decimal,
        thousandseparator: details.thousandSeparator,
        decimalseparator: details.decimalSeparator,
    });

    const orderTypeLabel = isDineInOrderType(orderType) && tableNo
        ? `${orderType} (Table ${tableNo})`
        : (orderType || "New");

    const itemSummary = itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "";
    const summaryDetails = [itemSummary, formattedTotal].filter(Boolean).join(" • ");
    const branchSuffix = branchName ? ` at ${branchName}` : "";

    const title = orderNo ? `New Order #${orderNo} Received! 🛎️` : "New Order Received! 🛎️";
    const body = `${customerName} placed a ${orderTypeLabel} order (${summaryDetails})${branchSuffix}.`;

    return {
        orderId,
        orderNo,
        title,
        body,
        baseData: {
            orderId,
            orderNo,
            kotNo,
            orderType,
            tableNo,
            branchId,
            branchName,
            customerName,
            customerPhone: details.customerPhone || "",
            totalPrice: details.totalPrice != null ? String(details.totalPrice) : "0",
            formattedTotal,
            currencySymbol: details.currencySymbol || "$",
            paymentMethod: details.paymentMethod || "",
            paymentStatus: details.paymentStatus || "",
            itemCount: String(itemCount),
        },
    };
}

async function notifyOwnerOnNewOrder(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const summary = buildNewOrderSummary(details);
    const inAppUrl = summary.orderId ? `/Home/OrderDetail/${summary.orderId}` : "/Home/Order";
    const uniqueTag = `owner_new_order_${summary.orderId || summary.orderNo || Date.now()}`;

    await dispatchOwnerNotification({
        owner,
        title: summary.title,
        body: summary.body,
        type: "ORDER",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_NEW_ORDER",
            tag: uniqueTag,
            ...summary.baseData,
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: false,
    });
}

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
async function notifyBranchStaffOnNewOrder(
    owner,
    details = {},
    {
        ownerDbConnection = null,
        employeeDbConnection = null,
        includeCashiers = false,
        waitForPush = false,
    } = {}
) {
    if (!owner || details.branchId == null || details.branchId === "") return;

    const summary = buildNewOrderSummary(details);
    const isDineIn = isDineInOrderType(details.orderType);
    const roles = ["Head Chef"];
    if (isDineIn) roles.push("Waiter");
    if (includeCashiers) roles.push("Cashier");

    const kotLabel = summary.baseData.kotNo ? `KOT #${summary.baseData.kotNo}` : "New KOT";
    const orderNoSuffix = summary.orderNo ? ` (Order #${summary.orderNo})` : "";
    const orderTypeLabel = isDineIn && details.tableNo
        ? `${details.orderType} (Table ${details.tableNo})`
        : (details.orderType || "Order");
    const itemCountNum = Number(details.itemCount) || 0;
    const itemLabel = itemCountNum > 0 ? `${itemCountNum} item${itemCountNum === 1 ? "" : "s"}` : "items";

    await dispatchEmployeeNotifications({
        owner,
        branchId: details.branchId,
        roles,
        excludeEmployeeIds: details.actorEmployeeId ? [details.actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyBranchStaffOnNewOrder",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            if (roleLower === "head chef") {
                return {
                    title: `${kotLabel} Received${orderNoSuffix}`,
                    body: `${orderTypeLabel} • ${itemLabel} from ${details.customerName || "Customer"}. Ready for kitchen confirmation.`,
                    type: "KOT",
                    inAppUrl: "/Kitchen",
                    data: {
                        type: "HEADCHEF_NEW_KOT",
                        screen: "Kitchen",
                        tag: `headchef_new_kot_${summary.orderId}_${summary.baseData.kotNo}`,
                        ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                        ...summary.baseData,
                    },
                };
            }
            if (roleLower === "cashier" || roleLower === "pos operator") {
                return {
                    title: summary.title,
                    body: summary.body,
                    type: "ORDER",
                    inAppUrl: summary.orderId ? `/OrderDetail_Cashier/${summary.orderId}` : "/Order",
                    data: {
                        type: "CASHIER_NEW_ORDER",
                        screen: "OrderDetail_Cashier",
                        tag: `cashier_new_order_${summary.orderId || summary.orderNo || Date.now()}`,
                        ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                        ...summary.baseData,
                    },
                };
            }
            // Waiter (Dine-in)
            return {
                title: summary.title,
                body: summary.body,
                type: "ORDER",
                inAppUrl: summary.orderId ? `/OrderDetail/${summary.orderId}` : "/Order",
                data: {
                    type: "WAITER_NEW_ORDER",
                    screen: "OrderDetail",
                    tag: `waiter_new_order_${summary.orderId || summary.orderNo || Date.now()}`,
                    ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                    ...summary.baseData,
                },
            };
        },
    });
}

/**
 * Notify Head Chef, Cashier, and Waiter when items (new KOT) are added to an existing order.
 */
async function notifyStaffOnOrderItemsAdded(
    owner,
    details = {},
    {
        ownerDbConnection = null,
        employeeDbConnection = null,
        waitForPush = false,
    } = {}
) {
    if (!owner || details.branchId == null || details.branchId === "") return;

    const orderId = details.orderId ? String(details.orderId) : "";
    const orderNo = details.orderNo != null ? String(details.orderNo) : "";
    const kotNo = details.kotNo != null ? String(details.kotNo) : "";
    const itemCountNum = Number(details.itemCount) || 0;
    const itemLabel = itemCountNum > 0 ? `${itemCountNum} new item${itemCountNum === 1 ? "" : "s"}` : "New items";
    const customerName = details.customerName || "Customer";
    const roles = ["Head Chef", "Cashier"];
    const employeeIds = [];
    if (isDineInOrderType(details.orderType)) {
        // Always include branch Waiter role (plus assignedWaiterId if provided, deduplicated) so active waiters are reliably notified
        roles.push("Waiter");
        if (details.assignedWaiterId) {
            employeeIds.push(details.assignedWaiterId);
        }
    }

    await dispatchEmployeeNotifications({
        owner,
        branchId: details.branchId,
        roles,
        employeeIds,
        excludeEmployeeIds: details.actorEmployeeId ? [details.actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnOrderItemsAdded",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            const isHeadChef = roleLower === "head chef";
            const isCashier = roleLower === "cashier" || roleLower === "pos operator";
            const screen = isHeadChef ? "Kitchen" : (isCashier ? "OrderDetail_Cashier" : "OrderDetail");
            return {
                title: orderNo
                    ? `Items Added to Order #${orderNo}${kotNo ? ` (KOT #${kotNo})` : ""}`
                    : `New Items Added${kotNo ? ` (KOT #${kotNo})` : ""}`,
                body: `${itemLabel} added by ${customerName}${details.tableNo ? ` at Table ${details.tableNo}` : ""}.`,
                type: isHeadChef ? "KOT" : "ORDER",
                inAppUrl: isHeadChef ? "/Kitchen" : `/${screen}/${orderId}`,
                data: {
                    type: isHeadChef ? "KOT_ITEMS_ADDED" : "ORDER_ITEMS_ADDED",
                    screen,
                    orderId,
                    orderNo,
                    kotNo,
                    tableNo: details.tableNo ? String(details.tableNo) : "",
                    orderType: details.orderType || "",
                    branchId: String(details.branchId),
                    tag: `order_items_added_${orderId}_${kotNo}`,
                },
            };
        },
    });
}

/**
 * Notify a Chef when a KOT or specific KOT item is assigned to them by the Head Chef.
 */
async function notifyChefOnKotAssignment({
    owner,
    order,
    kotNo,
    assignedEmployeeId,
    itemId = "",
    itemName = "",
    itemCount = 0,
    assignedByName = "Head Chef",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || assignedEmployeeId == null) return;

    const snap = buildOrderDetailsSnapshot(order);
    const normalizedItemId = itemId != null ? String(itemId) : "";
    const title = itemName
        ? `Item Assigned - KOT #${kotNo}`
        : `KOT #${kotNo} Assigned to You`;
    const detailLabel = itemName
        ? `"${itemName}"`
        : `${itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "KOT items"}`;
    const body = `${detailLabel} in Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) assigned by ${assignedByName}.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        employeeIds: [assignedEmployeeId],
        title,
        body,
        type: "KOT",
        inAppUrl: "/MyAssignments",
        data: {
            type: "CHEF_KOT_ASSIGNED",
            screen: "MyAssignments",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            kotNo: kotNo != null ? String(kotNo) : "",
            itemId: normalizedItemId,
            itemName: itemName ? String(itemName) : "",
            orderType: snap.orderType,
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            assignedToEmployeeId: String(assignedEmployeeId),
            tag: normalizedItemId
                ? `chef_assigned_${snap.orderId}_${kotNo}_${normalizedItemId}_${assignedEmployeeId}`
                : `chef_assigned_${snap.orderId}_${kotNo}_${assignedEmployeeId}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyChefOnKotAssignment",
    });
}

/**
 * Convenience wrapper to notify Head Chef (and floor staff) from a saved Order containing an Open KOT.
 */
async function notifyBranchStaffOnOpenKot({
    owner,
    order,
    kotNo = null,
    actorEmployeeId = null,
    includeCashiers = false,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const kots = Array.isArray(order.kotDetails) ? order.kotDetails : [];
    const targetKot = kotNo != null
        ? kots.find((k) => k?.kotNo == kotNo)
        : (kots[kots.length - 1] || null);
    const resolvedKotNo = kotNo != null ? kotNo : (targetKot?.kotNo ?? "");
    const kotItems = Array.isArray(targetKot?.kotItems) ? targetKot.kotItems : [];
    const itemCount = kotItems.reduce((sum, item) => sum + (Number(item?.qty) || 1), 0);

    await notifyBranchStaffOnNewOrder(
        owner,
        {
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            kotNo: resolvedKotNo,
            orderType: snap.orderType,
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            branchName: snap.branchName,
            customerName: snap.customerName,
            customerPhone: order.phone || order.customerphone || "",
            totalPrice: order.totalprice,
            currencySymbol: order.currencysymbol || "$",
            currencyPosition: order.currencyposition,
            decimal: order.decimal,
            thousandSeparator: order.thousandseparator,
            decimalSeparator: order.decimalseparator,
            paymentMethod: order.paymentmethod || "",
            paymentStatus: order.paymentstatus || "",
            itemCount,
            actorEmployeeId,
        },
        {
            ownerDbConnection,
            employeeDbConnection,
            includeCashiers,
            waitForPush,
        }
    );
}

/**
 * Notify Head Chef(s) and, for Dine-in orders, Waiter(s) when a Chef marks a KOT item as "Ready to Serve".
 */
async function notifyHeadChefOnItemReady({
    owner,
    order,
    kotNo,
    item = null,
    chefName = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const isDineIn = isDineInOrderType(snap.orderType);
    const roles = isDineIn ? ["Head Chef", "Waiter"] : ["Head Chef"];
    const cleanItemName = item?.itemname ? String(item.itemname).trim() : "Item";
    const cleanChefName = String(chefName || item?.assignedToEmployeeName || "").trim();
    const kotLabel = kotNo != null && kotNo !== "" ? `KOT #${kotNo}` : "KOT";
    const title = `Item Ready to Serve - ${kotLabel}`;
    const chefSuffix = cleanChefName ? ` by ${cleanChefName}` : "";
    const body = `${cleanItemName} for Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) is ready to serve${chefSuffix}.`;
    const itemIdStr = item?._id ? String(item._id) : "";
    const sharedItemData = {
        orderId: snap.orderId,
        orderNo: snap.orderNo,
        kotNo: kotNo != null ? String(kotNo) : "",
        itemId: itemIdStr,
        itemName: cleanItemName,
        itemStatus: "Ready to Serve",
        orderType: snap.orderType,
        tableNo: snap.tableNo,
        branchId: snap.branchId,
    };

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyHeadChefOnItemReady",
        resolveRecipientPayload: ({ role }) => {
            const isHeadChef = String(role || "").trim().toLowerCase() === "head chef";
            if (isHeadChef) {
                return {
                    title,
                    body,
                    type: "KOT",
                    inAppUrl: "/Kitchen",
                    data: {
                        type: "HEADCHEF_ITEM_READY_TO_SERVE",
                        screen: "Kitchen",
                        ...sharedItemData,
                        tag: `headchef_item_ready_${snap.orderId}_${kotNo}_${itemIdStr || cleanItemName}`,
                    },
                };
            }
            return {
                title,
                body,
                type: "KOT",
                inAppUrl: snap.orderId ? `/OrderDetail/${snap.orderId}` : "/Order",
                data: {
                    type: "ITEM_READY_TO_SERVE",
                    screen: "OrderDetail",
                    ...sharedItemData,
                    tag: `waiter_item_ready_${snap.orderId}_${kotNo}_${itemIdStr || cleanItemName}`,
                },
            };
        },
    });
}

/**
 * Notify Waiters / Cashiers when a KOT is Ready to Serve or Completed.
 */
async function notifyStaffOnKotReady({
    owner,
    order,
    kotNo,
    isCompleted = false,
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const isDineIn = isDineInOrderType(snap.orderType);
    const roles = isDineIn ? ["Waiter"] : ["Cashier"];
    const employeeIds = [];
    if (
        isDineIn &&
        order.employeeid != null &&
        (!order.createdBy || String(order.createdBy).trim().toLowerCase() === "waiter")
    ) {
        employeeIds.push(order.employeeid);
    }

    const statusLabel = isCompleted ? "Completed" : "Ready to Serve";
    const kotLabel = kotNo != null && kotNo !== "" ? `KOT #${kotNo}` : "KOT";
    const title = `${kotLabel} is ${statusLabel}`;
    const body = `${kotLabel} for Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) is ${statusLabel.toLowerCase()}.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles,
        employeeIds,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnKotReady",
        resolveRecipientPayload: ({ role }) => {
            const isCashier = String(role || "").toLowerCase() === "cashier";
            const screen = isCashier ? "OrderDetail_Cashier" : "OrderDetail";
            return {
                title,
                body,
                type: "KOT",
                inAppUrl: snap.orderId ? `/${screen}/${snap.orderId}` : "/Order",
                data: {
                    type: isCompleted ? "KOT_COMPLETED" : "KOT_READY_TO_SERVE",
                    screen,
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    kotNo: kotNo != null ? String(kotNo) : "",
                    kotStatus: statusLabel,
                    orderType: snap.orderType,
                    tableNo: snap.tableNo,
                    branchId: snap.branchId,
                    tag: `kot_${isCompleted ? "completed" : "ready"}_${snap.orderId}_${kotNo}`,
                },
            };
        },
    });
}

/**
 * Notify a Delivery Driver when a Delivery order is assigned or reassigned to them,
 * and notify the previous driver when an order is reassigned away.
 */
async function notifyDriverOnOrderAssigned({
    owner,
    order,
    driverId,
    driverName = "",
    previousDriverId = null,
    isReassigned = false,
    assignedByName = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || driverId == null) return;

    const snap = buildOrderDetailsSnapshot(order);
    const addressText =
        order.locationdetails?.address ||
        order.deliveryaddress ||
        order.customeraddress ||
        "";
    const formattedTotal = formatCurrencyAmount(order.totalprice || 0, {
        currencysymbol: order.currencysymbol || "$",
        currencyposition: normalizeCurrencyPosition(order.currencyposition),
        decimal: order.decimal,
        thousandseparator: order.thousandseparator,
        decimalseparator: order.decimalseparator,
    });

    const title = isReassigned
        ? `Delivery Order #${snap.orderNo || "-"} Assigned to You`
        : `New Delivery Assigned - Order #${snap.orderNo || "-"}`;
    const detailsParts = [snap.customerName, addressText || snap.branchName, formattedTotal].filter(Boolean);
    const body = `${detailsParts.join(" • ")}${assignedByName ? ` (Assigned by ${assignedByName})` : ""}.`;

    const dispatches = [
        dispatchEmployeeNotifications({
            owner,
            branchId: snap.branchId,
            employeeIds: [driverId],
            title,
            body,
            type: "DELIVERY",
            inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/DeliveryOrders",
            data: {
                type: "DRIVER_ORDER_ASSIGNED",
                screen: "OrderDetail_Cashier",
                orderId: snap.orderId,
                orderNo: snap.orderNo,
                orderType: "Delivery",
                isReassigned: String(Boolean(isReassigned)),
                branchId: snap.branchId,
                branchName: snap.branchName,
                customerName: snap.customerName,
                formattedTotal,
                driverId: String(driverId),
                tag: `driver_${isReassigned ? "reassigned" : "assigned"}_${snap.orderId}_${driverId}`,
            },
            ownerDbConnection,
            employeeDbConnection,
            waitForPush,
            logLabel: "notifyDriverOnOrderAssigned",
        }),
    ];

    if (
        isReassigned &&
        previousDriverId != null &&
        String(previousDriverId) !== String(driverId)
    ) {
        const cleanNewDriver = driverName || order.assignedDriverName || "another driver";
        const actorSuffix = assignedByName ? ` by ${assignedByName}` : "";
        dispatches.push(
            dispatchEmployeeNotifications({
                owner,
                branchId: snap.branchId,
                employeeIds: [previousDriverId],
                title: `Delivery Order #${snap.orderNo || "-"} Reassigned`,
                body: `Order #${snap.orderNo || "-"} (${snap.customerName}) has been reassigned to ${cleanNewDriver}${actorSuffix}.`,
                type: "DELIVERY",
                inAppUrl: "/DeliveryOrders",
                data: {
                    type: "DRIVER_ORDER_REASSIGNED",
                    screen: "DeliveryOrders",
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    orderType: "Delivery",
                    branchId: snap.branchId,
                    branchName: snap.branchName,
                    driverId: String(driverId),
                    previousDriverId: String(previousDriverId),
                    tag: `driver_unassigned_${snap.orderId}_${previousDriverId}`,
                },
                ownerDbConnection,
                employeeDbConnection,
                waitForPush,
                logLabel: "notifyPreviousDriverOnReassignment",
            })
        );
    }

    await Promise.all(dispatches);
}

/**
 * Notify branch Cashiers when a Delivery Driver updates order delivery status.
 */
async function notifyCashiersOnDeliveryStatusUpdate({
    owner,
    order,
    orderStatus = "",
    driverName = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || !orderStatus) return;

    const snap = buildOrderDetailsSnapshot(order);
    const driverLabel = driverName || order.assignedDriverName || "Delivery Driver";

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title: `Order #${snap.orderNo || "-"} - ${orderStatus}`,
        body: `${driverLabel} marked delivery for ${snap.customerName} as ${orderStatus}.`,
        type: "DELIVERY",
        inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/Order",
        data: {
            type: "DELIVERY_STATUS_UPDATED",
            screen: "OrderDetail_Cashier",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            orderType: "Delivery",
            orderStatus,
            branchId: snap.branchId,
            tag: `delivery_status_${snap.orderId}_${orderStatus}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyCashiersOnDeliveryStatusUpdate",
    });
}

/**
 * Notify branch Cashiers when an employee (e.g., Waiter) completes an order.
 */
async function notifyCashiersOnOrderCompleted({
    owner,
    order,
    actorEmployeeId = null,
    actorName = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const orderLabel = snap.orderNo ? `Order #${snap.orderNo}` : "Order";
    const cleanActorName = String(actorName || "").trim();
    const body = cleanActorName
        ? `${cleanActorName} completed ${orderLabel} (${snap.orderTypeLabel}) for ${snap.customerName}.`
        : `${orderLabel} (${snap.orderTypeLabel}) for ${snap.customerName} has been completed.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title: `${orderLabel} Completed`,
        body,
        type: "ORDER",
        inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/Order",
        data: {
            type: "CASHIER_ORDER_COMPLETED",
            screen: "OrderDetail_Cashier",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            orderType: snap.orderType,
            orderStatus: "Completed",
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            tag: `cashier_order_completed_${snap.orderId || snap.orderNo}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyCashiersOnOrderCompleted",
    });
}

const RESERVATION_STATUS_CONFIG = {
    confirmed: {
        eventKey: "reservation_confirmed",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} Confirmed`,
        buildBody: ({ tableInfo, scheduleInfo, branchSuffix }) =>
            `Your table reservation${tableInfo ? ` (${tableInfo})` : ""}${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} has been confirmed.`,
    },
    rejected: {
        eventKey: "reservation_rejected",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} Rejected`,
        buildBody: ({ scheduleInfo, branchSuffix, reason }) =>
            `Your table reservation${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} was rejected${reason ? `: ${reason}` : "."}`,
    },
    "no show": {
        eventKey: "reservation_no_show",
        buildTitle: (resNo) => `Table Reservation${resNo ? ` #${resNo}` : ""} - No Show`,
        buildBody: ({ scheduleInfo, branchSuffix }) =>
            `Your table reservation${scheduleInfo ? ` for ${scheduleInfo}` : ""}${branchSuffix} has been marked as No Show.`,
    },
    seated: {
        eventKey: "reservation_seated",
        buildTitle: (resNo) => `Table Ready - Reservation${resNo ? ` #${resNo}` : ""} Seated`,
        buildBody: ({ tableInfo, branchSuffix }) =>
            `Your table${tableInfo ? ` (${tableInfo})` : ""} is now seated${branchSuffix}. Enjoy your dining experience!`,
    },
};

const normalizeReservationStatusKey = (status = "") => {
    const normalized = String(status || "").trim().toLowerCase().replace(/-/g, " ");
    return normalized === "noshow" ? "no show" : normalized;
};

const buildReservationSummary = (reservation = {}, ownerReservationId = null) => {
    const resolvedReservationId = String(ownerReservationId || reservation._id || "");
    const resNo = reservation.reservationid != null && reservation.reservationid !== ""
        ? String(reservation.reservationid)
        : "";
    const customerName = reservation.customername || "Guest";
    const guestCount = reservation.guest != null
        ? `${reservation.guest} guest${Number(reservation.guest) === 1 ? "" : "s"}`
        : "";
    const tableInfo = reservation.tableno ? `Table ${reservation.tableno}` : (reservation.areaname || "");
    const scheduleInfo = [reservation.reservationdate, reservation.reservationtime].filter(Boolean).join(" at ");
    const branchName = reservation.branchname ? String(reservation.branchname).trim() : "";
    const branchSuffix = branchName ? ` at ${branchName}` : "";

    return {
        resolvedReservationId,
        resNo,
        customerName,
        guestCount,
        tableInfo,
        scheduleInfo,
        branchName,
        branchSuffix,
    };
};

/**
 * Notify Owner Panel (in-app + Web Push) when a customer creates or cancels a table reservation.
 */
async function notifyOwnerOnReservationEvent({
    owner,
    reservation,
    ownerReservationId = null,
    eventType = "created",
    reason = "",
    adminDb = null,
    waitForPush = false,
} = {}) {
    if (!owner || !reservation) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const summary = buildReservationSummary(reservation, ownerReservationId);
    const isCancelled = eventType === "cancelled";

    const title = isCancelled
        ? `Table Reservation${summary.resNo ? ` #${summary.resNo}` : ""} Cancelled`
        : `New Table Reservation${summary.resNo ? ` #${summary.resNo}` : ""}`;
    const body = isCancelled
        ? `${summary.customerName} cancelled reservation${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${summary.branchSuffix}${reason ? ` (${reason})` : ""}.`
        : `${summary.customerName}${summary.guestCount ? ` (${summary.guestCount})` : ""} requested ${summary.tableInfo || "a table"}${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${summary.branchSuffix}.`;

    const inAppUrl = summary.resolvedReservationId
        ? `/Home/TableReservationDetails/${summary.resolvedReservationId}`
        : "/Home/TableReservation";

    await dispatchOwnerNotification({
        owner,
        title,
        body,
        type: "RESERVATION",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: isCancelled ? "OWNER_RESERVATION_CANCELLED" : "OWNER_RESERVATION_NEW",
            reservationId: summary.resolvedReservationId,
            reservationid: summary.resNo,
            customerName: summary.customerName,
            tableNo: reservation.tableno ? String(reservation.tableno) : "",
            reservationDate: reservation.reservationdate || "",
            reservationTime: reservation.reservationtime || "",
            branchId: reservation.branchid != null ? String(reservation.branchid) : "",
            subdomain: owner.subdomain || "",
            tag: `owner_reservation_${summary.resolvedReservationId || summary.resNo || Date.now()}_${eventType}`,
        },
        adminDb,
        waitForPush,
    });
}

/**
 * Classify inventory branch stock into "out_of_stock", "low_stock", or "in_stock".
 */
function classifyInventoryStockState(currentStock, lowStockThreshold) {
    const stock = Number(currentStock) || 0;
    const threshold = Math.max(0, Number(lowStockThreshold) || 0);
    if (stock <= 0) return "out_of_stock";
    if (threshold > 0 && stock <= threshold) return "low_stock";
    return "in_stock";
}

/**
 * Notify Owner Panel (in-app + Web Push) when an ingredient transitions to Low Stock or Out of Stock.
 */
async function notifyOwnerOnInventoryStockAlert({
    owner = null,
    ownerId = null,
    ingredient = null,
    branchId = null,
    branchName = "",
    previousStock = null,
    currentStock = 0,
    previousLowStockThreshold = null,
    lowStockThreshold = 0,
    baseUnit = "",
    adminDb = null,
    waitForPush = false,
} = {}) {
    if (ingredient?.status === false) {
        return { skipped: true, reason: "ingredient_inactive" };
    }

    const effectiveThreshold = Math.max(0, Number(lowStockThreshold) || 0);
    const prevThreshold = previousLowStockThreshold != null
        ? Math.max(0, Number(previousLowStockThreshold) || 0)
        : effectiveThreshold;

    const nextState = classifyInventoryStockState(currentStock, effectiveThreshold);
    if (nextState !== "low_stock" && nextState !== "out_of_stock") {
        return { skipped: true, reason: "stock_healthy", state: nextState };
    }

    const prevState = previousStock !== null && previousStock !== undefined
        ? classifyInventoryStockState(previousStock, prevThreshold)
        : null;
    if (prevState === nextState) {
        return { skipped: true, reason: "unchanged_alert_state", state: nextState };
    }

    let resolvedOwner = owner;
    if (!resolvedOwner && ownerId != null && adminDb) {
        try {
            resolvedOwner = await Owner(adminDb).findOne({ ownerid: Number(ownerId) });
        } catch (err) {
            console.warn("[Notification] Could not resolve owner for inventory alert:", err.message || err);
        }
    }
    if (!resolvedOwner) {
        return { skipped: true, reason: "owner_not_found", state: nextState };
    }

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(resolvedOwner);
    const ingName = ingredient?.ingredientname ? String(ingredient.ingredientname).trim() : "Ingredient";
    const ingId = ingredient?.ingredientid != null ? String(ingredient.ingredientid) : "";
    const ingMongoId = ingredient?._id ? String(ingredient._id) : "";
    const cleanBranchName = String(branchName || "").trim();
    const branchParen = cleanBranchName ? ` (${cleanBranchName})` : "";
    const branchAt = cleanBranchName ? ` at ${cleanBranchName}` : "";
    const cleanUnit = String(baseUnit || ingredient?.baseunit || "").trim();
    const unitSuffix = cleanUnit ? ` ${cleanUnit}` : "";
    const stockNum = Number(currentStock) || 0;

    const isOutOfStock = nextState === "out_of_stock";
    const title = isOutOfStock
        ? `Out of Stock: ${ingName}${branchParen}`
        : `Low Stock Alert: ${ingName}${branchParen}`;
    const body = isOutOfStock
        ? `${ingName} is out of stock (current: ${stockNum}${unitSuffix})${branchAt}. Please restock immediately.`
        : `${ingName} is running low (${stockNum}${unitSuffix} left, threshold: ${effectiveThreshold}${unitSuffix})${branchAt}.`;

    const inAppUrl = ingMongoId
        ? `/Inventory/EditIngredient/${ingMongoId}`
        : (ingId ? `/Inventory/EditIngredient/${ingId}` : "/Report/LowStockReport");
    const notificationType = isOutOfStock ? "OWNER_INVENTORY_OUT_OF_STOCK" : "OWNER_INVENTORY_LOW_STOCK";

    await dispatchOwnerNotification({
        owner: resolvedOwner,
        title,
        body,
        type: "INVENTORY",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: notificationType,
            stockStatus: nextState,
            ingredientId: ingId,
            ingredientMongoId: ingMongoId,
            ingredientName: ingName,
            branchId: branchId != null ? String(branchId) : "",
            branchName: cleanBranchName,
            currentStock: String(stockNum),
            lowStockThreshold: String(effectiveThreshold),
            baseUnit: cleanUnit,
            subdomain: resolvedOwner.subdomain || "",
            tag: `owner_inventory_${nextState}_${ingId || ingMongoId || ingName}_${branchId ?? "all"}`,
        },
        adminDb,
        waitForPush,
    });

    return { skipped: false, state: nextState, notificationType };
}

const normalizeReservationDateString = (rawDate = "") => {
    const clean = String(rawDate || "").trim();
    if (!clean) return "";

    const prefixMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (prefixMatch) {
        const [, y, m, d] = prefixMatch;
        return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }

    const parsed = moment(clean);
    return parsed.isValid() ? parsed.format("YYYY-MM-DD") : "";
};

/**
 * Verify whether a reservation's date matches the current date in the assigned branch's BranchHours timezone.
 */
async function isReservationForCurrentBranchDate({
    owner = null,
    reservation = null,
    ownerDbConnection = null,
} = {}) {
    const reservationDate = normalizeReservationDateString(reservation?.reservationdate);
    if (!reservationDate) {
        return { matches: false, reason: "missing_reservation_date" };
    }

    const rawBranchId = reservation?.branchid;
    let branchTimezone = "";
    try {
        const ownerDb = ownerDbConnection || (owner?.dbName ? await getDatabaseConnection(owner.dbName) : null);
        if (ownerDb && rawBranchId != null && rawBranchId !== "") {
            const BranchHoursModel = ownerDb.models?.BranchHours || ownerDb.model("BranchHours", BranchHoursSchema);
            const numericBranchId = Number(rawBranchId);
            const branchFilter = Number.isFinite(numericBranchId)
                ? { $in: [numericBranchId, String(rawBranchId)] }
                : String(rawBranchId);
            const query = {
                ...(owner?.ownerid != null ? { ownerid: owner.ownerid } : {}),
                branchid: branchFilter,
            };
            const branchHours = await BranchHoursModel.findOne(query).select("timezone").lean();
            if (branchHours?.timezone) {
                branchTimezone = String(branchHours.timezone).trim();
            }
        }
    } catch (err) {
        console.warn("[Notification] Could not resolve BranchHours timezone for reservation:", err.message || err);
    }

    const timezone = branchTimezone || String(reservation?.timezone || "").trim();
    if (!timezone || !moment.tz.zone(timezone)) {
        return {
            matches: false,
            reason: "branch_timezone_not_found",
            reservationDate,
            timezone,
        };
    }

    const currentDateInBranchTz = moment().tz(timezone).format("YYYY-MM-DD");
    return {
        matches: reservationDate === currentDateInBranchTz,
        reason: reservationDate === currentDateInBranchTz ? "matched" : "not_current_branch_date",
        reservationDate,
        currentDateInBranchTz,
        timezone,
    };
}

/**
 * Notify branch Hosts when a customer creates or cancels a table reservation for the current branch date.
 */
async function notifyHostsOnReservationEvent({
    owner,
    reservation,
    ownerReservationId = null,
    eventType = "created",
    reason = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !reservation || reservation.branchid == null) {
        return { skipped: true, reason: "missing_reservation_context" };
    }

    const dateCheck = await isReservationForCurrentBranchDate({
        owner,
        reservation,
        ownerDbConnection,
    });
    if (!dateCheck.matches) {
        return {
            skipped: true,
            reason: dateCheck.reason || "not_current_branch_date",
            reservationDate: dateCheck.reservationDate || "",
            currentDateInBranchTz: dateCheck.currentDateInBranchTz || "",
            timezone: dateCheck.timezone || "",
        };
    }

    const summary = buildReservationSummary(reservation, ownerReservationId);
    const isCancelled = eventType === "cancelled";

    const title = isCancelled
        ? `Reservation #${summary.resNo} Cancelled`.trim()
        : `New Table Reservation #${summary.resNo}`.trim();
    const body = isCancelled
        ? `${summary.customerName} cancelled reservation${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}${reason ? ` (${reason})` : ""}.`
        : `${summary.customerName}${summary.guestCount ? ` (${summary.guestCount})` : ""} requested ${summary.tableInfo || "a table"}${summary.scheduleInfo ? ` for ${summary.scheduleInfo}` : ""}.`;

    return dispatchEmployeeNotifications({
        owner,
        branchId: reservation.branchid,
        roles: ["Host"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title,
        body,
        type: "RESERVATION",
        inAppUrl: summary.resolvedReservationId ? `/ReservationDetails/${summary.resolvedReservationId}` : "/Reservations",
        data: {
            type: isCancelled ? "RESERVATION_CANCELLED" : "RESERVATION_NEW",
            screen: "ReservationDetails",
            reservationId: summary.resolvedReservationId,
            _id: summary.resolvedReservationId,
            reservationid: summary.resNo,
            customerName: summary.customerName,
            tableNo: reservation.tableno ? String(reservation.tableno) : "",
            reservationDate: reservation.reservationdate || "",
            reservationTime: reservation.reservationtime || "",
            branchId: String(reservation.branchid),
            tag: `host_reservation_${summary.resolvedReservationId}_${eventType}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyHostsOnReservationEvent",
    });
}

/**
 * Notify involved branch staff when an order, KOT, or item is cancelled.
 */
async function notifyStaffOnOrderCancelled({
    owner,
    order,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    cancelReason = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const employeeIds = [];
    if (order.employeeid != null) employeeIds.push(order.employeeid);
    if (order.assignedDriverId != null) employeeIds.push(order.assignedDriverId);

    let title = `Order #${snap.orderNo || "-"} Cancelled`;
    let subject = `Order #${snap.orderNo || "-"}`;
    if (cancelScope === "kot" && cancelledKot?.kotNo != null) {
        title = `KOT #${cancelledKot.kotNo} Cancelled (Order #${snap.orderNo || "-"})`;
        subject = `KOT #${cancelledKot.kotNo} in Order #${snap.orderNo || "-"}`;
    } else if (cancelScope === "item" && cancelledItem?.itemname) {
        title = `Item Cancelled (Order #${snap.orderNo || "-"})`;
        subject = `"${cancelledItem.itemname}" in Order #${snap.orderNo || "-"}`;
    }
    const reasonSuffix = cancelReason ? ` Reason: ${cancelReason}` : "";
    const body = `${subject} (${snap.orderTypeLabel}) has been cancelled.${reasonSuffix}`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier", "Head Chef"],
        employeeIds,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnOrderCancelled",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            let screen = "OrderDetail";
            if (roleLower === "cashier" || roleLower === "pos operator" || roleLower === "delivery driver") screen = "OrderDetail_Cashier";
            else if (roleLower === "head chef") screen = "Kitchen";
            else if (roleLower === "chef") screen = "MyAssignments";
            return {
                title,
                body,
                type: cancelScope === "order" ? "ORDER" : "KOT",
                inAppUrl: snap.orderId ? `/${screen}/${snap.orderId}` : "/Order",
                data: {
                    type: "ORDER_CANCELLED",
                    cancelScope,
                    screen,
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    kotNo: cancelledKot?.kotNo != null ? String(cancelledKot.kotNo) : "",
                    orderType: snap.orderType,
                    tableNo: snap.tableNo,
                    branchId: snap.branchId,
                    tag: `staff_cancelled_${snap.orderId}_${cancelScope}_${cancelledKot?.kotNo || ""}`,
                },
            };
        },
    });
}

/**
 * Notify all Super Admins that an Owner has successfully subscribed to a new plan.
 *
 * @param {Object} adminDb - Mongoose connection to the Admin DB
 * @param {Object} details
 * @param {string} details.ownerName
 * @param {string} details.ownerEmail
 * @param {string} details.planName
 * @param {number|string} details.amount
 * @param {string} details.currencySymbol
 * @param {string} details.invoiceNumber
 */
async function notifySuperAdminsOnSubscription(adminDb, details = {}) {
    try {
        const symbol = details.currencySymbol || "$";
        const formattedAmount = details.amount !== undefined ? `${symbol}${Number(details.amount).toFixed(2)}` : "";
        const ownerDisplay = details.ownerName || details.ownerEmail || "A restaurant owner";

        const title = "New Subscription Purchased! 🚀";
        const body = `${ownerDisplay} has subscribed to "${details.planName || "Plan"}" (${formattedAmount}).`;

        // 1. Save in-app notification in database for Super Admins
        try {
            const NotificationModel = Notification(adminDb);
            await NotificationModel.create({
                recipientType: "Admin",
                recipientId: "admin",
                title,
                body,
                type: "SUBSCRIPTION",
                url: "/Reports/SubscriptionHistory",
                data: {
                    ownerName: details.ownerName || "",
                    ownerEmail: details.ownerEmail || "",
                    planName: details.planName || "",
                    amount: String(details.amount || 0),
                    invoiceNumber: details.invoiceNumber || "",
                },
                isRead: false,
                createdAt: new Date().toISOString(),
            });
        } catch (saveErr) {
            console.error("[Notification] Error saving admin in-app notification:", saveErr.message || saveErr);
        }

        // 2. Dispatch FCM Web Push to Super Admins (if tokens exist)
        if (!adminDb) return;
        const AdminModel = Admin(adminDb);
        const adminDocs = await AdminModel.find({ "fcmTokens.0": { $exists: true } });

        const allAdminTokens = [];
        for (const doc of adminDocs) {
            const validDocTokens = await resolveActiveFcmTokens({
                doc,
                Model: AdminModel,
                allowManagerAuthTokens: false,
                strictPerEntryAuth: false,
            });
            allAdminTokens.push(...validDocTokens);
        }

        const uniqueAdminTokens = [...new Set(allAdminTokens)];
        if (uniqueAdminTokens.length === 0) {
            return;
        }

        const result = await sendWebPushNotification({
            tokens: uniqueAdminTokens,
            title,
            body,
            icon: DEFAULT_NOTIFICATION_ICON,
            url: buildAdminPanelUrl("/Reports/SubscriptionHistory"),
            data: {
                type: "ADMIN_NEW_SUBSCRIPTION",
                ownerName: details.ownerName || "",
                ownerEmail: details.ownerEmail || "",
                planName: details.planName || "",
                amount: String(details.amount || 0),
                invoiceNumber: details.invoiceNumber || "",
            },
        });

        // Cleanup stale tokens from admin docs if any
        if (result.staleTokens && result.staleTokens.length > 0) {
            for (const doc of adminDocs) {
                await pruneFcmTokens(doc, AdminModel, result.staleTokens);
            }
        }
    } catch (err) {
        console.error("[FCM] Error notifying super admins:", err.message || err);
    }
}

async function notifySuperAdminsOnSubscriptionCancellation(adminDb, details = {}) {
    try {
        const ownerDisplay = details.ownerName || details.ownerEmail || "A restaurant owner";
        const title = "Subscription Cancelled ⚠️";
        const body = `${ownerDisplay} has cancelled their subscription for "${details.planName || "Plan"}".`;

        // 1. Save in-app notification in database for Super Admins
        try {
            const NotificationModel = Notification(adminDb);
            await NotificationModel.create({
                recipientType: "Admin",
                recipientId: "admin",
                title,
                body,
                type: "SUBSCRIPTION",
                url: "/Reports/SubscriptionHistory",
                data: {
                    ownerName: details.ownerName || "",
                    ownerEmail: details.ownerEmail || "",
                    planName: details.planName || "",
                    invoiceNumber: details.invoiceNumber || "",
                    type: "ADMIN_SUBSCRIPTION_CANCELLED",
                },
                isRead: false,
                createdAt: new Date().toISOString(),
            });
        } catch (saveErr) {
            console.error("[Notification] Error saving admin in-app notification on cancellation:", saveErr.message || saveErr);
        }

        // 2. Dispatch FCM Web Push to Super Admins (if tokens exist)
        if (!adminDb) return;
        const AdminModel = Admin(adminDb);
        const adminDocs = await AdminModel.find({ "fcmTokens.0": { $exists: true } });

        const allAdminTokens = [];
        for (const doc of adminDocs) {
            const validDocTokens = await resolveActiveFcmTokens({
                doc,
                Model: AdminModel,
                allowManagerAuthTokens: false,
                strictPerEntryAuth: false,
            });
            allAdminTokens.push(...validDocTokens);
        }

        const uniqueAdminTokens = [...new Set(allAdminTokens)];
        if (uniqueAdminTokens.length === 0) {
            return;
        }

        const result = await sendWebPushNotification({
            tokens: uniqueAdminTokens,
            title,
            body,
            icon: DEFAULT_NOTIFICATION_ICON,
            url: buildAdminPanelUrl("/Reports/SubscriptionHistory"),
            data: {
                type: "ADMIN_SUBSCRIPTION_CANCELLED",
                ownerName: details.ownerName || "",
                ownerEmail: details.ownerEmail || "",
                planName: details.planName || "",
                invoiceNumber: details.invoiceNumber || "",
            },
        });

        if (result.staleTokens && result.staleTokens.length > 0) {
            for (const doc of adminDocs) {
                await pruneFcmTokens(doc, AdminModel, result.staleTokens);
            }
        }
    } catch (err) {
        console.error("[FCM] Error notifying super admins of subscription cancellation:", err.message || err);
    }
}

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

function formatOrderItemLabel(item) {
    if (!item || !item.itemname) return "";
    const qty = Number(item.qty) || 1;
    return qty > 1 ? `${item.itemname} (x${qty})` : String(item.itemname);
}

function formatOrderItemsSummary(items = [], maxVisible = 5) {
    const formatted = (Array.isArray(items) ? items : [])
        .map(formatOrderItemLabel)
        .filter(Boolean);

    if (formatted.length === 0) return "";
    if (formatted.length <= maxVisible) return formatted.join(", ");
    return `${formatted.slice(0, maxVisible).join(", ")} +${formatted.length - maxVisible} more`;
}

function buildCustomerOrderRouteContext({ order, customerOrderId = null, subdomain = "" }) {
    const orderIdStr = order?._id ? String(order._id) : "";
    const customerOrderIdStr = customerOrderId ? String(customerOrderId) : "";
    const orderNoStr = order?.orderno != null ? String(order.orderno) : "";
    const orderNoLabel = orderNoStr ? `#${orderNoStr}` : "";
    const businessLabel = order?.businessname ? ` at ${order.businessname}` : "";
    const rawPath = customerOrderIdStr ? `/orderdetails/${customerOrderIdStr}` : "/orders";
    const { fullUrl, path } = buildCustomerWebsiteUrl(subdomain, rawPath);

    return {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    };
}

function formatOrderTotalForCustomer(order = {}) {
    return formatCurrencyAmount(order?.totalprice || 0, {
        currencysymbol: order?.currencysymbol || "$",
        currencyposition: normalizeCurrencyPosition(order?.currencyposition),
        decimal: order?.decimal,
        thousandseparator: order?.thousandseparator,
        decimalseparator: order?.decimalseparator,
    });
}

/**
 * Build customer notification title and body for cancelled order items without exposing KOT numbers.
 */
function buildItemCancellationMessage({
    itemsText,
    itemCount = 1,
    orderNoLabel = "",
    businessLabel = "",
    allKotsCancelled = false,
    reasonSuffix = "",
}) {
    const isPlural = itemCount > 1;
    const noun = isPlural ? "Items" : "Item";

    if (itemsText) {
        if (allKotsCancelled) {
            return {
                title: `${noun} & Order ${orderNoLabel} Cancelled`.trim(),
                body: `${itemsText} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "were" : "was"} cancelled, so your entire order is now cancelled.${reasonSuffix}`,
            };
        }
        return {
            title: `${noun} Cancelled - Order ${orderNoLabel}`.trim(),
            body: `${itemsText} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been cancelled.${reasonSuffix}`,
        };
    }

    if (allKotsCancelled) {
        return {
            title: `Order ${orderNoLabel} Cancelled`.trim(),
            body: `Your order ${orderNoLabel}${businessLabel} has been cancelled.${reasonSuffix}`,
        };
    }

    return {
        title: `Items Cancelled - Order ${orderNoLabel}`.trim(),
        body: `Items in your order ${orderNoLabel}${businessLabel} have been cancelled.${reasonSuffix}`,
    };
}

function buildCustomerCancellationPayload({
    order,
    customerOrderId = null,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    allKotsCancelled = false,
    cancelReason = "",
    subdomain = "",
}) {
    const normalizedScope = ["item", "kot", "order"].includes(cancelScope) ? cancelScope : "order";
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });
    const trimmedReason = String(cancelReason || order?.cancelreason || "").trim();
    const reasonSuffix = trimmedReason ? ` Reason: ${trimmedReason}` : "";

    let type = "order_cancelled";
    let title = `Order ${orderNoLabel} Cancelled`.trim();
    let body = `Your order ${orderNoLabel}${businessLabel} has been cancelled.${reasonSuffix}`;
    let resolvedItemName = cancelledItem?.itemname ? String(cancelledItem.itemname) : "";

    if (normalizedScope === "item") {
        type = "order_item_cancelled";
        const itemLabel = formatOrderItemLabel(cancelledItem) || "Order item";
        ({ title, body } = buildItemCancellationMessage({
            itemsText: itemLabel,
            itemCount: 1,
            orderNoLabel,
            businessLabel,
            allKotsCancelled,
            reasonSuffix,
        }));
    } else if (normalizedScope === "kot") {
        type = "kot_cancelled";
        const allKotItems = Array.isArray(cancelledKot?.kotItems) ? cancelledKot.kotItems : [];
        const matchedCancelledItems = cancelledKot?.cancelledat
            ? allKotItems.filter((item) => item.itemStatus === "Cancelled" && item.cancelledat === cancelledKot.cancelledat)
            : allKotItems.filter((item) => item.itemStatus === "Cancelled");
        const cancelledKotItems = matchedCancelledItems.length > 0
            ? matchedCancelledItems
            : allKotItems.filter((item) => item.itemStatus === "Cancelled");
        const itemsSummary = formatOrderItemsSummary(cancelledKotItems);
        if (!resolvedItemName && itemsSummary) {
            resolvedItemName = itemsSummary;
        }

        ({ title, body } = buildItemCancellationMessage({
            itemsText: itemsSummary,
            itemCount: cancelledKotItems.length,
            orderNoLabel,
            businessLabel,
            allKotsCancelled,
            reasonSuffix,
        }));
    }

    const kotNoStr = cancelledKot?.kotNo != null ? String(cancelledKot.kotNo) : "";
    const itemIdStr = cancelledItem?._id ? String(cancelledItem._id) : "";

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type,
            cancelScope: normalizedScope,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            itemId: itemIdStr,
            itemName: resolvedItemName,
            cancelReason: trimmedReason,
            orderCancelled: allKotsCancelled || normalizedScope === "order" ? "true" : "false",
            path,
            url: fullUrl,
            tag: `customer_cancel_${normalizedScope}_${orderIdStr || orderNoStr}_${kotNoStr}_${itemIdStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an order is completed.
 */
function buildCustomerCompletionPayload({
    order,
    customerOrderId = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    return {
        title: `Order ${orderNoLabel} Completed`.trim(),
        body: `Your order ${orderNoLabel}${businessLabel} has been completed. Thank you for ordering with us!`,
        url: fullUrl,
        data: {
            type: "order_completed",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: "Completed",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            path,
            url: fullUrl,
            tag: `customer_order_completed_${orderIdStr || orderNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when a delivery driver is assigned to an order.
 */
function buildCustomerDriverAssignedPayload({
    order,
    customerOrderId = null,
    driverName = "",
    driverId = null,
    isReassigned = false,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });
    const cleanDriverName = String(driverName || order?.assignedDriverName || "").trim();
    const driverSubject = cleanDriverName || "A delivery driver";
    const resolvedDriverId = driverId != null
        ? String(driverId)
        : (order?.assignedDriverId != null ? String(order.assignedDriverId) : "");

    const title = isReassigned
        ? `Delivery Driver Updated - Order ${orderNoLabel}`.trim()
        : `Delivery Driver Assigned - Order ${orderNoLabel}`.trim();
    const body = isReassigned
        ? `${driverSubject} is now assigned to deliver your order ${orderNoLabel}${businessLabel}.`
        : `${driverSubject} has been assigned to deliver your order ${orderNoLabel}${businessLabel}.`;

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type: "order_driver_assigned",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: "Driver Assigned",
            orderType: order?.ordertype ? String(order.ordertype) : "Delivery",
            driverId: resolvedDriverId,
            driverName: cleanDriverName || "Delivery Driver",
            isReassigned: isReassigned ? "true" : "false",
            path,
            url: fullUrl,
            tag: `customer_driver_assigned_${orderIdStr || orderNoStr}_${resolvedDriverId}_${isReassigned ? "reassign" : "assign"}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when a KOT reaches Ready to Serve or Completed on the KOT page.
 */
function buildCustomerKotStatusPayload({
    order,
    customerOrderId = null,
    kot = null,
    kotStatus = "",
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanStatus = String(kotStatus || kot?.kotStatus || "").trim();
    const isCompleted = cleanStatus.toLowerCase() === "completed";
    const kotNoStr = kot?.kotNo != null ? String(kot.kotNo) : "";
    const allKotItems = Array.isArray(kot?.kotItems) ? kot.kotItems : [];
    const activeKotItems = allKotItems.filter(
        (item) => String(item?.itemStatus || "").toLowerCase() !== "cancelled" && !item?.cancelledat
    );
    const itemsSummary = formatOrderItemsSummary(activeKotItems);
    const isPlural = activeKotItems.length > 1;

    const type = isCompleted ? "kot_completed" : "kot_ready_to_serve";
    const title = isCompleted
        ? `Items Completed - Order ${orderNoLabel}`.trim()
        : `Ready to Serve - Order ${orderNoLabel}`.trim();

    let body;
    if (isCompleted) {
        body = itemsSummary
            ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been completed.`
            : `Items in your order ${orderNoLabel}${businessLabel} have been completed.`;
    } else {
        body = itemsSummary
            ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "are" : "is"} ready to serve.`
            : `Your order ${orderNoLabel}${businessLabel} is ready to serve.`;
    }

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            kotStatus: cleanStatus || (isCompleted ? "Completed" : "Ready to Serve"),
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            itemName: itemsSummary,
            path,
            url: fullUrl,
            tag: `customer_${type}_${orderIdStr || orderNoStr}_${kotNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an Owner Panel POS order is created for a Customer.
 */
function buildCustomerPosOrderPayload({
    order,
    customerOrderId = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const orderType = order?.ordertype ? String(order.ordertype).trim() : "";
    const tableNos = (Array.isArray(order?.areatabledetails) ? order.areatabledetails : [])
        .flatMap((area) => (Array.isArray(area?.tables) ? area.tables : []))
        .map((t) => t?.tableno)
        .filter(Boolean)
        .join(", ");
    const orderTypeLabel = orderType === "Dine-in" && tableNos
        ? `${orderType} (Table ${tableNos})`
        : orderType;

    const firstKotItems = Array.isArray(order?.kotDetails?.[0]?.kotItems)
        ? order.kotDetails[0].kotItems
        : [];
    const itemCount = firstKotItems.reduce((sum, item) => sum + (Number(item?.qty) || 1), 0);
    const itemSummary = itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "";
    const formattedTotal = formatOrderTotalForCustomer(order);
    const summaryDetails = [itemSummary, formattedTotal].filter(Boolean).join(" • ");
    const orderTypePrefix = orderTypeLabel ? `${orderTypeLabel} ` : "";

    return {
        title: `Order ${orderNoLabel} Created`.trim(),
        body: `Your ${orderTypePrefix}order ${orderNoLabel}${businessLabel}${summaryDetails ? ` (${summaryDetails})` : ""} has been created.`,
        url: fullUrl,
        data: {
            type: "pos_order_created",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "Pending",
            orderType,
            tableNo: tableNos,
            paymentMethod: order?.paymentmethod ? String(order.paymentmethod) : "",
            paymentStatus: order?.paymentstatus ? String(order.paymentstatus) : "",
            totalPrice: order?.totalprice != null ? String(order.totalprice) : "0",
            formattedTotal,
            itemCount: String(itemCount),
            path,
            url: fullUrl,
            tag: `customer_pos_order_${orderIdStr || orderNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an order's payment status is updated in the Owner Panel.
 */
function buildCustomerPaymentStatusPayload({
    order,
    customerOrderId = null,
    previousPaymentStatus = "",
    paymentStatus = "",
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanPaymentStatus = String(paymentStatus || order?.paymentstatus || "").trim() || "Updated";
    const formattedTotal = formatOrderTotalForCustomer(order);
    const isPaid = cleanPaymentStatus.toLowerCase() === "paid";

    const title = isPaid
        ? `Payment Received - Order ${orderNoLabel}`.trim()
        : `Payment Status Updated - Order ${orderNoLabel}`.trim();
    const body = isPaid
        ? `Your payment${formattedTotal ? ` of ${formattedTotal}` : ""} for order ${orderNoLabel}${businessLabel} has been marked as Paid.`
        : `Payment status for your order ${orderNoLabel}${businessLabel} has been updated to ${cleanPaymentStatus}.`;

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type: "order_payment_updated",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            previousPaymentStatus: String(previousPaymentStatus || ""),
            paymentStatus: cleanPaymentStatus,
            paymentMethod: order?.paymentmethod ? String(order.paymentmethod) : "",
            formattedTotal,
            path,
            url: fullUrl,
            tag: `customer_payment_status_${orderIdStr || orderNoStr}_${cleanPaymentStatus.toLowerCase()}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when additional items are added to an existing order.
 */
function buildCustomerOrderItemsAddedPayload({
    order,
    customerOrderId = null,
    addedItems = [],
    kotNo = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const safeAddedItems = Array.isArray(addedItems) ? addedItems : [];
    const itemsSummary = formatOrderItemsSummary(safeAddedItems);
    const totalAddedQty = safeAddedItems.reduce((sum, item) => sum + (Number(item?.qty || item?.quantity) || 1), 0);
    const formattedTotal = formatOrderTotalForCustomer(order);
    const kotNoStr = kotNo != null ? String(kotNo) : "";
    const subject = itemsSummary
        ? `${itemsSummary}`
        : `${totalAddedQty || "New"} item${totalAddedQty === 1 ? "" : "s"}`;

    return {
        title: `Items Added - Order ${orderNoLabel}`.trim(),
        body: `${subject} added to your order ${orderNoLabel}${businessLabel}.${formattedTotal ? ` Updated total: ${formattedTotal}.` : ""}`,
        url: fullUrl,
        data: {
            type: "order_items_added",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            addedItemCount: String(totalAddedQty),
            itemName: itemsSummary,
            formattedTotal,
            path,
            url: fullUrl,
            tag: `customer_order_items_added_${orderIdStr || orderNoStr}_${kotNoStr || Date.now()}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when KOT item(s) in an order are marked Completed.
 */
function buildCustomerOrderItemsCompletedPayload({
    order,
    customerOrderId = null,
    completedItems = [],
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const safeItems = Array.isArray(completedItems) ? completedItems : [];
    const itemsSummary = formatOrderItemsSummary(safeItems);
    const isPlural = safeItems.length > 1;
    const body = itemsSummary
        ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been completed.`
        : `Item in your order ${orderNoLabel}${businessLabel} has been completed.`;

    return {
        title: `${isPlural ? "Items Completed" : "Item Completed"} - Order ${orderNoLabel}`.trim(),
        body,
        url: fullUrl,
        data: {
            type: "order_items_completed",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            itemName: itemsSummary,
            path,
            url: fullUrl,
            tag: `customer_order_items_completed_${orderIdStr || orderNoStr}_${safeItems.map((i) => i?._id || i?.itemname || "").join("_")}`,
        },
    };
}

const CUSTOMER_DELIVERY_STATUS_CONFIG = {
    "On the Way": {
        type: "order_on_the_way",
        titleSuffix: "On the Way",
        buildBody: ({ driverName, orderDisplay, businessLabel }) => {
            const driverSubject = driverName ? `Driver ${driverName}` : "Your delivery driver";
            return `${driverSubject} is on the way with your order${orderDisplay}${businessLabel}.`;
        },
    },
    "Delivered": {
        type: "order_delivered",
        titleSuffix: "Delivered",
        buildBody: ({ driverName, orderDisplay, businessLabel }) => {
            const deliveredBy = driverName ? ` by ${driverName}` : "";
            return `Your order${orderDisplay}${businessLabel} has been delivered${deliveredBy}. Enjoy your meal!`;
        },
    },
};

/**
 * Build customer notification payload for Delivery Driver status updates ("On the Way", "Delivered").
 */
function buildCustomerDeliveryStatusPayload({
    order,
    customerOrderId = null,
    orderStatus = "",
    driverName = "",
    subdomain = "",
}) {
    const normalizedStatus = String(orderStatus || order?.orderstatus || "").trim();
    const statusConfig = CUSTOMER_DELIVERY_STATUS_CONFIG[normalizedStatus];
    if (!statusConfig) {
        return null;
    }

    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanDriverName = String(driverName || order?.assigneddrivername || "").trim();
    const orderDisplay = orderNoLabel ? ` ${orderNoLabel}` : "";

    return {
        title: ["Order", orderNoLabel, statusConfig.titleSuffix].filter(Boolean).join(" "),
        body: statusConfig.buildBody({ driverName: cleanDriverName, orderDisplay, businessLabel }),
        url: fullUrl,
        data: {
            type: statusConfig.type,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: normalizedStatus,
            orderType: order?.ordertype ? String(order.ordertype) : "",
            driverName: cleanDriverName,
            path,
            url: fullUrl,
            tag: `customer_${statusConfig.type}_${orderIdStr || orderNoStr}`,
        },
    };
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
async function dispatchCustomerOrderNotification({
    order,
    customer = null,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    buildPayload,
    logLabel = "dispatchCustomerOrderNotification",
} = {}) {
    return dispatchCustomerNotification({
        sourceDoc: order || customerOrder,
        customer,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: "/orders",
        logLabel,
        resolveEntityId: async ({ resolvedCustomerDb, targetCustomerId }) => {
            if (customerOrder?._id) return String(customerOrder._id);
            if (order?.orderno == null) return null;
            const CustomerOrderModel = resolvedCustomerDb.models?.CustomerOrder
                || resolvedCustomerDb.model("CustomerOrder", CustomerOrderSchema);
            const matchedOrder = await CustomerOrderModel.findOne({
                ownerid: order.ownerid,
                branchid: order.branchid,
                orderno: Number(order.orderno),
                customerid: targetCustomerId,
            }).select("_id").lean();
            return matchedOrder?._id ? String(matchedOrder._id) : null;
        },
        buildPayload: ({ entityId, subdomain }) => buildPayload({ customerOrderId: entityId, subdomain }),
    });
}

/**
 * Send a Web Push and in-app notification to a Customer when
 * an order item, KOT, or entire order is cancelled.
 */
async function notifyCustomerOnOrderCancellation({
    order,
    customerOrder = null,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    allKotsCancelled = false,
    cancelReason = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    notifyCustomerOnWhatsAppOrderCancelled({
        order,
        customerOrder,
        cancelScope,
        cancelledKot,
        cancelledItem,
        allKotsCancelled,
        cancelReason,
        owner,
        ownerDbConnection,
        customerDb,
    }).catch((waErr) => {
        console.error("[WhatsApp] Error notifying customer on order cancellation:", waErr.message || waErr);
    });

    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderCancellation",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerCancellationPayload({
            order,
            customerOrderId,
            cancelScope,
            cancelledKot,
            cancelledItem,
            allKotsCancelled,
            cancelReason,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, cancelScope };
}

/**
 * Send a push and in-app notification to a Customer when an order is completed in the Owner Panel.
 */
async function notifyCustomerOnOrderCompletion({
    order,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    notifyCustomerOnWhatsAppOrderCompleted({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
    }).catch((waErr) => {
        console.error("[WhatsApp] Error notifying customer on order completion:", waErr.message || waErr);
    });

    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderCompletion",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerCompletionPayload({
            order,
            customerOrderId,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: "Completed" };
}

/**
 * Send a push and in-app notification to a Customer when a delivery driver is assigned in the Owner Panel.
 */
async function notifyCustomerOnDriverAssigned({
    order,
    customerOrder = null,
    driverName = "",
    driverId = null,
    isReassigned = false,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnDriverAssigned",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerDriverAssignedPayload({
            order,
            customerOrderId,
            driverName,
            driverId,
            isReassigned,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: "Driver Assigned", driverId, driverName };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * a KOT reaches Ready to Serve or Completed on the Owner Panel KOT page.
 */
async function notifyCustomerOnKotStatusUpdate({
    order,
    customerOrder = null,
    kot = null,
    kotStatus = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const cleanStatus = String(kotStatus || kot?.kotStatus || "").trim();
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnKotStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerKotStatusPayload({
            order,
            customerOrderId,
            kot,
            kotStatus: cleanStatus,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, kotStatus: cleanStatus, kotNo: kot?.kotNo ?? null };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * a POS order is created for them in the Owner Panel.
 */
async function notifyCustomerOnPosOrderCreated({
    order,
    customer = null,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnPosOrderCreated",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerPosOrderPayload({
            order,
            customerOrderId,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: order?.orderstatus || "Pending" };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * their order's payment status is updated in the Owner Panel.
 */
async function notifyCustomerOnPaymentStatusUpdate({
    order,
    customerOrder = null,
    previousPaymentStatus = "",
    paymentStatus = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const cleanPaymentStatus = String(paymentStatus || order?.paymentstatus || "").trim();
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnPaymentStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerPaymentStatusPayload({
            order,
            customerOrderId,
            previousPaymentStatus,
            paymentStatus: cleanPaymentStatus,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, paymentStatus: cleanPaymentStatus };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * additional items are added to their existing order.
 */
async function notifyCustomerOnOrderItemsAdded({
    order,
    customer = null,
    customerOrder = null,
    addedItems = [],
    kotNo = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderItemsAdded",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerOrderItemsAddedPayload({
            order,
            customerOrderId,
            addedItems,
            kotNo,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, kotNo };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * individual KOT items in their order are marked Completed.
 */
async function notifyCustomerOnOrderItemsCompleted({
    order,
    customer = null,
    customerOrder = null,
    completedItems = [],
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderItemsCompleted",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerOrderItemsCompletedPayload({
            order,
            customerOrderId,
            completedItems,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, itemCount: Array.isArray(completedItems) ? completedItems.length : 0 };
}

/**
 * Notify customer across In-App, Website FCM, and Customer App Expo push
 * when Delivery Driver updates order status to "On the Way" or "Delivered".
 */
async function notifyCustomerOnDeliveryStatusUpdate({
    order,
    customerOrder = null,
    orderStatus = "",
    driverName = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const normalizedStatus = String(orderStatus || order?.orderstatus || "").trim();
    if (!CUSTOMER_DELIVERY_STATUS_CONFIG[normalizedStatus]) {
        return { skipped: true, reason: "unsupported_delivery_status" };
    }

    if (normalizedStatus === "Delivered") {
        notifyCustomerOnWhatsAppOrderDelivered({
            order,
            customerOrder,
            driverName,
            owner,
            ownerDbConnection,
            customerDb,
        }).catch((waErr) => {
            console.error("[WhatsApp] Error notifying customer on order delivery:", waErr.message || waErr);
        });
    }

    return dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnDeliveryStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) =>
            buildCustomerDeliveryStatusPayload({
                order,
                customerOrderId,
                orderStatus: normalizedStatus,
                driverName,
                subdomain,
            }),
    });
}

/**
 * Notify a Customer (Customer App & Customer Website) when a Host or Owner updates
 * their table reservation status to Confirmed, Rejected, No Show, or Seated.
 */
async function notifyCustomerOnReservationStatusUpdate({
    reservation,
    customerReservation = null,
    status = "",
    reason = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const statusKey = normalizeReservationStatusKey(status);
    const config = RESERVATION_STATUS_CONFIG[statusKey];
    if (!config) {
        return { skipped: true, reason: "unsupported_status" };
    }

    const summary = buildReservationSummary(reservation || customerReservation);

    return dispatchCustomerNotification({
        sourceDoc: reservation || customerReservation,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: "/reservation",
        logLabel: "notifyCustomerOnReservationStatusUpdate",
        resolveEntityId: async ({ resolvedCustomerDb, targetCustomerId }) => {
            if (customerReservation?._id) return String(customerReservation._id);
            if (reservation?.reservationid == null) return null;
            const CustomerResModel = CustomerTableReservation(resolvedCustomerDb);
            const matched = await CustomerResModel.findOne({
                customerid: targetCustomerId,
                reservationid: reservation.reservationid,
                businessid: reservation.businessid,
                fiscalyearid: reservation.fiscalyearid,
            }).select("_id").lean();
            return matched?._id ? String(matched._id) : null;
        },
        buildPayload: ({ entityId: customerReservationId, subdomain }) => {
            const relPath = customerReservationId
                ? `/reservation/${customerReservationId}`
                : "/reservation";
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, relPath);

            return {
                title: config.buildTitle(summary.resNo),
                body: config.buildBody({
                    tableInfo: summary.tableInfo,
                    scheduleInfo: summary.scheduleInfo,
                    branchSuffix: summary.branchSuffix,
                    reason: String(reason || reservation?.cancelreason || "").trim(),
                }),
                url: fullUrl,
                data: {
                    type: config.eventKey,
                    reservationId: customerReservationId || "",
                    reservationid: summary.resNo,
                    status: status || "",
                    tableNo: reservation?.tableno ? String(reservation.tableno) : "",
                    reservationDate: reservation?.reservationdate || "",
                    reservationTime: reservation?.reservationtime || "",
                    path: cleanPath,
                    url: fullUrl,
                    tag: `customer_reservation_${customerReservationId || summary.resNo || Date.now()}_${config.eventKey}`,
                },
            };
        },
    });
}

async function notifyWaitersOnTableCall({
    owner,
    branchId,
    tableNo,
    areaName = "",
    tableId = "",
    reason = "General Assistance",
    customerName = "",
    customerPhone = "",
    requestId = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || branchId == null || branchId === "") return;

    const tableLabel = tableNo ? `Table ${tableNo}` : "Table";
    const areaLabel = areaName ? ` (${areaName})` : "";
    const reasonLabel = reason ? `: ${reason}` : "";
    const title = `🔔 ${tableLabel}${areaLabel} - Waiter Requested`;
    const body = `${tableLabel} is requesting assistance${reasonLabel}. Tap to view.`;

    return await dispatchEmployeeNotifications({
        owner,
        branchId,
        roles: ["Waiter"],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        title,
        body,
        type: "WAITER_CALL",
        inAppUrl: "/Waiter",
        data: {
            type: "WAITER_CALL",
            tableNo: String(tableNo || ""),
            areaName: String(areaName || ""),
            tableId: String(tableId || ""),
            branchId: String(branchId),
            reason: String(reason || "General Assistance"),
            customerName: String(customerName || ""),
            customerPhone: String(customerPhone || ""),
            requestId: String(requestId || ""),
            createdAt: new Date().toISOString(),
        },
        logLabel: "notifyWaitersOnTableCall",
    });
}

const MEMBERSHIP_EVENT_COPY = {
    activated: {
        type: "MEMBERSHIP_ACTIVATED",
        title: (planName) => `${planName} Activated!`,
        body: ({ planName, businessName, memberCode }) =>
            `Your ${planName} pass (${memberCode}) at ${businessName} is now active.`,
    },
    scheduled: {
        type: "MEMBERSHIP_SCHEDULED",
        title: (planName) => `${planName} Scheduled`,
        body: ({ planName, businessName, memberCode }) =>
            `Your upcoming ${planName} pass (${memberCode}) at ${businessName} is scheduled.`,
    },
    renewed: {
        type: "MEMBERSHIP_RENEWED",
        title: (planName) => `${planName} Renewed`,
        body: ({ planName, businessName, expiryLabel }) =>
            `Your ${planName} at ${businessName} has been extended${expiryLabel ? ` until ${expiryLabel}` : ""}.`,
    },
    tier_upgraded: {
        type: "MEMBERSHIP_TIER_UPGRADED",
        title: (planName) => `Loyalty Tier Unlocked: ${planName}`,
        body: ({ planName, businessName, memberCode }) =>
            `Congrats! You unlocked ${planName} (${memberCode}) at ${businessName}.`,
    },
    renewal_reminder_7d: {
        type: "MEMBERSHIP_RENEWAL_REMINDER",
        title: (planName) => `${planName} Expires in 7 Days`,
        body: ({ planName, businessName, expiryLabel }) =>
            `Renew ${planName} at ${businessName} before ${expiryLabel || "expiry"} to keep your benefits.`,
    },
    renewal_reminder_1d: {
        type: "MEMBERSHIP_RENEWAL_REMINDER",
        title: (planName) => `${planName} Expires Tomorrow`,
        body: ({ planName, businessName }) =>
            `Final reminder: your ${planName} pass at ${businessName} expires within 24 hours.`,
    },
    refunded: {
        type: "MEMBERSHIP_REFUNDED",
        title: (planName) => `${planName} Payment Refunded`,
        body: ({ planName, businessName, amountLabel }) =>
            `Refund${amountLabel ? ` of ${amountLabel}` : ""} processed for ${planName} at ${businessName}.`,
    },
};

/**
 * Dispatches in-app notification + FCM push to a customer for membership lifecycle events.
 */
async function notifyCustomerOnMembershipEvent({
    membership,
    eventType = "activated",
    expiryLabel = "",
    amountLabel = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    if (!membership || membership.customerid == null) {
        return { skipped: true, reason: "no_customer_id" };
    }
    const cfg = MEMBERSHIP_EVENT_COPY[eventType] || MEMBERSHIP_EVENT_COPY.activated;
    const planName = membership.planname || "Membership";
    const businessName = membership.businessname || "Restaurant";
    const memberCode = membership.memberCode || "";
    const path = "/membership-history";

    return dispatchCustomerNotification({
        sourceDoc: membership,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: path,
        logLabel: `notifyCustomerOnMembershipEvent(${eventType})`,
        buildPayload: ({ subdomain }) => {
            const { fullUrl, path: cleanPath } = buildCustomerWebsiteUrl(subdomain, path);
            return {
                title: cfg.title(planName),
                body: cfg.body({ planName, businessName, memberCode, expiryLabel, amountLabel }),
                url: fullUrl,
                data: {
                    type: cfg.type,
                    eventType,
                    membershipId: String(membership.membershipid || ""),
                    memberCode: String(memberCode),
                    planName: String(planName),
                    path: cleanPath,
                    url: fullUrl,
                },
            };
        },
    });
}

module.exports = {
    notifyWaitersOnTableCall,
    notifyOwnerOnSubscription,
    notifyOwnerOnSubscriptionCancellation,
    notifyOwnerOnNewOrder,
    notifyOwnerOnReservationEvent,
    notifyOwnerOnInventoryStockAlert,
    notifyBranchStaffOnNewOrder,
    notifyBranchStaffOnOpenKot,
    notifyStaffOnOrderItemsAdded,
    notifyChefOnKotAssignment,
    notifyHeadChefOnItemReady,
    notifyStaffOnKotReady,
    notifyDriverOnOrderAssigned,
    notifyCashiersOnDeliveryStatusUpdate,
    notifyCashiersOnOrderCompleted,
    notifyHostsOnReservationEvent,
    notifyStaffOnOrderCancelled,
    notifySuperAdminsOnSubscription,
    notifySuperAdminsOnSubscriptionCancellation,
    notifyCustomerOnOrderCancellation,
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnDriverAssigned,
    notifyCustomerOnKotStatusUpdate,
    notifyCustomerOnPosOrderCreated,
    notifyCustomerOnPaymentStatusUpdate,
    notifyCustomerOnOrderItemsAdded,
    notifyCustomerOnOrderItemsCompleted,
    notifyCustomerOnDeliveryStatusUpdate,
    notifyCustomerOnReservationStatusUpdate,
    notifyCustomerOnMembershipEvent,
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
};