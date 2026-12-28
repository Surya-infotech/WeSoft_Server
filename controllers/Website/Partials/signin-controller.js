const Customer = require("../../../models/UserType/customer-model");
const jwt = require("jsonwebtoken");
const DateTime = require("../../../models/Customer/Setting/datetime-model");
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
const { CUSTOMER_COOKIE_NAME, getAuthCookieOptions } = require("../../../utils/cookieConfig");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");

const websitePhoneSigninOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [phone, data] of websitePhoneSigninOtpStore.entries()) {
        if (now > data.expiresAt) {
            websitePhoneSigninOtpStore.delete(phone);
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
                console.error("Error creating default datetime settings for website customer:", createErr);
            }
        }

        return {
            dateformat: datetime?.dateformat || DEFAULT_CUSTOMER_DATETIME.dateformat,
            timeformat: datetime?.timeformat || DEFAULT_CUSTOMER_DATETIME.timeformat,
            timezone: datetime?.timezone || DEFAULT_CUSTOMER_DATETIME.timezone,
        };
    } catch (err) {
        console.error("Error resolving website customer datetime settings:", err);
        return { ...DEFAULT_CUSTOMER_DATETIME };
    }
};

const websiteSigninWithPhoneSendOtp = async (req, res) => {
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
        const existingOtpData = websitePhoneSigninOtpStore.get(otpKey);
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
        websitePhoneSigninOtpStore.set(otpKey, {
            otp,
            expiresAt,
            attempts: 0,
            maxAttempts: 5,
            originalPhone: phone,
            lastSentAt: now,
            sendCount: previousSendCount + 1,
        });

        const message = `WeSoft Website: ${otp} is your verification code to sign in. Valid for 5 minutes. Do not share this OTP with anyone.`;

        try {
            await sendTransactionalSms({ phoneNumber: formattedPhone, message });
        } catch (snsError) {
            websitePhoneSigninOtpStore.delete(otpKey);
            console.error("⚠️ AWS SNS SMS dispatch error for website:", snsError?.message || snsError);
            const mapped = mapSnsErrorToHttp(snsError);
            return res.status(mapped.status).json({ message: mapped.message });
        }

        return res.status(200).json({
            message: "An OTP has been sent to your phone to sign in to WeSoft Website.",
            phone,
            expiresIn: "5 minutes"
        });
    } catch (error) {
        console.error("Error in websiteSigninWithPhoneSendOtp:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const websiteSigninWithPhoneVerify = async (req, res) => {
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
        const otpData = websitePhoneSigninOtpStore.get(otpKey) || websitePhoneSigninOtpStore.get(rawDigitsKey);
        const matchedKey = websitePhoneSigninOtpStore.has(otpKey) ? otpKey : rawDigitsKey;

        if (!otpData) {
            return res.status(404).json({
                message: "OTP not found or expired. Please request a new OTP."
            });
        }
        if (Date.now() > otpData.expiresAt) {
            websitePhoneSigninOtpStore.delete(matchedKey);
            return res.status(400).json({
                message: "OTP has expired. Please request a new OTP."
            });
        }
        if (otpData.attempts >= otpData.maxAttempts) {
            websitePhoneSigninOtpStore.delete(matchedKey);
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

        websitePhoneSigninOtpStore.delete(matchedKey);

        const customerDb = await resolveCustomerConnection(req);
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
                customerlastname: "",
                phone: String(phone).trim(),
                gender: "Male",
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
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );
        const { browserdetails, device, ipaddress } = req.body;
        const loginTimestamp = new Date().toISOString();
        const clientIp = ipaddress || req.headers["x-forwarded-for"]?.split(",")[0] || req.ip || "Unknown";
        const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";
        const clientDevice = device || "Web";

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
        console.error("Error in websiteSigninWithPhoneVerify:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verifyWebsiteToken = async (req, res) => {
    const cookieToken = req.cookies?.[CUSTOMER_COOKIE_NAME];
    const authHeader = req.header("Authorization");
    const rawHeader = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
    const validHeader = rawHeader && rawHeader !== "cookie_session" && rawHeader !== "null" ? rawHeader : "";
    const token = validHeader || cookieToken;

    if (!token) return res.status(401).json({ message: "Token missing" });

    try {
        const decoded = jwt.verify(token, process.env.JWT_KEY);
        if (!decoded?.customerId) return res.status(401).json({ message: "Invalid token" });
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: decoded.customerId, "tokens.token": token }).select("_id");
        if (!customer) return res.status(401).json({ message: "Invalid token" });
        return res.status(200).json({ authenticated: true, id: customer._id.toString() });
    } catch {
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

const { logoutCustomer, saveCustomerFcmToken, removeCustomerFcmToken } = require("../../Customer/Partials/signin-controller");

module.exports = {
    websiteSigninWithPhoneSendOtp,
    websiteSigninWithPhoneVerify,
    verifyWebsiteToken,
    logoutCustomer,
    saveCustomerFcmToken,
    removeCustomerFcmToken
};