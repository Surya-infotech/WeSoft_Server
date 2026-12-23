const mongoose = require("mongoose");
const Owner = require("../models/UserType/owner-model");
const { resolveAdminConnection } = require("../utils/subscriptionModuleHelper");
const { getPublicErrorPayload } = require("./securityMiddleware");
const { createLogger } = require("../utils/logger");

const logger = createLogger("tenantMiddleware");

const extractOwnerCandidate = (req) =>
    req.params?.ownerId ||
    req.params?.ownerid ||
    req.body?.ownerid ||
    req.body?.ownerId ||
    req.query?.ownerId ||
    req.query?.ownerid ||
    null;

/**
 * Restricts route access strictly to authenticated Super Admin tokens (`req.userType === "Admin"`).
 * Prevents Owner, Manager, Employee, or Customer JWTs from calling Super Admin endpoints even with `x-user: admin`.
 */
const requireAdmin = (req, res, next) => {
    if (String(req.userType || "") !== "Admin") {
        return res.status(403).json({
            message: "Forbidden: Super Admin access is required.",
        });
    }
    return next();
};

/**
 * Verifies that an Owner or Manager token only accesses resources belonging to their own tenant `ownerId`.
 * Super Admin tokens (`req.userType === "Admin"`) are permitted for support/administration flows.
 */
const requireTenantOwnership = async (req, res, next) => {
    try {
        const userType = String(req.userType || "");
        if (userType === "Admin") {
            return next();
        }

        if (userType !== "Owner" && userType !== "Manager") {
            return res.status(403).json({
                message: "Forbidden: Owner or Manager authentication is required.",
            });
        }

        const rawCandidate = extractOwnerCandidate(req);
        if (rawCandidate === undefined || rawCandidate === null || rawCandidate === "") {
            return next();
        }

        const candidateStr = String(rawCandidate).trim();
        if (!candidateStr || candidateStr === "null" || candidateStr === "undefined") {
            return next();
        }

        if (userType === "Owner") {
            if (String(req.user?._id || "") === candidateStr) {
                return next();
            }
            const numCandidate = Number(candidateStr);
            if (
                Number.isFinite(numCandidate) &&
                req.user?.ownerid != null &&
                Number(req.user.ownerid) === numCandidate
            ) {
                return next();
            }
            return res.status(403).json({
                message: "Forbidden: Cross-tenant access is denied.",
            });
        }

        // Manager session: verify against Manager's assigned numeric `ownerid`
        const managerOwnerId = Number(req.managerOwnerId ?? req.user?.ownerid);
        if (!Number.isFinite(managerOwnerId) || managerOwnerId <= 0) {
            return res.status(403).json({
                message: "Forbidden: Manager account is not bound to an active tenant.",
            });
        }

        const numCandidate = Number(candidateStr);
        if (Number.isFinite(numCandidate) && !mongoose.Types.ObjectId.isValid(candidateStr)) {
            if (numCandidate === managerOwnerId) {
                return next();
            }
            return res.status(403).json({
                message: "Forbidden: Cross-tenant access is denied.",
            });
        }

        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable." });
        }

        const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
        const query = mongoose.Types.ObjectId.isValid(candidateStr)
            ? { _id: candidateStr }
            : Number.isFinite(numCandidate)
                ? { ownerid: numCandidate }
                : null;

        if (!query) {
            return res.status(400).json({ message: "Invalid owner ID" });
        }

        const ownerDoc = await OwnerModel.findOne(query).select("_id ownerid").lean();
        if (!ownerDoc) {
            return res.status(404).json({ message: "Owner not found" });
        }

        if (Number(ownerDoc.ownerid) !== managerOwnerId) {
            return res.status(403).json({
                message: "Forbidden: Cross-tenant access is denied.",
            });
        }

        return next();
    } catch (error) {
        logger.error("[requireTenantOwnership] Error", error);
        return res.status(500).json(getPublicErrorPayload(error, "Failed to verify tenant ownership"));
    }
};

/**
 * Ensures self-service routes (`/manager/.../:employeeId`, etc.) match the authenticated actor's own ID.
 */
const requireSelfUserParam = (paramKey = "employeeId", expectedUserTypes = ["Manager", "Employee"]) => {
    const allowedSet = new Set(expectedUserTypes.map((t) => String(t).toLowerCase()));
    return (req, res, next) => {
        const userType = String(req.userType || "");
        if (userType.toLowerCase() === "admin") {
            return next();
        }
        if (!allowedSet.has(userType.toLowerCase())) {
            return res.status(403).json({ message: "Forbidden: Role not authorized for this resource." });
        }
        const targetId = req.params?.[paramKey];
        if (!targetId) {
            return next();
        }
        if (String(req.user?._id || "") === String(targetId).trim()) {
            return next();
        }
        return res.status(403).json({ message: "Forbidden: Cannot access another user's profile." });
    };
};

module.exports = {
    requireAdmin,
    requireTenantOwnership,
    requireSelfUserParam,
};
