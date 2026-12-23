const jwt = require("jsonwebtoken");
const Admin = require("../models/UserType/admin-model");
const Owner = require("../models/UserType/owner-model");
const Employee = require("../models/UserType/employee-model");
const JobHistory = require("../models/Employee/Profile/jobhistory-model");
const { connectAdminDB, getAdminDBConnection } = require("../src/adminDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const {
    ADMIN_COOKIE_NAME,
    OWNER_COOKIE_NAME,
    EMPLOYEE_COOKIE_NAME,
    extractEmployeeTokenFromCookieOrHeader,
} = require("../utils/cookieConfig");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

/**
 * Extracts an employee JWT from a valid Authorization Bearer header or `employee_token` cookie,
 * ignoring empty/placeholder strings like `cookie_session`, `null`, or `undefined`.
 */
const extractEmployeeTokenFromRequest = (req) => extractEmployeeTokenFromCookieOrHeader(req);

const resolveEmployeeDatabase = async (req) => {
    let employeeDb = req.userRole === "employee" && req.db ? req.db : null;
    if (!employeeDb) {
        await connectEmployeeDB();
        employeeDb = getEmployeeDBConnection();
    }
    return employeeDb;
};

const cleanupExpiredEmployeeToken = async (req, rawToken) => {
    try {
        const decodedExpired = jwt.decode(rawToken);
        const expiredId = decodedExpired?.employeeId ? String(decodedExpired.employeeId).trim() : "";
        if (!expiredId || !isValidObjectIdString(expiredId)) return;

        const employeeDb = await resolveEmployeeDatabase(req);
        if (!employeeDb) return;

        await Employee(employeeDb).updateOne(
            { _id: expiredId },
            { $pull: { tokens: { token: rawToken }, fcmTokens: { authToken: rawToken } } }
        );
    } catch (cleanupErr) {
        console.error("Error removing expired employee token:", cleanupErr);
    }
};

/**
 * Shared verifier for employee JWT sessions (checks signature, expiry, and active DB token match).
 */
