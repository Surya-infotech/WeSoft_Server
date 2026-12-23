const AuditLog = require("../../../models/AdminPanel/System/auditlog-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");
const moment = require("moment-timezone");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

/**
 * Resolves date format, time format, and timezone from Admin Panel MiscSetting.
 */
const getMiscDateTimeFormat = async (db) => {
    try {
        const MiscSettingModel = MiscSetting(db);
        const misc = await MiscSettingModel.findOne().lean();
        const timeZone = misc?.timeZone || "UTC";
        const dateFormat = misc?.dateFormat || "DD/MM/YYYY";
        const timeFormat = misc?.timeFormat || "hh:mm A";
        const fullFormat = `${dateFormat} ${timeFormat}`.trim();

        return {
            timeZone,
            dateFormat,
            timeFormat,
            fullFormat,
        };
    } catch (err) {
        console.error("Error reading MiscSetting:", err.message);
        return {
            timeZone: "UTC",
            dateFormat: "DD/MM/YYYY",
            timeFormat: "hh:mm A",
            fullFormat: "DD/MM/YYYY hh:mm A",
        };
    }
};

/**
 * Helper to parse a User-Agent string into friendly browser details and device name.
 */
const parseUserAgent = (ua) => {
    if (!ua || ua === "-" || ua === "Unknown") return { browserdetails: "-", device: "-" };
    if (!ua.includes("Mozilla/") && !ua.includes("Gecko/") && !ua.includes("AppleWebKit/")) {
        return { browserdetails: ua, device: "-" };
    }
    let browser = "Browser";
    let os = "";
    if (/windows/i.test(ua)) os = "Windows";
    else if (/macintosh|mac os x/i.test(ua)) os = "macOS";
    else if (/android/i.test(ua)) os = "Android";
    else if (/iphone|ipad|ipod/i.test(ua)) os = "iOS";
    else if (/linux/i.test(ua)) os = "Linux";

    let device;
    if (/tablet|ipad|playbook|silk/i.test(ua)) device = "Tablet";
    else if (/mobile|iphone|ipod|android/i.test(ua)) device = os ? `Mobile (${os})` : "Mobile";
    else device = os ? `Desktop (${os})` : "Desktop";

    if (/edg|edge/i.test(ua)) browser = "Edge";
    else if (/opr|opera/i.test(ua)) browser = "Opera";
    else if (/chrome|crios/i.test(ua)) browser = "Chrome";
    else if (/firefox|fxios/i.test(ua)) browser = "Firefox";
    else if (/safari/i.test(ua)) browser = "Safari";
    else if (/trident/i.test(ua)) browser = "Internet Explorer";

    const match = ua.match(/(chrome|crios|firefox|fxios|safari|edge|edg|opr|opera|version)\/?\s*(\d+)/i);
    const ver = match && match[2] ? ` v${match[2]}` : "";

    return {
        browserdetails: `${browser}${ver}`.trim(),
        device,
    };
};

/**
 * Formats date/time fields of an audit log record according to MiscSetting configuration.
 */
const formatAuditLogDates = (log, { timeZone, fullFormat, dateFormat, timeFormat }) => {
    const logObj = typeof log?.toObject === "function" ? log.toObject() : { ...log };
    const rawDate = logObj.createdAt || new Date();
    const m = moment(rawDate).tz(timeZone);

    const formatted = m.isValid() ? m.format(fullFormat) : String(rawDate);
    const dateOnly = m.isValid() ? m.format(dateFormat) : String(rawDate);
    const timeOnly = m.isValid() ? m.format(timeFormat) : "";

    // Normalize action to Title Case with spaces
    if (logObj.action) {
        logObj.action = String(logObj.action)
            .replace(/_/g, " ")
            .toLowerCase()
            .replace(/\b[a-z]/g, (c) => c.toUpperCase())
            .trim();
    }

    // Normalize loopback IP and parse browser details
    if (logObj.performedBy) {
        if (logObj.performedBy.ipAddress === "::1" || logObj.performedBy.ipAddress === "::ffff:127.0.0.1") {
            logObj.performedBy.ipAddress = "127.0.0.1";
        }
        const parsed = parseUserAgent(logObj.performedBy.userAgent);
        logObj.performedBy.browserDetails = parsed.browserdetails;
        logObj.performedBy.device = parsed.device;
    }

    logObj.createdAtRaw = logObj.createdAt;
    logObj.createdAtFormatted = formatted;
    logObj.createdAt = formatted;
    logObj.dateFormatted = dateOnly;
    logObj.timeFormatted = timeOnly;

    return logObj;
};

/**
 * Fetch paginated, searchable, and filtered audit trail logs with timezone and format from MiscSetting.
 */
const get_audit_logs = async (req, res) => {
    try {
        const AuditLogModel = AuditLog(req.db);

        const result = await paginateQuery(AuditLogModel, req.query, {
            searchFields: [
                "action",
                "description",
                "performedBy.adminEmail",
                "performedBy.adminName",
                "targetResource.resourceName",
                "targetResource.resourceType",
            ],
            defaultSort: { createdAt: -1 },
            customFilter: (filter, qp) => {
                // Category filter
                if (qp.category && qp.category !== "all" && qp.category !== "") {
                    filter.category = qp.category;
                }

                // Status filter (success / failed)
                if (qp.logStatus && qp.logStatus !== "all" && qp.logStatus !== "") {
                    filter.status = qp.logStatus;
                }

                // Date range filtering
                if (qp.startDate || qp.endDate) {
                    filter.createdAt = filter.createdAt || {};
                    if (qp.startDate) {
                        const start = new Date(qp.startDate);
                        if (!isNaN(start.getTime())) {
                            start.setHours(0, 0, 0, 0);
                            filter.createdAt.$gte = start.toISOString();
                        }
                    }
                    if (qp.endDate) {
                        const end = new Date(qp.endDate);
                        if (!isNaN(end.getTime())) {
                            end.setHours(23, 59, 59, 999);
                            filter.createdAt.$lte = end.toISOString();
                        }
                    }
                }

                return filter;
            },
        });

        // Resolve date, time, and timezone configuration from admin database's MiscSetting
        const formatSettings = await getMiscDateTimeFormat(req.db);
        const formatLogs = (logs) => (Array.isArray(logs) ? logs.map((l) => formatAuditLogDates(l, formatSettings)) : []);

        if (result.isPaginated) {
            result.data = formatLogs(result.data);
            result.formatSettings = formatSettings;
            return res.status(200).json(result);
        }

        return res.status(200).json(formatLogs(result.data || result));
    } catch (error) {
        console.error("Error fetching audit logs:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Failed to fetch audit logs"));
    }
};

/**
 * Record an audit log event from an authenticated client operation (e.g. table export).
 */
const record_audit_log = async (req, res) => {
    try {
        const {
            action,
            category = "Exports",
            description,
            targetResource,
            changes,
            status = "success",
            metadata,
        } = req.body;

        if (!action || !description) {
            return res.status(400).json({ message: "Action and description are required." });
        }

        const log = await logAuditEvent(req, {
            action,
            category,
            description,
            targetResource,
            changes,
            status,
            metadata,
        });

        const formatSettings = await getMiscDateTimeFormat(req.db);
        const formattedLog = log ? formatAuditLogDates(log, formatSettings) : null;

        return res.status(201).json({ message: "Audit log recorded successfully", log: formattedLog });
    } catch (error) {
        console.error("Error recording audit log:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Failed to record audit log"));
    }
};

module.exports = {
    get_audit_logs,
    record_audit_log,
};
