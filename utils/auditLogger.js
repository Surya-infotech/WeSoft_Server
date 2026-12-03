const AuditLog = require("../models/AdminPanel/System/auditlog-model");

/**
 * Universal Audit Logging Helper for SavoryOps Administrative Actions.
 *
 * Automatically captures administrator identity, client network details,
 * target resource state, and diff changes. Fail-safe design ensures that
 * errors during logging do not interrupt business logic.
 *
 * @param {import('express').Request} req - Express request object containing db and user context
 * @param {Object} options - Audit event details
 * @param {string} options.action - Action identifier (e.g. 'PLAN_PRICE_CHANGED', 'TENANT_STATUS_CHANGED')
 * @param {'Users' | 'Subscriptions' | 'Settings' | 'Security' | 'Exports' | 'System'} options.category - Action category
 * @param {string} options.description - Human-readable summary of the operation
 * @param {Object} [options.targetResource] - Resource operated on { resourceType, resourceId, resourceName }
 * @param {Object} [options.changes] - State diff { before, after }
 * @param {'success' | 'failed'} [options.status='success'] - Outcome of operation
 * @param {Object} [options.metadata] - Extra metadata (e.g. record counts, formats)
 */
/**
 * Formats an action string into proper Title Case with spaces (e.g. 'COUPON_STATUS_CHANGED' -> 'Coupon Status Changed').
 */
const formatActionTitleCase = (action) => {
    if (!action) return "Audit Event";
    return String(action)
        .replace(/_/g, " ")
        .toLowerCase()
        .replace(/\b[a-z]/g, (c) => c.toUpperCase())
        .trim();
};

async function logAuditEvent(req, options = {}) {
    try {
        if (!req || !req.db) {
            console.warn("[AuditLogger] Skipped: req.db is missing");
            return null;
        }

        const {
            action,
            category = "Settings",
            description,
            targetResource = {},
            changes = {},
            status = "success",
            metadata = {},
        } = options;

        if (!action || !description) {
            console.warn("[AuditLogger] Skipped: action and description are required");
            return null;
        }

        const VALID_CATEGORIES = ["Users", "Subscriptions", "Settings", "Security", "Exports", "System"];
        const sanitizedCategory = VALID_CATEGORIES.includes(category) ? category : "System";

        // 1. Resolve Admin identity
        const user = req.user || {};
        const adminId = user.adminid ?? user._id ?? user.id ?? null;
        const adminEmail = user.email || (req.headers["x-admin-email"] || "admin@savoryops.com");
        const adminName = (user.adminfirstname || user.adminlastname)
            ? `${user.adminfirstname || ""} ${user.adminlastname || ""}`.trim()
            : user.name || "Super Admin";

        // 2. Resolve Client IP and User Agent
        let ipAddress = req.headers["x-client-ip"]
            || (req.headers["x-forwarded-for"] ? req.headers["x-forwarded-for"].split(",")[0].trim() : null)
            || req.headers["x-real-ip"]
            || req.headers["cf-connecting-ip"]
            || req.socket?.remoteAddress
            || req.ip
            || "127.0.0.1";

        // Clean IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)
        if (typeof ipAddress === "string" && ipAddress.startsWith("::ffff:")) {
            ipAddress = ipAddress.replace("::ffff:", "");
        }

        // If local loopback (::1 or 127.0.0.1), attempt to resolve the real IP from the admin's login activity
        if (ipAddress === "::1" || ipAddress === "127.0.0.1" || ipAddress === "localhost") {
            try {
                const LoginActivityModel = req.db.models?.AdminLoginActivity
                    || req.db.model("AdminLoginActivity", require("../models/AdminPanel/System/Setting/loginactivity-model"));
                const query = adminId ? { adminid: adminId } : {};
                const lastActivity = await LoginActivityModel.findOne(query).sort({ loginacitivityid: -1 }).select("ipaddress").lean();
                if (lastActivity && lastActivity.ipaddress && lastActivity.ipaddress !== "::1" && lastActivity.ipaddress !== "Unknown") {
                    ipAddress = lastActivity.ipaddress;
                } else {
                    ipAddress = "127.0.0.1";
                }
            } catch {
                ipAddress = "127.0.0.1";
            }
        }
        const userAgent = req.headers["user-agent"] || "SavoryOps Admin Client";

        // 3. Obtain AuditLog Model and sequential auditId
        const AuditLogModel = AuditLog(req.db);
        const latestLog = await AuditLogModel.findOne().sort({ auditId: -1 }).select("auditId").lean();
        const nextAuditId = latestLog && typeof latestLog.auditId === "number" ? latestLog.auditId + 1 : 1;

        // 4. Construct and save the audit record
        const logEntry = new AuditLogModel({
            auditId: nextAuditId,
            action: formatActionTitleCase(action),
            category: sanitizedCategory,
            description,
            performedBy: {
                adminId,
                adminEmail,
                adminName,
                ipAddress,
                userAgent,
            },
            targetResource: {
                resourceType: targetResource.resourceType || "System",
                resourceId: targetResource.resourceId || null,
                resourceName: targetResource.resourceName || "",
            },
            changes: {
                before: changes.before || null,
                after: changes.after || null,
            },
            status,
            metadata,
            createdAt: new Date().toISOString(),
        });

        const saved = await logEntry.save();
        return saved;
    } catch (err) {
        // Logging should never crash the main application request
        console.error("[AuditLogger] Failed to record audit log:", err.message);
        return null;
    }
}

module.exports = {
    logAuditEvent,
};
