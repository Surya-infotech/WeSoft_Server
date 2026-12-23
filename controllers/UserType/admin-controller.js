const Admin = require("../../models/UserType/admin-model");
const loginActivitySchema = require("../../models/AdminPanel/System/Setting/loginactivity-model");
const MiscSetting = require("../../models/AdminPanel/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { uploadToS3, deleteImageFromS3 } = require("../../utils/s3Config-admin");
const { sendAdminLoginNotificationEmail, formatLoginDateTime } = require("../../utils/loginEmailService");
const { ADMIN_COOKIE_NAME, getAdminCookieOptions, getAdminClearCookieOptions } = require("../../utils/cookieConfig");
const { getPublicErrorPayload } = require("../../middlewares/securityMiddleware");

const cleanPhone = (val) => {
    if (!val || typeof val !== 'string') return val;
    const trimmed = val.trim();
    return trimmed.startsWith('+')
        ? '+' + trimmed.slice(1).replace(/[\s\-().]/g, '')
        : trimmed.replace(/[\s\-().]/g, '');
};

const verifyToken = async (req, res) => {
    const cookieToken = req.cookies?.[ADMIN_COOKIE_NAME];
    const rawHeader = req.headers.authorization?.split(" ")[1];
    const headerToken = rawHeader && rawHeader !== "cookie_session" && rawHeader !== "null" ? rawHeader : "";
    const token = headerToken || cookieToken;

    if (!token) return res.status(401).json({ message: "Token missing" });

    try {
        const decoded = jwt.verify(token, process.env.JWT_KEY);
        const admin = await Admin(req.db).findById(decoded.adminId);
        const isValidToken = admin && Array.isArray(admin.tokens) && admin.tokens.some(t => t.token === token);
        if (!admin || !isValidToken) return res.status(401).json({ message: "Invalid token" });

        return res.status(200).json({ message: "Token is valid" });
    } catch (error) {
        if (error.name === "TokenExpiredError") return res.status(401).json({ message: "Token expired" });

        console.log("Token verification error");
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

const login_admin = async (req, res) => {
    try {
        const { email, password, browserdetails, ipaddress, device, location } = req.body;
        if (!email || !password) return res.status(400).json({ message: "All fields are required" });

        const admin = await Admin(req.db).findOne({ email });
        if (!admin) return res.status(404).json({ message: "Invalid Email" });

        const isPasswordValid = await bcrypt.compare(password, admin.password);
        if (!isPasswordValid) return res.status(401).json({ message: "Invalid Password" });

        const token = await admin.generateToken();

        const loginTimestamp = new Date().toISOString();
        const clientIp = ipaddress || req.headers["x-forwarded-for"]?.split(",")[0] || req.ip || "Unknown";
        const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";
        const clientDevice = device || "Desktop";

        if (!Array.isArray(admin.tokens)) {
            admin.tokens = [];
        }

        if (typeof admin.removeExpiredTokens === "function") {
            admin.removeExpiredTokens();
        } else {
            const nowInSeconds = Math.floor(Date.now() / 1000);
            admin.tokens = admin.tokens.filter((item) => {
                try {
                    const decoded = jwt.decode(item.token);
                    return decoded && decoded.exp && decoded.exp > nowInSeconds;
                } catch {
                    return false;
                }
            });
        }

        admin.tokens.push({
            token: token,
            device: clientDevice,
            browser: clientBrowser,
            ipaddress: clientIp,
            createdAt: loginTimestamp,
        });

        if (admin.tokens.length > 10) {
            admin.tokens = admin.tokens.slice(-10);
        }

        admin.updatedAt = loginTimestamp;
        await admin.save();

        try {
            const LoginActivityModel = req.db.model("AdminLoginActivity", loginActivitySchema);
            const maxLoginActivityId = await LoginActivityModel.findOne().sort({ loginacitivityid: -1 });
            const nextLoginActivityId = maxLoginActivityId ? parseInt(maxLoginActivityId.loginacitivityid) + 1 : 1;

            const clientIp = ipaddress || req.headers["x-forwarded-for"]?.split(",")[0] || req.ip || "Unknown";
            const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";

            const newActivity = new LoginActivityModel({
                loginacitivityid: nextLoginActivityId,
                adminid: admin.adminid,
                browserdetails: clientBrowser,
                ipaddress: clientIp,
                device: device || "Desktop",
                location: location || "Unknown",
                login: new Date().toISOString()
            });
            await newActivity.save();
        } catch (activityError) {
            console.error("Failed to record admin login activity:", activityError);
        }

        // Dispatch login notification email to the super admin via Lambda
        try {
            const clientIp = ipaddress || req.headers["x-forwarded-for"]?.split(",")[0] || req.ip || "Unknown";
            const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";
            const loginTimestamp = new Date().toISOString();

            sendAdminLoginNotificationEmail({
                adminEmail: admin.email,
                adminName: [admin.adminfirstname, admin.adminlastname].filter(Boolean).join(" ") || "Super Admin",
                loginTime: formatLoginDateTime(loginTimestamp),
                ipAddress: clientIp,
                browserDetails: clientBrowser,
                device: device || "Desktop",
                location: location || "Unknown",
            }).catch((emailErr) => {
                console.error("[admin-login-email] Async error sending admin login email:", emailErr);
            });
        } catch (emailDispatchError) {
            console.error("[admin-login-email] Error initiating admin login email:", emailDispatchError);
        }

        // Set secure HttpOnly cookie for admin session authentication
        res.cookie(ADMIN_COOKIE_NAME, token, getAdminCookieOptions());

        return res.status(200).json({ message: "Login successful", token });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getAdminLoginActivity = async (req, res) => {
    try {
        const LoginActivityModel = req.db.model("AdminLoginActivity", loginActivitySchema);
        const MiscSettingModel = MiscSetting(req.db);

        const activities = await LoginActivityModel.find().sort({ login: -1 });
        const miscSettings = await MiscSettingModel.findOne();

        const dateFormat = miscSettings?.dateFormat || "DD/MM/YYYY";
        const timeFormat = miscSettings?.timeFormat || "hh:mm A";
        const timeZone = miscSettings?.timeZone || "Asia/Kolkata";

        const formattedActivities = activities.map(activity => {
            const activityObj = activity.toObject();
            const formattedLogin = activityObj.login
                ? moment.tz(activityObj.login, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "";
            return {
                ...activityObj,
                loginFormatted: formattedLogin
            };
        });

        return res.status(200).json({
            message: "Login activity fetched successfully",
            activities: formattedActivities,
            miscSettings: miscSettings ? {
                timeZone: miscSettings.timeZone,
                dateFormat: miscSettings.dateFormat,
                timeFormat: miscSettings.timeFormat
            } : null
        });
    } catch (error) {
        console.error("Error fetching admin login activity:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getAdminDetailsById = async (req, res) => {
    try {
        const admin = await Admin(req.db).findOne();
        if (!admin) return res.status(404).json({ message: "Admin not found" });

        const adminDetails = {
            adminfirstname: admin.adminfirstname || "",
            adminlastname: admin.adminlastname || "",
            email: admin.email || "",
            phone: cleanPhone(admin.phone || ""),
            gender: admin.gender || "",
            address: admin.address || "",
            countryname: admin.countryname || "",
            statename: admin.statename || "",
            cityname: admin.cityname || "",
            countryid: admin.countryid || "",
            stateid: admin.stateid || "",
            cityid: admin.cityid || "",
            profileimage: admin.profileimage || ""
        };

        return res.status(200).json({ message: "Admin details fetched successfully", admin: adminDetails });
    } catch (error) {
        console.log("Error fetching admin details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateAdmin = async (req, res) => {
    try {
        const admin = await Admin(req.db).findOne();
        if (!admin) return res.status(404).json({ message: "Admin not found" });

        uploadToS3("profileimage")(req, res, async function (err) {
            if (err) {
                console.log("Error uploading profile image:", err);
                return res.status(500).json(getPublicErrorPayload(err, "Error uploading profile image"));
            }

            const updateData = req.body;

            if (req.file) {
                if (admin.profileimage) {
                    await deleteImageFromS3(admin.profileimage, "profileimage");
                }
                admin.profileimage = req.file.location;
            }

            // Update admin fields
            admin.adminfirstname = updateData.firstname || admin.adminfirstname;
            admin.adminlastname = updateData.lastname || admin.adminlastname;
            admin.email = updateData.email || admin.email;
            admin.phone = updateData.phone !== undefined ? cleanPhone(updateData.phone) : admin.phone;
            admin.address = updateData.address || admin.address;
            admin.gender = updateData.gender || admin.gender;
            admin.countryname = updateData.countryname || admin.countryname;
            admin.statename = updateData.statename || admin.statename;
            admin.cityname = updateData.cityname || admin.cityname;
            admin.countryid = updateData.countryid || admin.countryid;
            admin.stateid = updateData.stateid || admin.stateid;
            admin.cityid = updateData.cityid || admin.cityid;
            admin.updatedAt = new Date().toISOString();

            await admin.save();

            return res.status(200).json({ message: "Admin details updated successfully", admin });
        });
    } catch (error) {
        console.log("Error updating admin details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const logout_admin = async (req, res) => {
    try {
        // Clear HttpOnly cookie on logout
        res.clearCookie(ADMIN_COOKIE_NAME, getAdminClearCookieOptions());

        const authHeader = req.header("Authorization");
        const cookieToken = req.cookies?.[ADMIN_COOKIE_NAME];
        const jwttoken = req.token || cookieToken || (authHeader ? authHeader.replace("Bearer", "").trim() : (req.body?.token || ""));

        if (!jwttoken) {
            return res.status(200).json({ success: true, message: "Logged out successfully" });
        }

        let adminId = req.user?._id;
        if (!adminId) {
            try {
                const decoded = jwt.decode(jwttoken);
                adminId = decoded?.adminId;
            } catch {
                // ignore
            }
        }

        const fcmTokenToRemove = req.body?.fcmToken ? String(req.body.fcmToken).trim() : null;

        if (adminId) {
            await Admin(req.db).updateOne(
                { _id: adminId },
                {
                    $pull: {
                        tokens: { token: jwttoken },
                        fcmTokens: { authToken: jwttoken }
                    }
                }
            );
            if (fcmTokenToRemove) {
                await Admin(req.db).updateOne(
                    { _id: adminId },
                    { $pull: { fcmTokens: { token: fcmTokenToRemove } } }
                );
            }
            const currentAdmin = await Admin(req.db).findById(adminId).select("tokens fcmTokens");
            if (currentAdmin) {
                const nowSec = Math.floor(Date.now() / 1000);
                const activeRemaining = (currentAdmin.tokens || []).some(t => {
                    try {
                        const d = jwt.decode(t.token);
                        return d && d.exp && d.exp > nowSec;
                    } catch {
                        return false;
                    }
                });
                if (!activeRemaining) {
                    await Admin(req.db).updateOne({ _id: adminId }, { $set: { tokens: [], fcmTokens: [] } });
                }
            }
        } else {
            await Admin(req.db).updateMany(
                { "tokens.token": jwttoken },
                {
                    $pull: {
                        tokens: { token: jwttoken },
                        fcmTokens: { authToken: jwttoken }
                    }
                }
            );
            if (fcmTokenToRemove) {
                await Admin(req.db).updateMany(
                    { "fcmTokens.token": fcmTokenToRemove },
                    { $pull: { fcmTokens: { token: fcmTokenToRemove } } }
                );
            }
        }

        return res.status(200).json({ success: true, message: "Admin logged out successfully and token removed" });
    } catch (error) {
        console.error("Error in logout_admin:", error);
        return res.status(500).json({ success: false, message: "Server error during logout" });
    }
};

const saveFcmToken = async (req, res) => {
    try {
        const { fcmToken, device } = req.body;
        if (!fcmToken || !String(fcmToken).trim()) {
            return res.status(400).json({ success: false, message: "fcmToken is required" });
        }

        const adminId = req.user?._id;
        if (!adminId) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const admin = await Admin(req.db).findById(adminId);
        if (!admin) {
            return res.status(404).json({ success: false, message: "Admin not found" });
        }

        const currentAuthToken = req.token || (req.header("Authorization") ? req.header("Authorization").replace("Bearer", "").trim() : "");
        admin.addFcmToken(fcmToken, device || "Web", currentAuthToken);
        await admin.save();

        return res.status(200).json({ success: true, message: "FCM token saved successfully" });
    } catch (error) {
        console.error("Error saving admin FCM token:", error);
        return res.status(500).json({ success: false, message: "Server error saving FCM token" });
    }
};

const removeFcmToken = async (req, res) => {
    try {
        const { fcmToken } = req.body;
        const cleanToken = fcmToken ? String(fcmToken).trim() : "";
        if (!cleanToken) {
            return res.status(400).json({ success: false, message: "fcmToken is required" });
        }

        let adminId = req.user?._id;
        if (!adminId) {
            const authHeader = typeof req.header === "function" ? req.header("Authorization") : req.headers?.authorization;
            const headerToken = authHeader ? authHeader.replace(/^Bearer\s+/i, "").trim() : "";
            const cookieToken = req.cookies?.[ADMIN_COOKIE_NAME];
            const jwttoken = req.token
                || (headerToken && headerToken !== "cookie_session" && headerToken !== "null" ? headerToken : "")
                || cookieToken;
            if (jwttoken) {
                try {
                    const decoded = jwt.decode(jwttoken);
                    if (decoded?.adminId) adminId = decoded.adminId;
                } catch { /* ignore malformed JWT */ }
            }
        }
        if (adminId) {
            // Use atomic $pull so concurrent logout/token removal requests never fail with Mongoose VersionError.
            await Admin(req.db).updateOne(
                { _id: adminId },
                { $pull: { fcmTokens: { token: cleanToken } } }
            );
        } else {
            await Admin(req.db).updateMany(
                { "fcmTokens.token": cleanToken },
                { $pull: { fcmTokens: { token: cleanToken } } }
            );
        }

        return res.status(200).json({ success: true, message: "FCM token removed successfully" });
    } catch (error) {
        console.error("Error removing admin FCM token:", error);
        return res.status(500).json({ success: false, message: "Server error removing FCM token" });
    }
};

module.exports = {
    logout_admin, verifyToken, login_admin, getAdminDetailsById, updateAdmin, getAdminLoginActivity,
    saveFcmToken, removeFcmToken,
};