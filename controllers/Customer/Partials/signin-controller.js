const Customer = require("../../../models/UserType/customer-model");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const DateTime = require("../../../models/Customer/Setting/datetime-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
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
const { CUSTOMER_COOKIE_NAME, getAuthCookieOptions, getAuthClearCookieOptions } = require("../../../utils/cookieConfig");

const customerPhoneSigninOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [phone, data] of customerPhoneSigninOtpStore.entries()) {
        if (now > data.expiresAt) {
            customerPhoneSigninOtpStore.delete(phone);
        }
    }
}, 60000);

const findCustomerByPhone = async (Cus, phone) => {
    let customer = await Cus.findOne({ phone });
    if (customer) return customer;

    const normalizedInput = normalizePhoneForStorage(phone);
    const canonicalInput = getCanonicalOtpKey(phone);
    if (!normalizedInput) return null;

    customer = await Cus.findOne({ phone: normalizedInput });
    if (customer) return customer;

    const docs = await Cus.find({}).select("_id phone").lean();
    const matched = docs.find((doc) => {
        const docDigits = normalizePhoneForStorage(String(doc.phone ?? ""));
        const docCanonical = getCanonicalOtpKey(String(doc.phone ?? ""));
        return docDigits === normalizedInput || (canonicalInput && docCanonical === canonicalInput);
    });
    if (!matched) return null;
    const doc = await Cus.findById(matched._id).exec();
    return doc || null;
};

const DEFAULT_CUSTOMER_DATETIME = {
    dateformat: "DD/MM/YYYY",
    timeformat: "hh:mm A",
    timezone: "Asia/Kolkata",
};

