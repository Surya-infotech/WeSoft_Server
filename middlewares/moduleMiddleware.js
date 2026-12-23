const mongoose = require("mongoose");
const Owner = require("../models/UserType/owner-model");
const JobHistory = require("../models/Employee/Profile/jobhistory-model");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../utils/subscriptionModuleHelper");
const { getPublicErrorPayload } = require("./securityMiddleware");
const { createLogger } = require("../utils/logger");

const logger = createLogger("moduleMiddleware");

const MODULE_LABELS = {
    inventory: "Inventory",
    finance: "Finance",
    hrms: "HRMS",
    assetmanagement: "Asset Management",
    tablereservation: "Table Reservation",
    coupon: "Coupon",
    membership: "Membership",
    rewards: "Loyalty Rewards",
    giftcards: "Gift Cards",
    cashback: "Cashback & Wallet",
    aiassistant: "AI Intelligence",
};

const extractRawOwnerId = (req) =>
    req.params?.ownerId ||
    req.params?.ownerid ||
    req.body?.ownerid ||
    req.body?.ownerId ||
    req.query?.ownerId ||
    req.query?.ownerid ||
    req.user?.ownerid ||
    (req.userType === "Owner" ? req.user?._id : null);

const resolveEmployeeJobOwnerId = async (req) => {
    const employeeId = Number(req.user?.employeeid);
    if (!Number.isFinite(employeeId) || employeeId <= 0) {
        return null;
    }

    let empDb = req.db && req.userRole === "employee" ? req.db : getEmployeeDBConnection();
    if (!empDb) {
        await connectEmployeeDB();
        empDb = getEmployeeDBConnection();
    }
    if (!empDb) return null;

    const JobHistoryModel = empDb.models?.JobHistory || JobHistory(empDb);
    const activeJob =
        (await JobHistoryModel.findOne({
            employeeid: employeeId,
            status: true,
            availabilitystatus: "Active",
        })
            .sort({ _id: -1 })
            .lean()) ||
        (await JobHistoryModel.findOne({
            employeeid: employeeId,
            status: true,
        })
            .sort({ _id: -1 })
            .lean());

    return activeJob?.ownerid || null;
};

/**
 * Resolves the numeric `owner.ownerid` from params, body, query, or authenticated user context.
 */
const resolveNumericOwnerId = async (req, adminDb) => {
    if (req._resolvedNumericOwnerId != null) {
        return req._resolvedNumericOwnerId;
    }

    let rawOwnerId = extractRawOwnerId(req);
    if (rawOwnerId === undefined || rawOwnerId === null || rawOwnerId === "") {
        rawOwnerId = await resolveEmployeeJobOwnerId(req);
    }
    if (rawOwnerId === undefined || rawOwnerId === null || rawOwnerId === "") {
        return null;
    }

    const str = String(rawOwnerId).trim();
    if (!str || str === "null" || str === "undefined") {
        return null;
    }

    const numericCandidate = Number(str);
    if (Number.isFinite(numericCandidate) && numericCandidate > 0 && !mongoose.Types.ObjectId.isValid(str)) {
        req._resolvedNumericOwnerId = numericCandidate;
        return numericCandidate;
    }

    const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
    const query = mongoose.Types.ObjectId.isValid(str)
        ? { _id: str }
        : Number.isFinite(numericCandidate)
            ? { ownerid: numericCandidate }
            : null;

    if (!query) return null;

    const ownerDoc = await OwnerModel.findOne(query).select("ownerid dbName").lean();
    if (!ownerDoc) return null;

    req._resolvedNumericOwnerId = Number(ownerDoc.ownerid);
    return req._resolvedNumericOwnerId;
};

/**
 * Express middleware factory enforcing subscription module entitlement for an owner route.
 * Responds with HTTP 403 (`code: "MODULE_LOCKED"`) when the active plan/add-ons lack `moduleKey`.
 * @param {string} moduleKey - Normalized module flag key (e.g. `"inventory"`, `"finance"`, `"pos"`).
 */
const requireModule = (moduleKey) => {
    const normalizedKey = String(moduleKey || "").trim().toLowerCase();
    const label = MODULE_LABELS[normalizedKey] || normalizedKey || "Requested";

    return async (req, res, next) => {
        try {
            if (!normalizedKey) {
                return next();
            }

            if (String(req.userType || "").toLowerCase() === "admin") {
                return next();
            }

            const adminDb = await resolveAdminConnection(req);
            if (!adminDb) {
                return res.status(500).json({ message: "Admin database connection unavailable." });
            }

            const numericOwnerId = await resolveNumericOwnerId(req, adminDb);
            if (!Number.isFinite(numericOwnerId) || numericOwnerId <= 0) {
                return res.status(404).json({ message: "Owner not found" });
            }

            const enabled = await isOwnerModuleEnabled(adminDb, numericOwnerId, normalizedKey);
            if (!enabled) {
                return res.status(403).json({
                    success: false,
                    code: "MODULE_LOCKED",
                    module: normalizedKey,
                    message: `${label} module is not enabled in your active subscription plan.`,
                });
            }

            return next();
        } catch (error) {
            logger.error(`[requireModule:${normalizedKey}] Error verifying subscription module`, error);
            return res.status(500).json(getPublicErrorPayload(error, "Failed to verify module subscription"));
        }
    };
};

module.exports = {
    requireModule,
};
