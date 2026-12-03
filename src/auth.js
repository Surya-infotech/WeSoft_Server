const jwt = require("jsonwebtoken");
const Admin = require("../models/UserType/admin-model");
const Owner = require("../models/UserType/owner-model");
const Customer = require("../models/UserType/customer-model");
const Employee = require("../models/UserType/employee-model");

const { connectEmployeeDB, getEmployeeDBConnection } = require("./employeeDB");

const authmiddleware = async (req, res, next) => {

    const authHeader = req.header("Authorization");
    const cookieToken = req.cookies?.admin_token;
    const jwttoken = cookieToken || (authHeader ? authHeader.replace("Bearer", "").trim() : "");

    if (!jwttoken) {
        console.log("token tokentoken not get");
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
                    userType = "Manager";
                }
            }
        }

        if (!userData) {
            if (req.userRole === "employee" || (decodedToken.employeeId && req.userRole !== "admin")) {
                userData = await Employee(req.db).findOne({ _id: decodedToken.employeeId, "tokens.token": jwttoken }).select("-password");
                userType = "Employee";
            } else if (req.userRole === "customer" || decodedToken.customerId) {
                userData = await Customer(req.db).findOne({ _id: decodedToken.customerId, "tokens.token": jwttoken }).select("-password");
                userType = "Customer";
            } else if (req.userRole === "admin") {
                if (decodedToken.adminId) {
                    userData = await Admin(req.db).findOne({ _id: decodedToken.adminId, "tokens.token": jwttoken }).select("-password");
                    userType = "Admin";
                } else if (decodedToken.ownerId) {
                    userData = await Owner(req.db).findOne({ _id: decodedToken.ownerId, "tokens.token": jwttoken }).select("-password");
                    userType = "Owner";
                }
            } else if (decodedToken.employeeId) {
                userData = await Employee(req.db).findOne({ _id: decodedToken.employeeId, "tokens.token": jwttoken }).select("-password");
                userType = "Employee";
            } else if (decodedToken.adminId) {
                userData = await Admin(req.db).findOne({ _id: decodedToken.adminId, "tokens.token": jwttoken }).select("-password");
                userType = "Admin";
            } else if (decodedToken.ownerId) {
                userData = await Owner(req.db).findOne({ _id: decodedToken.ownerId, "tokens.token": jwttoken }).select("-password");
                userType = "Owner";
            }
        }

        if (!userData) {
            console.log("Token mismatch or user not found");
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
                    await Owner(req.db).updateOne(
                        { _id: decoded.ownerId },
                        {
                            $pull: {
                                tokens: { token: jwttoken },
                                fcmTokens: { authToken: jwttoken }
                            }
                        }
                    );
                    const ownerDoc = await Owner(req.db).findById(decoded.ownerId).select("tokens fcmTokens");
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
                            await Owner(req.db).updateOne(
                                { _id: decoded.ownerId },
                                { $set: { tokens: [], fcmTokens: [] } }
                            );
                        }
                    }
                } else if (decoded?.adminId) {
                    await Admin(req.db).updateOne(
                        { _id: decoded.adminId },
                        {
                            $pull: {
                                tokens: { token: jwttoken },
                                fcmTokens: { authToken: jwttoken }
                            }
                        }
                    );
                    const adminDoc = await Admin(req.db).findById(decoded.adminId).select("tokens fcmTokens");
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
                            await Admin(req.db).updateOne(
                                { _id: decoded.adminId },
                                { $set: { tokens: [], fcmTokens: [] } }
                            );
                        }
                    }
                } else if (decoded?.employeeId) {
                    const empPull = {
                        $pull: {
                            tokens: { token: jwttoken },
                            fcmTokens: { authToken: jwttoken }
                        }
                    };
                    await connectEmployeeDB();
                    const employeeDbConnection = getEmployeeDBConnection();
                    if (employeeDbConnection) {
                        const CentralEmp = Employee(employeeDbConnection);
                        await CentralEmp.updateOne(
                            { _id: decoded.employeeId },
                            empPull
                        );
                    }
                    if (req.db) {
                        await Employee(req.db).updateOne(
                            { _id: decoded.employeeId },
                            empPull
                        );
                    }
                } else if (decoded?.customerId) {
                    if (req.db) {
                        await Customer(req.db).updateOne(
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
                console.error("Error removing expired token from database:", cleanupErr);
            }
            return res.status(401).json({ message: "Token expired, please log in again" });
        } else {
            return res.status(401).json({ message: "Invalid token, please log in again" });
        }
    }
};

module.exports = { authmiddleware };