const jwt = require("jsonwebtoken");
const Admin = require("../models/UserType/admin-model");
const Owner = require("../models/UserType/owner-model");
const Customer = require("../models/UserType/customer-model");
const Employee = require("../models/UserType/employee-model");
const JobHistory = require("../models/Employee/Profile/jobhistory-model");

const { connectAdminDB, getAdminDBConnection } = require("./adminDB");
const { connectCustomerDB, getCustomerDBConnection } = require("./customerDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("./employeeDB");
const { ADMIN_COOKIE_NAME, OWNER_COOKIE_NAME, CUSTOMER_COOKIE_NAME } = require("../utils/cookieConfig");
const { createLogger } = require("../utils/logger");

const logger = createLogger("auth");

const resolveAdminAuthDb = async (req) => {
    if (req.userRole === "admin" && req.db) return req.db;
    await connectAdminDB();
    return getAdminDBConnection() || req.app?.locals?.mainDB || req.db;
};

const resolveEmployeeAuthDb = async (req) => {
    if (req.userRole === "employee" && req.db) return req.db;
    await connectEmployeeDB();
    return getEmployeeDBConnection() || req.db;
};

const resolveCustomerAuthDb = async (req) => {
    if (req.userRole === "customer" && req.db) return req.db;
    await connectCustomerDB();
    return getCustomerDBConnection() || req.db;
};

const extractAuthToken = (req) => {
    const authHeader = req.header("Authorization");
    const rawHeaderToken = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
    const isRealHeaderToken =
        Boolean(rawHeaderToken) &&
        rawHeaderToken !== "cookie_session" &&
        rawHeaderToken !== "null" &&
        rawHeaderToken !== "undefined";

    if (isRealHeaderToken) {
        return rawHeaderToken;
    }

    const baseUrl = String(req.baseUrl || "");
    const reqPath = String(req.path || "");
    const cookies = req.cookies || {};

    if (baseUrl.startsWith("/AdminPanel") || baseUrl.startsWith("/Users") || (baseUrl.startsWith("/General") && reqPath.startsWith("/admin"))) {
        return cookies[ADMIN_COOKIE_NAME] || "";
    }
    if (req.userRole === "customer") {
        return cookies[CUSTOMER_COOKIE_NAME] || "";
    }
    if (req.userRole === "admin") {
        return cookies[OWNER_COOKIE_NAME] || cookies[ADMIN_COOKIE_NAME] || "";
    }
    if (req.userRole === "employee") {
        return cookies[OWNER_COOKIE_NAME] || cookies[ADMIN_COOKIE_NAME] || "";
    }
    return cookies[OWNER_COOKIE_NAME] || cookies[ADMIN_COOKIE_NAME] || cookies[CUSTOMER_COOKIE_NAME] || "";
};

const authmiddleware = async (req, res, next) => {

    const jwttoken = extractAuthToken(req);

    if (!jwttoken) {
        logger.debug("Authentication token not provided");
        return res.status(401).json({ message: "Unauthorized HTTP, Token not provided" });
    }

    try {
        const decodedToken = jwt.verify(jwttoken, process.env.JWT_KEY);
        let userData;
        let userType;

        if (decodedToken.userType === "Manager" || decodedToken.role === "Manager" || (decodedToken.employeeId && decodedToken.ownerId)) {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (employeeDbConnection) {
                const CentralEmp = Employee(employeeDbConnection);
                userData = await CentralEmp.findOne({ _id: decodedToken.employeeId, "tokens.token": jwttoken }).select("-password");
                if (userData) {
                    const JobHistoryModel = employeeDbConnection.models?.JobHistory || JobHistory(employeeDbConnection);
                    const tokenOwnerNumericId = Number(decodedToken.ownerNumericId);
                    const baseJobQuery = { employeeid: userData.employeeid, status: true };
                    if (Number.isFinite(tokenOwnerNumericId) && tokenOwnerNumericId > 0) {
                        baseJobQuery.ownerid = tokenOwnerNumericId;
                    }
                    const activeJob =
                        (await JobHistoryModel.findOne({ ...baseJobQuery, availabilitystatus: "Active" }).sort({ _id: -1 }).lean()) ||
                        (await JobHistoryModel.findOne(baseJobQuery).sort({ _id: -1 }).lean());

                    const resolvedOwnerId = Number(activeJob?.ownerid ?? 0);
                    if (!Number.isFinite(resolvedOwnerId) || resolvedOwnerId <= 0) {
                        return res.status(403).json({ message: "Forbidden: Manager account is not bound to an active tenant." });
                    }

                    req.managerOwnerId = resolvedOwnerId;
                    if (typeof userData.set === "function") {
                        userData.set("ownerid", resolvedOwnerId, { strict: false });
                    } else {
                        userData.ownerid = resolvedOwnerId;
                    }
                    userType = "Manager";
                }
            }
        }

        if (!userData) {
            if (decodedToken.employeeId) {
                const empDb = await resolveEmployeeAuthDb(req);
                if (empDb) {
                    userData = await Employee(empDb).findOne({ _id: decodedToken.employeeId, "tokens.token": jwttoken }).select("-password");
                    userType = "Employee";
                }
            } else if (decodedToken.customerId) {
                const custDb = await resolveCustomerAuthDb(req);
                if (custDb) {
                    userData = await Customer(custDb).findOne({ _id: decodedToken.customerId, "tokens.token": jwttoken }).select("-password");
                    userType = "Customer";
                }
            } else if (decodedToken.adminId) {
                const adminDb = await resolveAdminAuthDb(req);
                if (adminDb) {
                    userData = await Admin(adminDb).findOne({ _id: decodedToken.adminId, "tokens.token": jwttoken }).select("-password");
                    userType = "Admin";
                }
            } else if (decodedToken.ownerId) {
                const adminDb = await resolveAdminAuthDb(req);
                if (adminDb) {
                    userData = await Owner(adminDb).findOne({ _id: decodedToken.ownerId, "tokens.token": jwttoken }).select("-password");
                    userType = "Owner";
                }
            }
        }

        if (!userData) {
            logger.warn("Token mismatch or user not found");
            return res.status(401).json({ message: "Unauthorized, Token does not match" });
        }

        req.user = userData;
        req.userType = userType;
        req.token = jwttoken;

        next();

    } catch (error) {
        if (error.name === "TokenExpiredError") {
            try {
                const decoded = jwt.decode(jwttoken);
                const nowInSec = Math.floor(Date.now() / 1000);

                if (decoded?.ownerId && !decoded?.employeeId) {
                    const adminDb = await resolveAdminAuthDb(req);
                    if (adminDb) {
                        await Owner(adminDb).updateOne(
                            { _id: decoded.ownerId },
                            {
                                $pull: {
                                    tokens: { token: jwttoken },
                                    fcmTokens: { authToken: jwttoken }
                                }
                            }
                        );
                        const ownerDoc = await Owner(adminDb).findById(decoded.ownerId).select("tokens fcmTokens");
                        if (ownerDoc) {
                            const hasActive = (ownerDoc.tokens || []).some(t => {
                                try {
                                    const d = jwt.decode(t.token);
                                    return d && d.exp && d.exp > nowInSec;
                                } catch {
                                    return false;
                                }
                            });
                            if (!hasActive) {
                                await Owner(adminDb).updateOne(
                                    { _id: decoded.ownerId },
                                    { $set: { tokens: [], fcmTokens: [] } }
                                );
                            }
                        }
                    }
                } else if (decoded?.adminId) {
                    const adminDb = await resolveAdminAuthDb(req);
                    if (adminDb) {
                        await Admin(adminDb).updateOne(
                            { _id: decoded.adminId },
                            {
                                $pull: {
                                    tokens: { token: jwttoken },
                                    fcmTokens: { authToken: jwttoken }
                                }
                            }
                        );
                        const adminDoc = await Admin(adminDb).findById(decoded.adminId).select("tokens fcmTokens");
                        if (adminDoc) {
                            const hasActive = (adminDoc.tokens || []).some(t => {
                                try {
                                    const d = jwt.decode(t.token);
                                    return d && d.exp && d.exp > nowInSec;
                                } catch {
                                    return false;
                                }
                            });
                            if (!hasActive) {
                                await Admin(adminDb).updateOne(
                                    { _id: decoded.adminId },
                                    { $set: { tokens: [], fcmTokens: [] } }
                                );
                            }
                        }
                    }
                } else if (decoded?.employeeId) {
                    const empPull = {
                        $pull: {
                            tokens: { token: jwttoken },
                            fcmTokens: { authToken: jwttoken }
                        }
                    };
                    const empDb = await resolveEmployeeAuthDb(req);
                    if (empDb) {
                        const CentralEmp = Employee(empDb);
                        await CentralEmp.updateOne(
                            { _id: decoded.employeeId },
                            empPull
                        );
                    }
                } else if (decoded?.customerId) {
                    const custDb = await resolveCustomerAuthDb(req);
                    if (custDb) {
                        await Customer(custDb).updateOne(
                            { _id: decoded.customerId },
                            {
                                $pull: {
                                    tokens: { token: jwttoken },
                                    fcmTokens: { authToken: jwttoken }
                                }
                            }
                        );
                    }
                }
            } catch (cleanupErr) {
                logger.error("Error removing expired token from database", cleanupErr);
            }
            return res.status(401).json({ message: "Token expired, please log in again" });
        } else {
            return res.status(401).json({ message: "Invalid token, please log in again" });
        }
    }
};

module.exports = { authmiddleware };