const SubscriptionHistory = require("../models/AdminPanel/Subscription/subscriptionhistory-model");
const Plan = require("../models/AdminPanel/Subscription/plan-model");
const Addon = require("../models/AdminPanel/Subscription/addon-model");
const { connectAdminDB, getAdminDBConnection } = require("../src/adminDB");

/**
 * Resolves the Admin DB connection across Admin, Website, Customer, and Employee routes.
 * @param {object} [req]
 * @returns {Promise<import("mongoose").Connection | null>}
 */
const resolveAdminConnection = async (reqOrDb = null) => {
    if (reqOrDb && typeof reqOrDb.model === "function" && reqOrDb.models) return reqOrDb;
    if (reqOrDb?.db && (!reqOrDb.userRole || reqOrDb.userRole === "admin")) return reqOrDb.db;
    if (reqOrDb?.app?.locals?.mainDB) return reqOrDb.app.locals.mainDB;

    let adminDb = getAdminDBConnection();
    if (!adminDb && typeof connectAdminDB === "function" && process.env.ADMIN_DB_URL) {
        adminDb = await connectAdminDB();
    }
    return adminDb || null;
};

/**
 * Normalizes a SubscriptionHistory document's enabled modules by combining
 * top-level `modules`, populated/embedded `plan.modules`, and `addons[].modules`.
 * @param {object} doc
 * @returns {Record<string, boolean>}
 */
const extractModulesFromHistoryDoc = (doc) => {
    const merged = {};
    const mergeFlags = (modObj) => {
        if (!modObj || typeof modObj !== "object") return;
        for (const [key, val] of Object.entries(modObj)) {
            if (key === "pos") continue;
            if (val === true) {
                merged[key] = true;
            } else if (merged[key] === undefined && typeof val === "boolean") {
                merged[key] = val;
            }
        }
    };

    mergeFlags(doc?.modules);
    mergeFlags(doc?.plan?.modules);
    if (Array.isArray(doc?.addons)) {
        for (const addon of doc.addons) {
            mergeFlags(addon?.modules);
        }
    }
    return merged;
};

/**
 * Returns aggregated active subscription module flags for a given owner.
 * Supports multi-record active histories (main plan + add-ons) and matches
 * SubscriptionHistory entries by numeric `ownerid`.
 * @param {import("mongoose").Connection | null} adminDb
 * @param {number | string} ownerId
 * @returns {Promise<{ modules: Record<string, boolean>, activeSubscriptions: Array<object> }>}
 */
const getOwnerActiveModules = async (adminDb, ownerId) => {
    const result = { modules: {}, activeSubscriptions: [] };
    if (!adminDb || typeof adminDb.model !== "function" || ownerId === undefined || ownerId === null || ownerId === "") {
        return result;
    }

    const numericOwnerId = Number(ownerId);
    const ownerQuery = Number.isFinite(numericOwnerId)
        ? { ownerid: numericOwnerId }
        : { ownerid: ownerId };

    const SubscriptionHistoryModel =
        adminDb.models?.SubscriptionHistory ||
        SubscriptionHistory(adminDb);

    const histories = await SubscriptionHistoryModel.find({
        ...ownerQuery,
        status: { $regex: /^active$/i },
    })
        .sort({ createdAt: -1 })
        .lean();

    if (!histories || histories.length === 0) {
        return result;
    }

    const PlanModel = adminDb.models?.Plan || Plan(adminDb);
    const AddonModel = adminDb.models?.Addon || Addon(adminDb);

    const aggregatedModules = {};

    for (const sub of histories) {
        const subModules = extractModulesFromHistoryDoc(sub);

        // Fallback to Plan record if SubscriptionHistory did not inline plan modules
        if (sub.planid !== undefined && sub.planid !== null && Object.keys(subModules).length === 0) {
            const planDoc = await PlanModel.findOne({ planid: sub.planid }).lean();
            if (planDoc?.modules) {
                for (const [k, v] of Object.entries(planDoc.modules)) {
                    if (k === "pos") continue;
                    if (v === true) subModules[k] = true;
                }
            }
        }

        // Also resolve referenced addon docs if present on addons array by addonid
        if (Array.isArray(sub.addons) && sub.addons.length > 0) {
            for (const addonEntry of sub.addons) {
                if (addonEntry?.modules && typeof addonEntry.modules === "object") {
                    for (const [k, v] of Object.entries(addonEntry.modules)) {
                        if (k === "pos") continue;
                        if (v === true) subModules[k] = true;
                    }
                } else if (addonEntry?.addonid !== undefined && addonEntry?.addonid !== null) {
                    const addonDoc = await AddonModel.findOne({ addonid: addonEntry.addonid }).lean();
                    if (addonDoc?.modules) {
                        for (const [k, v] of Object.entries(addonDoc.modules)) {
                            if (k === "pos") continue;
                            if (v === true) subModules[k] = true;
                        }
                    }
                }
            }
        }

        for (const [k, v] of Object.entries(subModules)) {
            if (k === "pos") continue;
            if (v === true) {
                aggregatedModules[k] = true;
            } else if (aggregatedModules[k] === undefined && typeof v === "boolean") {
                aggregatedModules[k] = v;
            }
        }
    }

    return {
        modules: aggregatedModules,
        activeSubscriptions: histories,
    };
};

