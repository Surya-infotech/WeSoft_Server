const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const Admin = require("../models/UserType/admin-model");
const Owner = require("../models/UserType/owner-model");
const Employee = require("../models/UserType/employee-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const PosStationSchema = require("../models/Owner/Main/posstation-model");
const KotStationSchema = require("../models/Owner/Main/kotstation-model");
const PosRegisterShiftSchema = require("../models/Owner/Home/posregistershift-model");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const { getDatabaseConnection } = require("../src/dbManager");
const { resolveAdminConnection } = require("../utils/subscriptionModuleHelper");
const { ADMIN_COOKIE_NAME, OWNER_COOKIE_NAME } = require("../utils/cookieConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("publicKioskMiddleware");

const isStrictObjectId = (value) => {
    const str = String(value || "").trim();
    return /^[0-9a-fA-F]{24}$/.test(str) && mongoose.Types.ObjectId.isValid(str);
};

const extractOptionalStaffToken = (req) => {
    const authHeader = req.header("Authorization");
    const rawHeaderToken = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
    if (
        rawHeaderToken &&
        rawHeaderToken !== "cookie_session" &&
        rawHeaderToken !== "null" &&
        rawHeaderToken !== "undefined"
    ) {
        return rawHeaderToken;
    }
    const cookies = req.cookies || {};
    return cookies[OWNER_COOKIE_NAME] || cookies[ADMIN_COOKIE_NAME] || "";
};

const ownerMatchesCandidate = async (adminDb, candidateOwnerId, ownerDocOrNumericId) => {
    const candidate = String(candidateOwnerId || "").trim();
    if (!candidate) return true;
    const targetNumericId =
        typeof ownerDocOrNumericId === "object" && ownerDocOrNumericId !== null
            ? Number(ownerDocOrNumericId.ownerid)
            : Number(ownerDocOrNumericId);
    const targetObjectId =
        typeof ownerDocOrNumericId === "object" && ownerDocOrNumericId !== null && ownerDocOrNumericId._id
            ? String(ownerDocOrNumericId._id)
            : null;

    if (targetObjectId && targetObjectId === candidate) return true;
    const numericCandidate = Number(candidate);
    if (Number.isFinite(numericCandidate) && !isStrictObjectId(candidate)) {
        return Number.isFinite(targetNumericId) && targetNumericId === numericCandidate;
    }
    if (isStrictObjectId(candidate) && adminDb) {
        const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
        const doc = await OwnerModel.findById(candidate).select("ownerid").lean();
        return Boolean(doc && Number(doc.ownerid) === targetNumericId);
    }
    return false;
};

const tryResolveAuthenticatedStaff = async (req, adminDb, candidateOwnerId) => {
    const token = extractOptionalStaffToken(req);
    if (!token || !process.env.JWT_KEY) return null;

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_KEY);
    } catch {
        return null;
    }

    if (decoded?.adminId && adminDb) {
        const AdminModel = adminDb.models?.Admin || Admin(adminDb);
        const adminDoc = await AdminModel.findOne({ _id: decoded.adminId, "tokens.token": token })
            .select("-password")
            .lean();
        if (adminDoc) {
            return { user: adminDoc, userType: "Admin", token };
        }
    }

    if (decoded?.employeeId && decoded?.ownerId) {
        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection();
        if (empDb) {
            const CentralEmp = Employee(empDb);
            const mgrDoc = await CentralEmp.findOne({ _id: decoded.employeeId, "tokens.token": token })
                .select("-password")
                .lean();
            if (mgrDoc) {
                const sameTenant = await ownerMatchesCandidate(adminDb, candidateOwnerId, mgrDoc.ownerid);
                if (!sameTenant) return { forbidden: true };
                return { user: mgrDoc, userType: "Manager", token };
            }
        }
    }

    if (decoded?.ownerId && adminDb) {
        const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
        const ownerDoc = await OwnerModel.findOne({ _id: decoded.ownerId, "tokens.token": token })
            .select("-password")
            .lean();
        if (ownerDoc) {
            const sameTenant = await ownerMatchesCandidate(adminDb, candidateOwnerId, ownerDoc);
            if (!sameTenant) return { forbidden: true };
            return { user: ownerDoc, userType: "Owner", token };
        }
    }

    return null;
};

/**
 * Guards unauthenticated Public Kiosk (Public POS / Public KDS / Public Customer Display) routes.
 * - Authenticated Admin/Owner/Manager sessions belonging to the target tenant pass seamlessly.
 * - Unauthenticated requests MUST identify the tenant using non-enumerable 24-hex Mongo ObjectIds,
 *   target an active Branch, and (where applicable) reference an active configured Station or Shift.
 */