const getOrCreateCustomerDateTime = async (db, customer, Cus) => {
    try {
        if (!customer) return { ...DEFAULT_CUSTOMER_DATETIME };

        if (customer.customerid == null && Cus) {
            const maxCustomerId = await Cus.findOne().sort({ customerid: -1 });
            customer.customerid = maxCustomerId && maxCustomerId.customerid ? parseInt(maxCustomerId.customerid, 10) + 1 : 1;
        }

        const DateTimeModel = DateTime(db);
        let datetime = customer.customerid != null ? await DateTimeModel.findOne({ customerid: customer.customerid }) : null;

        if (!datetime && customer.customerid != null) {
            try {
                datetime = new DateTimeModel({
                    customerid: customer.customerid,
                    dateformat: DEFAULT_CUSTOMER_DATETIME.dateformat,
                    timeformat: DEFAULT_CUSTOMER_DATETIME.timeformat,
                    timezone: DEFAULT_CUSTOMER_DATETIME.timezone,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                });
                await datetime.save();
            } catch (createErr) {
                console.error("Error creating default datetime settings for customer:", createErr);
            }
        }

        return {
            dateformat: datetime?.dateformat || DEFAULT_CUSTOMER_DATETIME.dateformat,
            timeformat: datetime?.timeformat || DEFAULT_CUSTOMER_DATETIME.timeformat,
            timezone: datetime?.timezone || DEFAULT_CUSTOMER_DATETIME.timezone,
        };
    } catch (err) {
        console.error("Error resolving customer datetime settings:", err);
        return { ...DEFAULT_CUSTOMER_DATETIME };
    }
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
        const existingOtpData = customerPhoneSigninOtpStore.get(otpKey);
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
        customerPhoneSigninOtpStore.set(otpKey, {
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
            customerPhoneSigninOtpStore.delete(otpKey);
            console.error("⚠️ AWS SNS SMS dispatch error (customer signin):", snsError?.message || snsError);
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
        const { phone, otp } = req.body;

        if (!phone || !otp) {
            return res.status(400).json({ message: "Phone number and OTP are required" });
        }

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(String(otp))) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const otpKey = getCanonicalOtpKey(phone);
        const rawDigitsKey = normalizePhoneForStorage(phone);
        const otpData = customerPhoneSigninOtpStore.get(otpKey) || customerPhoneSigninOtpStore.get(rawDigitsKey);
        const matchedKey = customerPhoneSigninOtpStore.has(otpKey) ? otpKey : rawDigitsKey;

        if (!otpData) {
            return res.status(404).json({
                message: "OTP not found or expired. Please request a new OTP."
            });
        }
        if (Date.now() > otpData.expiresAt) {
            customerPhoneSigninOtpStore.delete(matchedKey);
            return res.status(400).json({
                message: "OTP has expired. Please request a new OTP."
            });
        }
        if (otpData.attempts >= otpData.maxAttempts) {
            customerPhoneSigninOtpStore.delete(matchedKey);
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

        customerPhoneSigninOtpStore.delete(matchedKey);

        const customerDb = await resolveCustomerDb(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const Cus = Customer(customerDb);
        let customer = await findCustomerByPhone(Cus, phone);
        let isNewCustomer = false;

        if (!customer || !customer._id) {
            const maxCustomerId = await Cus.findOne().sort({ customerid: -1 });
            const nextCustomerId = maxCustomerId && maxCustomerId.customerid ? parseInt(maxCustomerId.customerid, 10) + 1 : 1;

            customer = new Cus({
                customerid: nextCustomerId,
                customerfirstname: "Walk-In",
                customerlastname: "Customer",
                email: null,
                phone: String(phone).trim(),
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            isNewCustomer = true;
        }

        const token = typeof customer.generateToken === "function"
            ? await customer.generateToken()
            : jwt.sign(
                { customerId: customer._id.toString() },
                process.env.JWT_KEY
            );
        const { browserdetails, browser, devicedetails, device, ipaddress, ipAddress } = req.body;
        const loginTimestamp = new Date().toISOString();
        const clientIp = ipaddress || ipAddress || req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || req.ip || "Unknown";
        const clientBrowser = browserdetails || browser || req.headers["user-agent"] || "Unknown";
        const clientDevice = device || devicedetails || "Mobile";

        if (!Array.isArray(customer.tokens)) {
            customer.tokens = [];
        }

        if (typeof customer.removeExpiredTokens === "function") {
            customer.removeExpiredTokens();
        } else {
            const nowInSeconds = Math.floor(Date.now() / 1000);
            customer.tokens = customer.tokens.filter((item) => {
                try {
                    const decoded = jwt.decode(item.token);
                    return decoded && decoded.exp && decoded.exp > nowInSeconds;
                } catch {
                    return false;
                }
            });
        }

        customer.tokens.push({
            token: token,
            device: clientDevice,
            browser: clientBrowser,
            ipaddress: clientIp,
            createdAt: loginTimestamp,
        });

        if (customer.tokens.length > 10) {
            customer.tokens = customer.tokens.slice(-10);
        }

        const loginFcmToken = typeof req.body?.fcmToken === "string" ? req.body.fcmToken.trim() : "";
        if (loginFcmToken && typeof customer.addFcmToken === "function") {
            customer.addFcmToken(loginFcmToken, clientDevice, token);
        }

        customer.updatedAt = loginTimestamp;
        await customer.save();

        const dateTimeSettings = await getOrCreateCustomerDateTime(customerDb, customer, Cus);

        res.cookie(CUSTOMER_COOKIE_NAME, token, getAuthCookieOptions());

        return res.status(200).json({
            token,
            id: customer._id,
            dateformat: dateTimeSettings.dateformat,
            timeformat: dateTimeSettings.timeformat,
            timezone: dateTimeSettings.timezone,
            isNewCustomer
        });
    } catch (error) {
        console.error("Error in signinWithPhoneVerify:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const resolveCustomerDb = async (req) => {
    if (req.userRole === "customer" && req.db) {
        return req.db;
    }
    await connectCustomerDB();
    return getCustomerDBConnection();
};

const extractBearerToken = (req) => {
    if (req.token) return String(req.token).trim();
    const authHeader = req.header("Authorization");
    const rawHeader = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
    if (rawHeader && rawHeader !== "cookie_session" && rawHeader !== "null") return rawHeader;
    if (req.cookies?.[CUSTOMER_COOKIE_NAME]) return String(req.cookies[CUSTOMER_COOKIE_NAME]).trim();
    return req.body?.token && req.body.token !== "cookie_session" ? String(req.body.token).trim() : "";
};

const logoutCustomer = async (req, res) => {
    try {
        res.clearCookie(CUSTOMER_COOKIE_NAME, getAuthClearCookieOptions());

        const jwttoken = extractBearerToken(req);
        const cleanFcmToken = typeof req.body?.fcmToken === "string" ? req.body.fcmToken.trim() : "";

        if (!jwttoken && !cleanFcmToken) {
            return res.status(200).json({ success: true, message: "Logged out successfully" });
        }

        let customerId = req.user?._id || req.body?.customerId || req.body?.customerid || req.body?.id;
        if (!customerId && jwttoken) {
            try {
                const decoded = jwt.decode(jwttoken);
                customerId = decoded?.customerId;
            } catch {
                // ignore decode error
            }
        }

        const fcmPullCondition = cleanFcmToken && jwttoken
            ? { $or: [{ authToken: jwttoken }, { token: cleanFcmToken }] }
            : cleanFcmToken
                ? { token: cleanFcmToken }
                : { authToken: jwttoken };
        const pullQuery = {
            $pull: {
                ...(jwttoken ? { tokens: { token: jwttoken } } : {}),
                fcmTokens: fcmPullCondition,
            }
        };

        const customerDb = await resolveCustomerDb(req);
        if (customerDb) {
            const Cus = Customer(customerDb);
            let customer = jwttoken ? await Cus.findOne({ "tokens.token": jwttoken }) : null;

            if (!customer && customerId) {
                if (mongoose.isValidObjectId(customerId)) {
                    customer = await Cus.findById(customerId);
                } else {
                    const numericId = Number(customerId);
                    if (Number.isFinite(numericId)) {
                        customer = await Cus.findOne({ customerid: numericId });
                    }
                }
            }

            if (!customer && jwttoken) {
                customer = await Cus.findOne({ "fcmTokens.authToken": jwttoken });
            }

            if (!customer && cleanFcmToken) {
                customer = await Cus.findOne({ "fcmTokens.token": cleanFcmToken });
            }

            if (customer) {
                if (jwttoken) {
                    if (typeof customer.removeToken === "function") {
                        customer.removeToken(jwttoken);
                    } else if (Array.isArray(customer.tokens)) {
                        customer.tokens = customer.tokens.filter((item) => item.token !== jwttoken);
                    }
                }
                if (cleanFcmToken) {
                    if (typeof customer.removeFcmToken === "function") {
                        customer.removeFcmToken(cleanFcmToken);
                    } else if (Array.isArray(customer.fcmTokens)) {
                        customer.fcmTokens = customer.fcmTokens.filter((item) => item.token !== cleanFcmToken);
                    }
                }
                if (typeof customer.removeExpiredTokens === "function") {
                    customer.removeExpiredTokens();
                }
                await customer.save();
            } else if (customerId) {
                if (mongoose.isValidObjectId(customerId)) {
                    await Cus.updateOne({ _id: customerId }, pullQuery).catch(() => { });
                } else {
                    const numericId = Number(customerId);
                    if (Number.isFinite(numericId)) {
                        await Cus.updateOne({ customerid: numericId }, pullQuery).catch(() => { });
                    }
                }
            }

            if (cleanFcmToken) {
                await Cus.updateMany(
                    { "fcmTokens.token": cleanFcmToken },
                    { $pull: { fcmTokens: { token: cleanFcmToken } } }
                ).catch(() => { });
            }
        }

        return res.status(200).json({ success: true, message: "Logged out successfully and token removed" });
    } catch (error) {
        console.error("Error in logoutCustomer:", error);
        return res.status(500).json({ success: false, message: "Server error during logout" });
    }
};

const saveCustomerFcmToken = async (req, res) => {
    try {
        const { fcmToken, device } = req.body;
        if (!fcmToken || typeof fcmToken !== "string" || !fcmToken.trim()) {
            return res.status(400).json({ message: "Valid FCM token is required" });
        }

        const cleanFcmToken = fcmToken.trim();
        const cleanDevice = device || "Web Browser";
        const jwttoken = extractBearerToken(req);
        const customerId = req.user?._id;

        if (!customerId) {
            return res.status(401).json({ message: "Unauthorized, Customer not found" });
        }

        const customerDb = await resolveCustomerDb(req);
        const Cus = Customer(customerDb);
        const nowIso = new Date().toISOString();

        const updateResult = await Cus.updateOne(
            { _id: customerId, "fcmTokens.token": cleanFcmToken },
            {
                $set: {
                    "fcmTokens.$.device": cleanDevice,
                    "fcmTokens.$.authToken": jwttoken,
                    "fcmTokens.$.createdAt": nowIso,
                }
            }
        );

        if (updateResult.matchedCount === 0) {
            const pushResult = await Cus.updateOne(
                { _id: customerId, "fcmTokens.token": { $ne: cleanFcmToken } },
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
                await Cus.updateOne(
                    { _id: customerId, "fcmTokens.token": cleanFcmToken },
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
        console.error("Error saving customer FCM token:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const removeCustomerFcmToken = async (req, res) => {
    try {
        const cleanFcmToken = typeof req.body?.fcmToken === "string" ? req.body.fcmToken.trim() : "";
        const jwttoken = extractBearerToken(req);

        if (!cleanFcmToken && !jwttoken) {
            return res.status(400).json({ message: "FCM token or auth token is required" });
        }

        let customerId = req.user?._id || req.body?.customerId || req.body?.customerid;
        if (!customerId && jwttoken) {
            try {
                const decoded = jwt.decode(jwttoken);
                customerId = decoded?.customerId;
            } catch {
                // ignore decode error
            }
        }

        const customerDb = await resolveCustomerDb(req);
        const Cus = Customer(customerDb);

        const pullConditions = [];
        if (cleanFcmToken) pullConditions.push({ token: cleanFcmToken });
        if (jwttoken) pullConditions.push({ authToken: jwttoken });
        const fcmPull = pullConditions.length > 1 ? { $or: pullConditions } : pullConditions[0];

        if (customerId) {
            await Cus.updateOne({ _id: customerId }, { $pull: { fcmTokens: fcmPull } }).catch(() => { });
        } else if (cleanFcmToken) {
            await Cus.updateMany({ "fcmTokens.token": cleanFcmToken }, { $pull: { fcmTokens: { token: cleanFcmToken } } }).catch(() => { });
        } else if (jwttoken) {
            await Cus.updateMany({ "fcmTokens.authToken": jwttoken }, { $pull: { fcmTokens: { authToken: jwttoken } } }).catch(() => { });
        }

        return res.status(200).json({ message: "FCM token removed successfully" });
    } catch (error) {
        console.error("Error removing customer FCM token:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    signinWithPhoneSendOtp,
    signinWithPhoneVerify,
    logoutCustomer,
    saveCustomerFcmToken,
    removeCustomerFcmToken,
};