/**
 * Checks whether a specific subscription module flag (e.g., "coupon") is enabled for an owner.
 * @param {import("mongoose").Connection | null} adminDb
 * @param {number | string} ownerId
 * @param {string} moduleKey
 * @returns {Promise<boolean>}
 */
const isOwnerModuleEnabled = async (adminDb, ownerId, moduleKey) => {
    if (!moduleKey) return false;
    const { modules } = await getOwnerActiveModules(adminDb, ownerId);
    return modules?.[moduleKey] === true;
};

/**
 * Resolves a numeric plan limit from active SubscriptionHistory `planlimits` (e.g., "membership_tiers", "memberships").
 * Returns `{ limited: false }` if the owner has an unlimited plan or no limit entry for that key.
 */
const getOwnerPlanLimit = async (adminDb, ownerId, pageKey) => {
    if (!pageKey) return { limited: false, limit: null };
    const { activeSubscriptions } = await getOwnerActiveModules(adminDb, ownerId);
    if (!activeSubscriptions || activeSubscriptions.length === 0) {
        return { limited: false, limit: null };
    }

    const normalizedKey = String(pageKey).trim().toLowerCase();
    for (const sub of activeSubscriptions) {
        if (String(sub.planaccess || "").toLowerCase() === "unlimited") {
            return { limited: false, limit: null };
        }
        const entry = Array.isArray(sub.planlimits)
            ? sub.planlimits.find((p) => String(p?.page || "").trim().toLowerCase() === normalizedKey)
            : null;
        if (entry) {
            const rawLimit = String(entry.limit ?? "").trim().toLowerCase();
            if (!rawLimit || rawLimit === "unlimited") {
                return { limited: false, limit: null };
            }
            const parsed = Number(rawLimit);
            if (Number.isFinite(parsed) && parsed >= 0) {
                return { limited: true, limit: parsed };
            }
        }
    }

    return { limited: false, limit: null };
};

/**
 * Ensures the owner's active subscription plan includes the `hrms` module.
 * Returns `null` when enabled, or `{ errorStatus, errorMessage }` when disabled.
 */
const verifyHrmsModuleEnabled = async (reqOrDb, ownerId) => {
    const adminDb = await resolveAdminConnection(reqOrDb);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }
    const enabled = await isOwnerModuleEnabled(adminDb, ownerId, "hrms");
    if (!enabled) {
        return {
            errorStatus: 403,
            errorMessage: "HRMS module is not enabled in your active subscription plan.",
        };
    }
    return null;
};

module.exports = {
    resolveAdminConnection,
    extractModulesFromHistoryDoc,
    getOwnerActiveModules,
    isOwnerModuleEnabled,
    getOwnerPlanLimit,
    verifyHrmsModuleEnabled,
};
