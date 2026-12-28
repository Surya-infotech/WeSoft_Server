const Employee = require("../../../models/UserType/employee-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const DateTime = require("../../../models/Employee/Setting/datetime-model");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const {
    generateOTP,
    normalizePhoneForStorage,
    formatPhoneNumber,
    isValidE164Phone,
    getCanonicalOtpKey,
    checkOtpSendCooldown,
    sendTransactionalSms,
    mapSnsErrorToHttp,
} = require("../../../utils/snsOtpService");

const employeePhoneSigninOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [phone, data] of employeePhoneSigninOtpStore.entries()) {
        if (now > data.expiresAt) {
            employeePhoneSigninOtpStore.delete(phone);
        }
    }
}, 60000);

function generateRandomString(length) {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    return result;
}

const findEmployeeByPhone = async (Emp, phone) => {
    let employee = await Emp.findOne({ phone });
    if (employee) return employee;

    const normalizedInput = normalizePhoneForStorage(phone);
    const canonicalInput = getCanonicalOtpKey(phone);
    if (!normalizedInput) return null;

    employee = await Emp.findOne({ phone: normalizedInput });
    if (employee) return employee;

    const last10 = normalizedInput.length >= 10 ? normalizedInput.slice(-10) : normalizedInput;

    const docs = await Emp.find({}).select("_id phone").lean();
    const matched = docs.find((doc) => {
        const docPhone = normalizePhoneForStorage(String(doc.phone ?? ""));
        if (!docPhone) return false;
        if (docPhone === normalizedInput) return true;
        if (canonicalInput && getCanonicalOtpKey(String(doc.phone ?? "")) === canonicalInput) return true;
        if (docPhone.length >= 10 && docPhone.slice(-10) === last10) return true;
        return false;
    });
    if (!matched) return null;
    const doc = await Emp.findById(matched._id).exec();
    return doc || null;
};

const buildEmployeeSigninResponse = async (db, employee, clientInfo = {}) => {
    const JobH = JobHistory(db);
    const activeJob = await JobH.findOne({ employeeid: employee.employeeid, status: true, availabilitystatus: "Active" });
    const employeeRole = activeJob && activeJob.role ? activeJob.role : null;
    const employeename = (employee.employeefirstname || "Staff") + " " + (employee.employeelastname || "Employee");

    const DateTimeModel = DateTime(db);
    const datetime = await DateTimeModel.findOne({ employeeid: employee.employeeid });

    const token = jwt.sign(
        { employeeId: employee._id },
        process.env.JWT_KEY
    );
    if (!Array.isArray(employee.tokens)) {
        employee.tokens = [];
    }
    if (typeof employee.removeExpiredTokens === "function") {
        employee.removeExpiredTokens();
    }

    const clientDevice = clientInfo.device || clientInfo.devicedetails || "Employee App";
    const clientBrowser = clientInfo.browserdetails || clientInfo.browser || "App";
    const clientIp = clientInfo.ipaddress || clientInfo.ipAddress || "Unknown";

    employee.tokens.push({
        token: token,
        device: clientDevice,
        browser: clientBrowser,
        ipaddress: clientIp,
        createdAt: new Date().toISOString(),
    });
    if (employee.tokens.length > 10) {
        employee.tokens = employee.tokens.slice(-10);
    }

    const loginFcmToken = typeof clientInfo.fcmToken === "string" ? clientInfo.fcmToken.trim() : "";
    if (loginFcmToken && typeof employee.addFcmToken === "function") {
        employee.addFcmToken(loginFcmToken, clientDevice, token);
    }

    await employee.save();

    return {
        token,
        id: employee._id,
        role: employeeRole,
        employeename,
        employeeid: employee.employeeid,
        empid: employee.empid,
        dateformat: datetime?.dateformat || "DD/MM/YYYY",
        timeformat: datetime?.timeformat || "hh:mm A",
        timezone: datetime?.timezone || "Asia/Kolkata"
    };
};