const requirePublicKioskScope = (options = {}) => {
    const {
        stationType = null, // "pos" | "kot" | null
        stationParam = null, // route param name e.g. "stationId" | "posStationId"
        allowAllStation = false,
        requireShiftParam = false, // e.g. "shiftId"
        validateBodyPosStation = false,
        validateBodyKotStation = false,
        allowBranchOnlyGatewayLookup = false,
    } = options;

    return async (req, res, next) => {
        try {
            const adminDb = await resolveAdminConnection(req);
            if (!adminDb) {
                return res.status(500).json({ message: "Admin database connection not available" });
            }

            const ownerIdParam = req.params?.ownerId ?? req.params?.ownerid ?? null;
            const branchIdParam = req.params?.branchId ?? req.params?.branchid ?? null;

            const authSession = await tryResolveAuthenticatedStaff(req, adminDb, ownerIdParam);
            if (authSession?.forbidden) {
                return res.status(403).json({ message: "Forbidden: Cross-tenant kiosk access is denied." });
            }
            if (authSession?.user) {
                req.user = authSession.user;
                req.userType = authSession.userType;
                req.token = authSession.token;
                return next();
            }

            // Special branch-only gateway lookup route (`/PublicPosGetActivePaymentGateways/:branchId`)
            if (!ownerIdParam && allowBranchOnlyGatewayLookup) {
                if (!isStrictObjectId(branchIdParam)) {
                    return res.status(403).json({
                        message: "Public kiosk access requires valid Mongo ObjectId references.",
                    });
                }
                return next();
            }

            // Require non-enumerable 24-hex ObjectId for :ownerId on all unauthenticated public kiosk calls
            if (!isStrictObjectId(ownerIdParam)) {
                return res.status(403).json({
                    message: "Public kiosk access requires valid Mongo ObjectId references.",
                });
            }

            const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
            const owner = await OwnerModel.findOne({ _id: String(ownerIdParam).trim() })
                .select("_id ownerid dbName status")
                .lean();
            if (!owner || !owner.dbName) {
                return res.status(404).json({ message: "Owner not found" });
            }

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            let branch = null;

            if (branchIdParam != null && String(branchIdParam).trim() !== "") {
                const BranchModel =
                    ownerDbConnection.models.Branches ||
                    ownerDbConnection.models.Branch ||
                    ownerDbConnection.model("Branches", BranchSchema);

                const branchStr = String(branchIdParam).trim();
                const branchQuery = isStrictObjectId(branchStr)
                    ? { _id: branchStr }
                    : Number.isFinite(Number(branchStr))
                        ? { branchid: Number(branchStr) }
                        : null;

                if (!branchQuery) {
                    return res.status(400).json({ message: "Invalid branch reference." });
                }

                branch = await BranchModel.findOne(branchQuery).select("_id branchid branchname status").lean();
                if (!branch) {
                    return res.status(404).json({ message: "Branch not found" });
                }
                if (branch.status !== true && branch.status !== "true") {
                    return res.status(403).json({
                        message: "Branch is inactive",
                        branchInactive: true,
                        branchname: branch.branchname || "",
                    });
                }
            }

            if (stationType === "kot" && stationParam && branch) {
                const rawStation = String(req.params?.[stationParam] || "").trim();
                if (!rawStation) {
                    return res.status(400).json({ message: "KOT station ID is required." });
                }
                const KotStationModel =
                    ownerDbConnection.models.KotStation ||
                    ownerDbConnection.model("KotStation", KotStationSchema);

                if (allowAllStation && rawStation.toLowerCase() === "all") {
                    const anyKotStation = await KotStationModel.findOne({
                        ownerid: owner.ownerid,
                        branchid: branch.branchid,
                    })
                        .select("_id status")
                        .lean();
                    if (anyKotStation) {
                        const activeKotExists = await KotStationModel.exists({
                            ownerid: owner.ownerid,
                            branchid: branch.branchid,
                            status: { $ne: false },
                        });
                        if (!activeKotExists) {
                            return res.status(403).json({ message: "No active KOT stations configured for this branch." });
                        }
                    }
                } else {
                    const kotQuery = isStrictObjectId(rawStation)
                        ? { _id: rawStation, ownerid: owner.ownerid, branchid: branch.branchid }
                        : Number.isFinite(Number(rawStation))
                            ? { stationid: Number(rawStation), ownerid: owner.ownerid, branchid: branch.branchid }
                            : null;
                    const kotStation = kotQuery
                        ? await KotStationModel.findOne(kotQuery).select("_id status").lean()
                        : null;
                    if (!kotStation || kotStation.status === false) {
                        return res.status(403).json({ message: "Active KOT station not found for this branch." });
                    }
                }
            }

            if (stationType === "pos" && stationParam && branch) {
                const rawStation = String(req.params?.[stationParam] || "").trim();
                if (!rawStation) {
                    return res.status(400).json({ message: "POS station ID is required." });
                }
                const PosStationModel =
                    ownerDbConnection.models.PosStation ||
                    ownerDbConnection.model("PosStation", PosStationSchema);

                const posQuery = isStrictObjectId(rawStation)
                    ? { _id: rawStation, ownerid: owner.ownerid, branchid: branch.branchid }
                    : Number.isFinite(Number(rawStation))
                        ? { posstationid: Number(rawStation), ownerid: owner.ownerid, branchid: branch.branchid }
                        : null;
                const posStation = posQuery
                    ? await PosStationModel.findOne(posQuery).select("_id posstationid status").lean()
                    : null;
                if (!posStation || posStation.status === false) {
                    return res.status(403).json({ message: "Active POS station not found for this branch." });
                }
            }

            if (validateBodyPosStation && branch) {
                const PosStationModel =
                    ownerDbConnection.models.PosStation ||
                    ownerDbConnection.model("PosStation", PosStationSchema);
                const bodyStation = req.body?.posstationid;
                if (bodyStation !== undefined && bodyStation !== null && String(bodyStation).trim() !== "") {
                    const stationQuery = isStrictObjectId(bodyStation)
                        ? { _id: String(bodyStation).trim(), ownerid: owner.ownerid, branchid: branch.branchid }
                        : Number.isFinite(Number(bodyStation))
                            ? { posstationid: Number(bodyStation), ownerid: owner.ownerid, branchid: branch.branchid }
                            : null;
                    const stationDoc = stationQuery
                        ? await PosStationModel.findOne(stationQuery).select("_id status").lean()
                        : null;
                    if (!stationDoc || stationDoc.status === false) {
                        return res.status(403).json({ message: "Specified POS station is invalid or inactive." });
                    }
                } else {
                    const anyPosStation = await PosStationModel.findOne({
                        ownerid: owner.ownerid,
                        branchid: branch.branchid,
                    })
                        .select("_id")
                        .lean();
                    if (anyPosStation) {
                        const activePosExists = await PosStationModel.exists({
                            ownerid: owner.ownerid,
                            branchid: branch.branchid,
                            status: { $ne: false },
                        });
                        if (!activePosExists) {
                            return res.status(403).json({ message: "No active POS stations configured for this branch." });
                        }
                    }
                }
            }

            if (validateBodyKotStation && branch) {
                const bodyStationId = String(req.body?.stationId || req.body?.kotStationId || "").trim();
                if (bodyStationId && bodyStationId.toLowerCase() !== "all") {
                    const KotStationModel =
                        ownerDbConnection.models.KotStation ||
                        ownerDbConnection.model("KotStation", KotStationSchema);
                    const kotQuery = isStrictObjectId(bodyStationId)
                        ? { _id: bodyStationId, ownerid: owner.ownerid, branchid: branch.branchid }
                        : Number.isFinite(Number(bodyStationId))
                            ? { stationid: Number(bodyStationId), ownerid: owner.ownerid, branchid: branch.branchid }
                            : null;
                    const kotStation = kotQuery
                        ? await KotStationModel.findOne(kotQuery).select("_id status").lean()
                        : null;
                    if (!kotStation || kotStation.status === false) {
                        return res.status(403).json({ message: "Specified KOT station is invalid or inactive." });
                    }
                }
            }

            if (requireShiftParam && branch) {
                const rawShiftId = String(req.params?.[requireShiftParam] || "").trim();
                if (!rawShiftId) {
                    return res.status(400).json({ message: "Register shift ID is required." });
                }
                const PosRegisterShiftModel =
                    ownerDbConnection.models.PosRegisterShift ||
                    ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

                const shiftQuery = isStrictObjectId(rawShiftId)
                    ? { _id: rawShiftId, ownerid: owner.ownerid, branchid: branch.branchid }
                    : Number.isFinite(Number(rawShiftId))
                        ? { registershiftid: Number(rawShiftId), ownerid: owner.ownerid, branchid: branch.branchid }
                        : null;

                const shiftDoc = shiftQuery
                    ? await PosRegisterShiftModel.findOne(shiftQuery).select("_id posstationid status").lean()
                    : null;
                if (!shiftDoc) {
                    return res.status(404).json({ message: "Register shift not found for this branch." });
                }
            }

            req.kioskScope = {
                ownerId: String(owner._id),
                ownerNumericId: owner.ownerid,
                branchId: branch ? branch.branchid : null,
            };

            return next();
        } catch (error) {
            logger.error("Error enforcing public kiosk scope:", error?.message || error);
            return res.status(500).json({ message: "Server error verifying kiosk access." });
        }
    };
};

module.exports = {
    isStrictObjectId,
    requirePublicKioskScope,
};