const verifyEmployeeTokenCore = async (req, res, next, { requireToken = true } = {}) => {
    const rawToken = extractEmployeeTokenFromRequest(req);
    if (!rawToken) {
        if (!requireToken) {
            return next();
        }
        return res.status(401).json({
            message: "Unauthorized HTTP, Token not provided",
            authExpired: true,
        });
    }

    if (!process.env.JWT_KEY) {
        return res.status(500).json({ message: "Server auth configuration unavailable." });
    }

    let decoded;
    try {
        decoded = jwt.verify(rawToken, process.env.JWT_KEY);
    } catch (error) {
        if (error?.name === "TokenExpiredError") {
            await cleanupExpiredEmployeeToken(req, rawToken);
            return res.status(401).json({
                message: "Token expired, please log in again",
                authExpired: true,
            });
        }
        return res.status(401).json({
            message: "Unauthorized employee session.",
            authExpired: true,
        });
    }

    const employeeId = decoded?.employeeId ? String(decoded.employeeId).trim() : "";
    if (!employeeId || !isValidObjectIdString(employeeId)) {
        return res.status(401).json({
            message: "Unauthorized employee session.",
            authExpired: true,
        });
    }

    try {
        const employeeDb = await resolveEmployeeDatabase(req);
        if (!employeeDb) {
            return res.status(500).json({ message: "Employee database unavailable." });
        }

        const EmployeeModel = Employee(employeeDb);
        const activeEmployee = await EmployeeModel.findOne({
            _id: employeeId,
            "tokens.token": rawToken,
        })
            .select("_id employeeid")
            .lean();

        if (!activeEmployee) {
            return res.status(401).json({
                message: "Unauthorized, Token does not match",
                authExpired: true,
            });
        }

        req.authenticatedEmployeeId = String(activeEmployee._id);
        req.authenticatedEmployeeNumericId = activeEmployee.employeeid;
        req.authenticatedEmployeeOwnerId = decoded?.ownerId ?? null;
        req.token = rawToken;
        return next();
    } catch (error) {
        console.error("Error in verifyEmployeeTokenCore:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Ensures `:employeeId` routes only target the authenticated employee's own `_id` or numeric `employeeid`.
 */
const requireSelfEmployeeParam = (paramKey = "employeeId") => (req, res, next) => {
    if (!req.authenticatedEmployeeId) {
        return res.status(401).json({
            message: "Unauthorized HTTP, Token not provided",
            authExpired: true,
        });
    }
    const rawTarget = req.params?.[paramKey];
    if (rawTarget === undefined || rawTarget === null || rawTarget === "") {
        return next();
    }
    const target = String(rawTarget).trim();
    if (
        target === String(req.authenticatedEmployeeId) ||
        (req.authenticatedEmployeeNumericId != null && target === String(req.authenticatedEmployeeNumericId))
    ) {
        return next();
    }
    return res.status(403).json({
        message: "Forbidden: Cannot access another employee's resource.",
    });
};

/**
 * Verifies an active Employee, Manager, Owner, or Super Admin session (for HRMS lookup endpoints
 * called from both OwnerWeb and EmployeeApp).
 */
const requireEmployeeOrTenantSession = async (req, res, next) => {
    const cookies = req.cookies || {};
    const rawToken =
        extractEmployeeTokenFromRequest(req) ||
        String(cookies[EMPLOYEE_COOKIE_NAME] || cookies[OWNER_COOKIE_NAME] || cookies[ADMIN_COOKIE_NAME] || "").trim();

    if (!rawToken) {
        return res.status(401).json({
            message: "Unauthorized HTTP, Token not provided",
            authExpired: true,
        });
    }
    if (!process.env.JWT_KEY) {
        return res.status(500).json({ message: "Server auth configuration unavailable." });
    }

    let decoded;
    try {
        decoded = jwt.verify(rawToken, process.env.JWT_KEY);
    } catch (error) {
        if (error?.name === "TokenExpiredError") {
            return res.status(401).json({
                message: "Token expired, please log in again",
                authExpired: true,
            });
        }
        return res.status(401).json({
            message: "Unauthorized, Invalid token",
            authExpired: true,
        });
    }

    try {
        if (decoded?.employeeId && isValidObjectIdString(decoded.employeeId)) {
            const empDb = await resolveEmployeeDatabase(req);
            if (!empDb) return res.status(500).json({ message: "Employee database unavailable." });
            const emp = await Employee(empDb)
                .findOne({ _id: String(decoded.employeeId), "tokens.token": rawToken })
                .select("_id employeeid")
                .lean();
            if (!emp) {
                return res.status(401).json({ message: "Unauthorized, Token does not match", authExpired: true });
            }
            req.authenticatedEmployeeId = String(emp._id);
            req.authenticatedEmployeeNumericId = emp.employeeid;
            req.userType = decoded.ownerId ? "Manager" : "Employee";
            req.token = rawToken;
            return next();
        }

        if (decoded?.ownerId && isValidObjectIdString(decoded.ownerId)) {
            let adminDb = getAdminDBConnection();
            if (!adminDb && process.env.ADMIN_DB_URL) {
                await connectAdminDB();
                adminDb = getAdminDBConnection();
            }
            if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });
            const ownerDoc = await Owner(adminDb)
                .findOne({ _id: String(decoded.ownerId), "tokens.token": rawToken })
                .select("_id ownerid dbName")
                .lean();
            if (!ownerDoc) {
                return res.status(401).json({ message: "Unauthorized, Token does not match", authExpired: true });
            }
            req.user = ownerDoc;
            req.userType = "Owner";
            req.token = rawToken;
            return next();
        }

        if (decoded?.adminId && isValidObjectIdString(decoded.adminId)) {
            let adminDb = getAdminDBConnection();
            if (!adminDb && process.env.ADMIN_DB_URL) {
                await connectAdminDB();
                adminDb = getAdminDBConnection();
            }
            if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });
            const adminDoc = await Admin(adminDb)
                .findOne({ _id: String(decoded.adminId), "tokens.token": rawToken })
                .select("_id")
                .lean();
            if (!adminDoc) {
                return res.status(401).json({ message: "Unauthorized, Token does not match", authExpired: true });
            }
            req.user = adminDoc;
            req.userType = "Admin";
            req.token = rawToken;
            return next();
        }

        return res.status(401).json({ message: "Unauthorized session.", authExpired: true });
    } catch (error) {
        console.error("Error in requireEmployeeOrTenantSession:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Requires a valid, non-expired, DB-matched employee JWT on protected employee endpoints.
 */
const requireEmployeeSession = (req, res, next) =>
    verifyEmployeeTokenCore(req, res, next, { requireToken: true });

/**
 * Verifies an employee JWT when provided (rejecting expired, malformed, or revoked tokens with 401)
 * while allowing tokenless POS kiosk PIN requests to pass through to controller PIN checks.
 */
const verifyEmployeeSessionIfTokenPresent = (req, res, next) =>
    verifyEmployeeTokenCore(req, res, next, { requireToken: false });

/**
 * Ensures authenticated Employees/Managers can only access restaurant resources belonging
 * to a tenant (`:ownerId` / `:ownerid`) they actively work for via `JobHistory` or `ownerId`.
 */
const requireEmployeeTenantOwnership = async (req, res, next) => {
    try {
        if (String(req.userType || "") === "Admin") {
            return next();
        }

        const rawOwnerParam =
            req.params?.ownerId ??
            req.params?.ownerid ??
            req.body?.ownerId ??
            req.body?.ownerid ??
            req.query?.ownerId ??
            req.query?.ownerid ??
            null;

        if (rawOwnerParam === undefined || rawOwnerParam === null || String(rawOwnerParam).trim() === "") {
            return next();
        }

        const candidate = String(rawOwnerParam).trim();
        if (!candidate || candidate === "null" || candidate === "undefined") {
            return next();
        }

        if (String(req.userType || "") === "Owner") {
            if (String(req.user?._id || "") === candidate) return next();
            const numCand = Number(candidate);
            if (Number.isFinite(numCand) && req.user?.ownerid != null && Number(req.user.ownerid) === numCand) {
                return next();
            }
            return res.status(403).json({ message: "Forbidden: Cross-tenant access is denied." });
        }

        const empNumericId = req.authenticatedEmployeeNumericId ?? req.user?.employeeid;
        if (empNumericId == null) {
            return res.status(401).json({ message: "Unauthorized employee session.", authExpired: true });
        }

        let targetNumericOwnerId = null;
        if (isValidObjectIdString(candidate)) {
            let adminDb = req.app?.locals?.mainDB || getAdminDBConnection();
            if (!adminDb && process.env.ADMIN_DB_URL) {
                await connectAdminDB();
                adminDb = getAdminDBConnection();
            }
            if (!adminDb) {
                return res.status(500).json({ message: "Admin database unavailable." });
            }
            const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
            const ownerDoc = await OwnerModel.findById(candidate).select("ownerid").lean();
            if (!ownerDoc) {
                return res.status(404).json({ message: "Owner not found." });
            }
            targetNumericOwnerId = Number(ownerDoc.ownerid);
        } else {
            const parsedNum = Number(candidate);
            if (!Number.isFinite(parsedNum) || parsedNum <= 0) {
                return res.status(400).json({ message: "Invalid owner ID." });
            }
            targetNumericOwnerId = parsedNum;
        }

        const tokenOwnerClaim = req.authenticatedEmployeeOwnerId ?? req.user?.ownerid ?? null;
        if (
            tokenOwnerClaim != null &&
            (String(tokenOwnerClaim) === candidate || Number(tokenOwnerClaim) === targetNumericOwnerId)
        ) {
            return next();
        }

        const empDb = await resolveEmployeeDatabase(req);
        if (!empDb) {
            return res.status(500).json({ message: "Employee database unavailable." });
        }
        const JobHistoryModel = empDb.models?.JobHistory || JobHistory(empDb);
        const activeJob = await JobHistoryModel.findOne({
            employeeid: Number(empNumericId),
            ownerid: targetNumericOwnerId,
            status: true,
        })
            .select("_id")
            .lean();

        if (!activeJob) {
            return res.status(403).json({
                message: "Forbidden: Employee does not belong to this restaurant tenant.",
            });
        }

        return next();
    } catch (error) {
        console.error("Error in requireEmployeeTenantOwnership:", error);
        return res.status(500).json({ message: "Server error verifying employee tenant." });
    }
};

module.exports = {
    requireEmployeeSession,
    verifyEmployeeSessionIfTokenPresent,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
    requireEmployeeOrTenantSession,
};