const signinWithPhoneSendOtp = async (req, res) => {
    try {
        const { phone } = req.body;

        if (!phone) return res.status(400).json({ message: "Phone number is required" });

        const phoneRegex = /^[\d\s\-+()]+$/;
        if (!phoneRegex.test(String(phone))) return res.status(400).json({ message: "Invalid phone number format" });

        const formattedPhone = formatPhoneNumber(phone);
        if (!isValidE164Phone(formattedPhone)) {
            return res.status(400).json({
                message: "Invalid phone number. Please provide a valid phone number with country code."
            });
        }

        const otpKey = getCanonicalOtpKey(phone);
        const existingOtpData = employeePhoneSigninOtpStore.get(otpKey);
        const cooldownError = checkOtpSendCooldown(existingOtpData, { cooldownMs: 30000, maxResend: 5 });
        if (cooldownError) {
            return res.status(cooldownError.status).json({ message: cooldownError.message });
        }

        const otp = generateOTP();
        const now = Date.now();
        const expiresAt = now + OTP_EXPIRY_TIME;
        const previousSendCount = existingOtpData && now <= existingOtpData.expiresAt
            ? (existingOtpData.sendCount || 0)
            : 0;
        employeePhoneSigninOtpStore.set(otpKey, {
            otp,
            expiresAt,
            attempts: 0,
            maxAttempts: 5,
            originalPhone: phone,
            lastSentAt: now,
            sendCount: previousSendCount + 1,
        });

        const message = `WeSoft: ${otp} is your OTP to sign in. Valid for 5 minutes. Do not share this OTP with anyone.`;

        try {
            await sendTransactionalSms({ phoneNumber: formattedPhone, message });
        } catch (snsError) {
            employeePhoneSigninOtpStore.delete(otpKey);
            console.error("⚠️ AWS SNS SMS dispatch error (employee signin):", snsError?.message || snsError);
            const mapped = mapSnsErrorToHttp(snsError);
            return res.status(mapped.status).json({ message: mapped.message });
        }

        return res.status(200).json({
            message: "An OTP has been sent to your phone to sign in to WeSoft.",
            phone,
            expiresIn: "5 minutes"
        });
    } catch (error) {
        console.error("Error in signinWithPhoneSendOtp:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const signinWithPhoneVerify = async (req, res) => {
    try {
        const { phone, otp, device, devicedetails, browserdetails, browser, ipaddress, ipAddress, location, fcmToken } = req.body;

        if (!phone || !otp) {
            return res.status(400).json({ message: "Phone number and OTP are required" });
        }

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(String(otp))) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const otpKey = getCanonicalOtpKey(phone);
        const normalizedPhone = normalizePhoneForStorage(phone);
        let otpData = employeePhoneSigninOtpStore.get(otpKey) || employeePhoneSigninOtpStore.get(normalizedPhone);
        let matchedKey = employeePhoneSigninOtpStore.has(otpKey) ? otpKey : normalizedPhone;

        if (!otpData && normalizedPhone.length >= 10) {
            const last10 = normalizedPhone.slice(-10);
            for (const [storedPhone, data] of employeePhoneSigninOtpStore.entries()) {
                if (storedPhone.slice(-10) === last10) {
                    otpData = data;
                    matchedKey = storedPhone;
                    break;
                }
            }
        }

        if (!otpData) {
            return res.status(404).json({
                message: "OTP not found or expired. Please request a new OTP."
            });
        }

        if (Date.now() > otpData.expiresAt) {
            employeePhoneSigninOtpStore.delete(matchedKey);
            return res.status(400).json({
                message: "OTP has expired. Please request a new OTP."
            });
        }
        if (otpData.attempts >= otpData.maxAttempts) {
            employeePhoneSigninOtpStore.delete(matchedKey);
            return res.status(429).json({
                message: "Maximum verification attempts exceeded. Please request a new OTP."
            });
        }
        if (otpData.otp !== String(otp)) {
            otpData.attempts += 1;
            const remainingAttempts = otpData.maxAttempts - otpData.attempts;
            return res.status(400).json({
                message: `Invalid OTP. ${remainingAttempts} attempt(s) remaining.`,
                remainingAttempts
            });
        }

        employeePhoneSigninOtpStore.delete(matchedKey);

        const empDb = await resolveEmployeeDb(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable" });
        const Emp = Employee(empDb);
        let employee = await findEmployeeByPhone(Emp, phone);

        if (!employee || !employee._id) {
            const maxEmp = await Emp.findOne().sort({ employeeid: -1 });
            const nextEmpId = maxEmp && maxEmp.employeeid ? parseInt(maxEmp.employeeid, 10) + 1 : 1;
            let empid;
            let empidExists;

            do {
                empid = generateRandomString(10);
                empidExists = await Emp.findOne({ empid: empid });
            } while (empidExists);

            employee = new Emp({
                employeeid: nextEmpId,
                empid,
                employeefirstname: "Staff",
                employeelastname: "",
                email: ``,
                phone: String(phone).trim(),
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            await employee.save();

            const DateTimeModel = DateTime(empDb);
            const defaultDateTimeSettings = new DateTimeModel({
                employeeid: employee.employeeid,
                dateformat: 'DD/MM/YYYY',
                timeformat: 'hh:mm A',
                timezone: 'Asia/Kolkata',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            await defaultDateTimeSettings.save();
        } else {
            if (!employee.empid) {
                let empid;
                let empidExists;

                do {
                    empid = generateRandomString(10);
                    empidExists = await Emp.findOne({ empid: empid });
                } while (empidExists);

                employee.empid = empid;
                await employee.save();
            }

            const DateTimeModel = DateTime(empDb);
            const existingDateTime = await DateTimeModel.findOne({ employeeid: employee.employeeid });
            if (!existingDateTime) {
                const defaultDateTimeSettings = new DateTimeModel({
                    employeeid: employee.employeeid,
                    dateformat: 'DD/MM/YYYY',
                    timeformat: 'hh:mm A',
                    timezone: 'Asia/Kolkata',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                });
                await defaultDateTimeSettings.save();
            }
        }

        const clientIp = ipaddress || ipAddress || req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || req.ip || "Unknown";
        const clientDevice = device || devicedetails || "Employee App";
        const clientBrowser = browserdetails || browser || req.headers["user-agent"] || "App";
        const clientLocation = location || "Unknown";

        const responsePayload = await buildEmployeeSigninResponse(empDb, employee, {
            device: clientDevice,
            browserdetails: clientBrowser,
            ipaddress: clientIp,
            location: clientLocation,
            fcmToken,
        });
        return res.status(200).json(responsePayload);
    } catch (error) {
        console.error("Error in signinWithPhoneVerify:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const resolveEmployeeDb = async (req) => {
    if (req.userRole === "employee" && req.db) {
        return req.db;
    }
    await connectEmployeeDB();
    return getEmployeeDBConnection();
};

const extractBearerToken = (req) => {
    if (req.token) return String(req.token).trim();
    const authHeader = req.header("Authorization");
    if (authHeader) return authHeader.replace(/^Bearer\s*/i, "").trim();
    return req.body?.token ? String(req.body.token).trim() : "";
};

const logoutEmployee = async (req, res) => {
    try {
        const jwttoken = extractBearerToken(req);
        const cleanFcmToken = typeof req.body?.fcmToken === "string" ? req.body.fcmToken.trim() : "";

        if (!jwttoken) {
            return res.status(400).json({ success: false, message: "Token is required for logout" });
        }

        let employeeId = req.user?._id || req.body?.employeeId || req.body?.id;
        if (!employeeId) {
            try {
                const decoded = jwt.decode(jwttoken);
                employeeId = decoded?.employeeId;
            } catch {
                // ignore decode error
            }
        }

        const fcmPullCondition = cleanFcmToken
            ? { $or: [{ authToken: jwttoken }, { token: cleanFcmToken }] }
            : { authToken: jwttoken };
        const pullQuery = {
            $pull: {
                tokens: { token: jwttoken },
                fcmTokens: fcmPullCondition,
            }
        };

        const employeeDb = await resolveEmployeeDb(req);
        if (employeeDb) {
            const Emp = Employee(employeeDb);
            const employee = await Emp.findOne({ "tokens.token": jwttoken });
            if (employee) {
                if (typeof employee.removeToken === "function") {
                    employee.removeToken(jwttoken);
                } else if (Array.isArray(employee.tokens)) {
                    employee.tokens = employee.tokens.filter((item) => item.token !== jwttoken);
                }
                if (cleanFcmToken && typeof employee.removeFcmToken === "function") {
                    employee.removeFcmToken(cleanFcmToken);
                }
                if (typeof employee.removeExpiredTokens === "function") {
                    employee.removeExpiredTokens();
                }
                await employee.save();
            } else {
                if (employeeId && mongoose.isValidObjectId(employeeId)) {
                    await Emp.updateOne({ _id: employeeId }, pullQuery).catch(() => { });
                } else if (employeeId) {
                    await Emp.updateOne({ employeeid: employeeId }, pullQuery).catch(() => { });
                }
                await Emp.updateOne({ "tokens.token": jwttoken }, pullQuery).catch(() => { });
                if (cleanFcmToken) {
                    await Emp.updateMany(
                        { "fcmTokens.token": cleanFcmToken },
                        { $pull: { fcmTokens: { token: cleanFcmToken } } }
                    ).catch(() => { });
                }
            }
        }

        return res.status(200).json({ success: true, message: "Logged out successfully and token removed" });
    } catch (error) {
        console.error("Error in logoutEmployee:", error);
        return res.status(500).json({ success: false, message: "Server error during logout" });
    }
};

const saveEmployeeFcmToken = async (req, res) => {
    try {
        const { fcmToken, device } = req.body;
        if (!fcmToken || typeof fcmToken !== "string" || !fcmToken.trim()) {
            return res.status(400).json({ message: "Valid FCM token is required" });
        }

        const cleanFcmToken = fcmToken.trim();
        const cleanDevice = device || "Employee App";
        const jwttoken = extractBearerToken(req);
        const employeeId = req.user?._id;

        if (!employeeId) {
            return res.status(401).json({ message: "Unauthorized, Employee not found" });
        }

        const employeeDb = await resolveEmployeeDb(req);
        const Emp = Employee(employeeDb);
        const nowIso = new Date().toISOString();

        const updateResult = await Emp.updateOne(
            { _id: employeeId, "fcmTokens.token": cleanFcmToken },
            {
                $set: {
                    "fcmTokens.$.device": cleanDevice,
                    "fcmTokens.$.authToken": jwttoken,
                    "fcmTokens.$.createdAt": nowIso,
                }
            }
        );

        if (updateResult.matchedCount === 0) {
            const pushResult = await Emp.updateOne(
                { _id: employeeId, "fcmTokens.token": { $ne: cleanFcmToken } },
                {
                    $push: {
                        fcmTokens: {
                            $each: [
                                {
                                    token: cleanFcmToken,
                                    authToken: jwttoken,
                                    device: cleanDevice,
                                    createdAt: nowIso,
                                }
                            ],
                            $slice: -20,
                        }
                    }
                }
            );

            // If another concurrent request inserted this token between checks, update it in place cleanly
            if (pushResult.matchedCount === 0) {
                await Emp.updateOne(
                    { _id: employeeId, "fcmTokens.token": cleanFcmToken },
                    {
                        $set: {
                            "fcmTokens.$.device": cleanDevice,
                            "fcmTokens.$.authToken": jwttoken,
                            "fcmTokens.$.createdAt": nowIso,
                        }
                    }
                );
            }
        }

        return res.status(200).json({ message: "FCM token saved successfully" });
    } catch (error) {
        console.error("Error saving employee FCM token:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    signinWithPhoneSendOtp,
    signinWithPhoneVerify,
    logoutEmployee,
    saveEmployeeFcmToken,
};