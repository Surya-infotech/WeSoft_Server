const crypto = require("crypto");
const Owner = require("../../models/UserType/owner-model");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const MiscSetting_Owner = require("../../models/Owner/System/Setting/miscsetting-model");
const FiscalYear_Owner = require("../../models/Owner/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../utils/s3Config-admin");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const Plan = require("../../models/AdminPanel/Subscription/plan-model");
const SubscriptionHistory = require("../../models/AdminPanel/Subscription/subscriptionhistory-model");
const ReferralHistory = require("../../models/AdminPanel/Subscription/referralhistory-model");
const Referral = require("../../models/AdminPanel/System/Setting/referral-model");
const MiscSetting = require("../../models/AdminPanel/System/Setting/miscsetting-model");
const FiscalYearSetting = require("../../models/AdminPanel/System/Setting/fiscalyear-model");
const moment = require('moment-timezone');
const loginActivitySchema = require("../../models/Owner/System/Setting/loginactivity-model");
const { sendOwnerLoginNotificationEmail, formatLoginDateTime } = require("../../utils/loginEmailService");
const { dispatchOwnerSignupEmails, formatPlanDuration, formatPlanPriceString, resolveAdminCurrency } = require("../../utils/signupEmailService");
const { OWNER_COOKIE_NAME, getAuthCookieOptions, getAuthClearCookieOptions } = require("../../utils/cookieConfig");
const { issueOneTimeAuthCode } = require("../../utils/authHandoffHelper");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../src/employeeDB");
const Employee = require("../../models/UserType/employee-model");
const { getPublicErrorPayload } = require("../../middlewares/securityMiddleware");

const AWS_REGION = process.env.AWS_REGION;

const snsClient = new SNSClient({
    region: AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    }
});

const OTP_EXPIRY_TIME = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN = 60 * 1000;
const OTP_MAX_RESEND = 3;

const REFERRAL_CODE_LENGTH = 6;
const REFERRAL_CODE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function buildReferralCode() {
    const bytes = crypto.randomBytes(REFERRAL_CODE_LENGTH);
    let code = "";
    for (let i = 0; i < REFERRAL_CODE_LENGTH; i++) {
        code += REFERRAL_CODE_CHARS[bytes[i] % REFERRAL_CODE_CHARS.length];
    }
    return code;
}

async function generateUniqueReferralCode(OwnerModel) {
    for (let attempt = 0; attempt < 50; attempt++) {
        const code = buildReferralCode();
        const exists = await OwnerModel.exists({ referralcode: code });
        if (!exists) return code;
    }
    throw new Error("Unable to generate unique referral code");
}

function normalizeReferralCodeInput(code) {
    return String(code || "").trim().toUpperCase();
}

async function findOwnerByReferralCode(OwnerModel, code) {
    const normalized = normalizeReferralCodeInput(code);
    if (!normalized) return null;
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return OwnerModel.findOne({
        referralcode: { $regex: new RegExp(`^${escaped}$`, "i") },
    });
}

/** Credit referrer in admin ReferralHistory when a new owner signs up with their code. */
async function recordReferralHistoryForSignup(adminDb, referrer, newOwnerId) {
    const referralSetting = await Referral(adminDb).findOne();
    if (!referralSetting) {
        console.warn("Referral setting not found; skipping referral history update.");
        return;
    }

    const pointsPerReferral = Number(referralSetting.referralpoint) || 0;
    const ReferralHistoryModel = ReferralHistory(adminDb);
    const nowIso = new Date().toISOString();
    const detail = {
        referralownerid: newOwnerId,
        referralpoint: pointsPerReferral,
        createdAt: nowIso,
        status: "Pending",
    };

    let history = await ReferralHistoryModel.findOne({ ownerid: referrer.ownerid });
    if (history) {
        const alreadyReferred = (history.referraldetails || []).some(
            (row) => row.referralownerid === newOwnerId
        );
        if (alreadyReferred) return;

        history.referralcount = (history.referralcount || 0) + 1;
        history.totalreferralpoint = (history.totalreferralpoint || 0) + pointsPerReferral;
        history.referraldetails.push(detail);
        await history.save();
        return;
    }

    await ReferralHistoryModel.create({
        ownerid: referrer.ownerid,
        totalreferralpoint: pointsPerReferral,
        redeemedpoint: 0,
        referralpoint: 0,
        referralcount: 1,
        referraldetails: [detail],
    });
}

function normalizePhoneForStorage(phone) {
    if (!phone) return "";
    return String(phone).replace(/\D/g, "");
}

function phonesMatch(phone1, phone2) {
    if (!phone1 || !phone2) return false;
    const p1 = String(phone1).trim();
    const p2 = String(phone2).trim();
    if (p1 === p2) return true;

    const n1 = normalizePhoneForStorage(p1);
    const n2 = normalizePhoneForStorage(p2);
    if (!n1 || !n2) return false;
    if (n1 === n2) return true;

    // US/Canada: 10 digits without +1 vs 11 digits with country code 1
    if (n1.length === 10 && n2.length === 11 && n2.startsWith("1") && n2.slice(1) === n1) return true;
    if (n2.length === 10 && n1.length === 11 && n1.startsWith("1") && n1.slice(1) === n2) return true;

    return false;
}

async function findOwnerByPhone(OwnerModel, phone) {
    if (!phone) return null;
    const cleanPhone = String(phone).trim();
    if (!cleanPhone) return null;

    // 1. Direct match on phone string
    let owner = await OwnerModel.findOne({ phone: cleanPhone });
    if (owner) return owner;

    const normalizedInput = normalizePhoneForStorage(cleanPhone);
    if (!normalizedInput) return null;

    // 2. Direct match on normalized digits
    owner = await OwnerModel.findOne({ phone: normalizedInput });
    if (owner) return owner;

    // 3. Direct match with '+' prefix
    if (!cleanPhone.startsWith("+")) {
        owner = await OwnerModel.findOne({ phone: `+${normalizedInput}` });
        if (owner) return owner;
    }

    // 4. Scan all owners in collection and compare normalized forms
    const docs = await OwnerModel.find({}).select("_id phone").lean();
    const matched = docs.find((doc) => phonesMatch(doc.phone, cleanPhone));
    if (!matched) return null;

    const doc = await OwnerModel.findById(matched._id).exec();
    return doc || null;
}

const login_owner = async (req, res) => {
    try {
        const { email, password, browserdetails, ipaddress, device, location } = req.body;
        if (!email || !password) return res.status(400).json({ message: "All fields are required" });
        const owner = await Owner(req.db).findOne({ email });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        const isPasswordValid = await bcrypt.compare(password, owner.password);
        if (!isPasswordValid) return res.status(401).json({ message: "Invalid email or password" });

        const loginTimestamp = new Date().toISOString();
        const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";
        const clientIp = ipaddress || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "Unknown";
        const clientDevice = device || "Unknown";
        const clientLocation = location || "Unknown";

        const token = await owner.generateToken();

        // Ensure tokens array exists for multi-device support
        if (!Array.isArray(owner.tokens)) {
            owner.tokens = [];
        }

        // Automatically prune any expired tokens from the list
        if (typeof owner.removeExpiredTokens === "function") {
            owner.removeExpiredTokens();
        } else {
            const nowInSeconds = Math.floor(Date.now() / 1000);
            owner.tokens = owner.tokens.filter((item) => {
                try {
                    const decoded = jwt.decode(item.token);
                    return decoded && decoded.exp && decoded.exp > nowInSeconds;
                } catch {
                    return false;
                }
            });
        }

        // Add current device session without logging out previous devices
        owner.tokens.push({
            token: token,
            device: clientDevice,
            browser: clientBrowser,
            ipaddress: clientIp,
            createdAt: loginTimestamp,
        });

        // Keep maximum of latest 10 active device sessions
        if (owner.tokens.length > 10) {
            owner.tokens = owner.tokens.slice(-10);
        }

        const handoffCode = issueOneTimeAuthCode({
            ownerDoc: owner,
            token,
            userType: "Owner",
            isImpersonated: false,
        });

        owner.updatedAt = loginTimestamp;
        await owner.save();

        // Record login activity in the tenant's database
        if (owner.dbName) {
            try {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const LoginActivityModel = ownerDbConnection.model("LoginActivity", loginActivitySchema);

                const maxLoginActivityId = await LoginActivityModel.findOne().sort({ loginacitivityid: -1 });
                const nextLoginActivityId = maxLoginActivityId ? parseInt(maxLoginActivityId.loginacitivityid) + 1 : 1;

                const newActivity = new LoginActivityModel({
                    loginacitivityid: nextLoginActivityId,
                    ownerid: owner.ownerid,
                    browserdetails: clientBrowser,
                    ipaddress: clientIp,
                    device: clientDevice,
                    location: clientLocation,
                    login: loginTimestamp
                });
                await newActivity.save();
            } catch (activityError) {
                console.error("Failed to record login activity:", activityError);
            }
        }

        // Dispatch login notification email to the owner via dedicated Lambda
        try {
            const ownerEmail = owner.email;
            const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Restaurant Owner";
            const formattedLoginTime = formatLoginDateTime(loginTimestamp);

            sendOwnerLoginNotificationEmail({
                ownerEmail,
                ownerName: ownerFullName,
                loginTime: formattedLoginTime,
                ipAddress: clientIp,
                browserDetails: clientBrowser,
                device: clientDevice,
                location: clientLocation,
                subdomain: owner.subdomain || "",
            }).catch((emailErr) => {
                console.error("[login-email] Async error sending owner login email:", emailErr);
            });
        } catch (emailDispatchError) {
            console.error("[login-email] Error initiating owner login email:", emailDispatchError);
        }

        res.cookie(OWNER_COOKIE_NAME, token, getAuthCookieOptions());

        return res.status(200).json({ message: "Login successful", owner: { id: owner._id, Token: token, subdomain: owner.subdomain, handoffCode } });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Server error" });
    }
};

const validate_referral_code = async (req, res) => {
    try {
        const { referralcode } = req.body;
        if (!referralcode || !String(referralcode).trim()) {
            return res.status(400).json({ message: "Referral code is required" });
        }

        const referrer = await findOwnerByReferralCode(Owner(req.db), referralcode);
        if (!referrer) {
            return res.status(404).json({ message: "Invalid referral code" });
        }

        return res.status(200).json({ message: "Referral code is valid" });
    } catch (error) {
        console.log("Error validating referral code:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_owner = async (req, res) => {
    try {
        const { ownerfirstname, ownerlastname, email, password, phone, gender, usedreferralcode, browserdetails, ipaddress, device, location } = req.body;
        if (!ownerfirstname || !ownerlastname || !email || !password || !phone) return res.status(400).json({ message: "All fields are required" });

        const OwnerModel = Owner(req.db);

        const existingOwner = await OwnerModel.findOne({ email });
        if (existingOwner) return res.status(400).json({ message: "Email ID Already Exists" });

        const existingPhoneOwner = await findOwnerByPhone(OwnerModel, phone);
        if (existingPhoneOwner) return res.status(400).json({ message: "Mobile Number Already Exists" });
        let referrerOwner = null;
        if (usedreferralcode && String(usedreferralcode).trim()) {
            referrerOwner = await findOwnerByReferralCode(OwnerModel, usedreferralcode);
            if (!referrerOwner) {
                return res.status(400).json({ message: "Invalid referral code" });
            }
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const maxOwnerId = await Owner(req.db).findOne().sort({ ownerid: -1 });
        const nextOwnerId = maxOwnerId ? parseInt(maxOwnerId.ownerid) + 1 : 1;

        const lowercaseFirstname = ownerfirstname.toLowerCase();
        const lowercaseLastname = ownerlastname.toLowerCase();

        const isLocal = process.env.IS_LOCAL === "true";

        let counter = 0;
        let subdomain = isLocal
            ? lowercaseFirstname
            : `${lowercaseFirstname}${lowercaseLastname}`;
        let dbName = `tenant_${subdomain}`;

        while (await Owner(req.db).findOne({ subdomain })) {
            counter++;
            subdomain = isLocal
                ? `${lowercaseFirstname}${counter}`
                : `${lowercaseFirstname}${lowercaseLastname}${counter}`;
            dbName = `tenant_${subdomain}`;
        }

        const referralcode = await generateUniqueReferralCode(OwnerModel);
        const newOwner = new OwnerModel({
            ownerid: nextOwnerId,
            ownerfirstname,
            ownerlastname,
            email,
            phone,
            gender,
            password: hashedPassword,
            referralcode,
            dbName,
            subdomain,
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        const token = jwt.sign(
            { ownerId: newOwner._id.toString() },
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );

        newOwner.tokens = [
            {
                token: token,
                device: device || "Unknown",
                browser: browserdetails || req.headers["user-agent"] || "Unknown",
                ipaddress: ipaddress || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "Unknown",
                createdAt: new Date().toISOString(),
            }
        ];

        const handoffCode = issueOneTimeAuthCode({
            ownerDoc: newOwner,
            token,
            userType: "Owner",
            isImpersonated: false,
        });

        await newOwner.save();

        if (referrerOwner && referrerOwner.ownerid !== nextOwnerId) {
            try {
                await recordReferralHistoryForSignup(req.db, referrerOwner, nextOwnerId);
            } catch (referralHistoryError) {
                console.log("Error recording referral history after owner signup:", referralHistoryError);
            }
        }

        const newDbConnection = await getDatabaseConnection(dbName);
        const MiscSettingModel_Owner = newDbConnection.model("MiscSetting", MiscSetting_Owner);
        const general = new MiscSettingModel_Owner({ ownerid: nextOwnerId, timeZone: "Asia/Kolkata", dateFormat: "DD/MM/YYYY", timeFormat: "hh:mm A" });
        await general.save();

        // Create default active fiscal year in owner database
        try {
            const FiscalYearModel_Owner = newDbConnection.models.FiscalYear || newDbConnection.model("FiscalYear", FiscalYear_Owner);

            const today = new Date();
            const currentYear = today.getUTCFullYear();
            let fyStart = `${currentYear}-01-01`;
            let fyEnd = `${currentYear}-12-31`;
            let fyName = `${currentYear}-${currentYear}`;

            // If an active fiscal year exists in admin settings, inherit its dates and name
            try {
                const AdminFiscalYearModel = FiscalYearSetting(req.db);
                const activeAdminFiscalYear = await AdminFiscalYearModel.findOne({ status: "Active" });
                if (activeAdminFiscalYear && activeAdminFiscalYear.startdate && activeAdminFiscalYear.enddate) {
                    fyStart = activeAdminFiscalYear.startdate;
                    fyEnd = activeAdminFiscalYear.enddate;
                    fyName = activeAdminFiscalYear.fiscalyear || `${currentYear}-${currentYear}`;
                }
            } catch (adminFyErr) {
                console.warn("Warning: Could not fetch active admin fiscal year:", adminFyErr.message || adminFyErr);
            }

            const newFiscalYear = new FiscalYearModel_Owner({
                ownerid: nextOwnerId,
                fiscalyearid: 1,
                fiscalyear: fyName,
                startdate: fyStart,
                enddate: fyEnd,
                status: "Active",
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });
            await newFiscalYear.save();
        } catch (fiscalYearError) {
            console.error("Error creating initial fiscal year in owner database:", fiscalYearError);
        }

        // Record initial login activity on successful signup
        try {
            const LoginActivityModel = newDbConnection.model("LoginActivity", loginActivitySchema);
            const maxLoginActivityId = await LoginActivityModel.findOne().sort({ loginacitivityid: -1 });
            const nextLoginActivityId = maxLoginActivityId ? parseInt(maxLoginActivityId.loginacitivityid) + 1 : 1;

            const newActivity = new LoginActivityModel({
                loginacitivityid: nextLoginActivityId,
                ownerid: nextOwnerId,
                browserdetails: browserdetails || req.headers["user-agent"] || "Unknown",
                ipaddress: ipaddress || req.ip || "Unknown",
                device: device || "Unknown",
                location: location || "Unknown",
                login: new Date().toISOString()
            });
            await newActivity.save();
        } catch (activityError) {
            console.error("Error recording initial signup login activity:", activityError);
        }

        // Automatically assign Free plan after successful owner account creation
        let assignedPlanDetails = {
            planName: "Free Starter Plan",
            duration: "14 Days",
            expiryDate: "—",
            price: "Free (₹0.00)",
            status: "Active",
        };

        try {
            const PlanModel = Plan(req.db);
            // Find a free plan type plan (plantype === "free")
            const freePlan = await PlanModel.findOne({
                plantype: { $regex: /^free$/i },
                status: true
            });

            // Resolve currency setting from admin misc setting
            const currencyDetails = await resolveAdminCurrency(req.db);

            if (freePlan) {
                // Get misc settings for timezone
                const MiscSettingModel = MiscSetting(req.db);
                const miscSetting = await MiscSettingModel.findOne();

                if (miscSetting) {
                    const timeZone = miscSetting.timeZone;

                    // Get current date in the specified timezone and format as ISO with timezone
                    const currentDate = moment.tz(timeZone);
                    const timezoneAbbr = currentDate.format('z'); // Get timezone abbreviation (e.g., IST, EST, PST)
                    const purchasedAt = currentDate.format(); // ISO format with timezone

                    // Calculate expiration date based on duration and durationvalue (only days and week)
                    const duration = freePlan.duration ? freePlan.duration.toLowerCase() : "days";
                    const durationValue = freePlan.durationvalue || 1;

                    let expiredDate = moment.tz(timeZone);
                    if (duration === "days" || duration === "day") {
                        expiredDate = expiredDate.add(durationValue, 'days');
                    } else if (duration === "week" || duration === "weeks") {
                        expiredDate = expiredDate.add(durationValue, 'weeks');
                    } else {
                        // Default to days if duration is not recognized
                        expiredDate = expiredDate.add(durationValue, 'days');
                    }
                    const expiredAt = expiredDate.format(); // ISO format with timezone

                    // Map planlimits - for free plan, usagelimits will be "0" initially
                    const planlimits = freePlan.planlimits ? freePlan.planlimits.map(limit => ({
                        page: limit.page,
                        limit: typeof limit.limit === 'string' ? limit.limit : limit.limit.toString(),
                        usagelimits: "0"
                    })) : [];

                    // Get active fiscal year id
                    const FiscalYearModel = FiscalYearSetting(req.db);
                    const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
                    const fiscalyearid = activeFiscalYear ? activeFiscalYear.fiscalyearid : null;

                    if (!fiscalyearid) {
                        return res.status(400).json({ message: "Active fiscal year not found. Please set an active fiscal year first." });
                    }

                    // Create subscription history for the free plan
                    const SubscriptionHistoryModel = SubscriptionHistory(req.db);
                    const newFreeSubscription = new SubscriptionHistoryModel({
                        planid: freePlan.planid,
                        ownerid: nextOwnerId,
                        fiscalyearid: fiscalyearid,
                        ownername: `${ownerfirstname} ${ownerlastname}`,
                        planname: freePlan.planname,
                        plantype: freePlan.plantype,
                        planaccess: freePlan.planaccess,
                        duration: freePlan.duration,
                        durationvalue: freePlan.durationvalue,
                        price: freePlan.price || 0,
                        isdiscount: freePlan.isdiscount || false,
                        discounttype: freePlan.discounttype || "",
                        discount: freePlan.discount || 0,
                        planlimits: planlimits,
                        modules: freePlan.modules || {},
                        taxes: freePlan.taxes || [],
                        status: "active",
                        timezone: timezoneAbbr,
                        purchasedAt: purchasedAt,
                        expiredAt: expiredAt,
                        createdAt: new Date().toISOString()
                    });

                    await newFreeSubscription.save();

                    const formattedDuration = formatPlanDuration(freePlan.duration, freePlan.durationvalue);
                    let formattedExpiry = "—";
                    try {
                        formattedExpiry = expiredDate.format("dddd, MMMM DD, YYYY [at] hh:mm A z");
                    } catch {
                        formattedExpiry = expiredAt || "—";
                    }

                    assignedPlanDetails = {
                        planName: freePlan.planname || "Free Starter Plan",
                        duration: formattedDuration,
                        expiryDate: formattedExpiry,
                        price: formatPlanPriceString(freePlan.price, currencyDetails),
                        status: "Active",
                    };
                }
            } else {
                // If free plan not found, try to assign limited plan
                const limitedPlan = await PlanModel.findOne({
                    plantype: { $regex: /^limited$/i },
                    status: true
                });

                if (limitedPlan) {
                    // Map planlimits - for new owner, usagelimits will be "0" initially (no existing records)
                    const planlimits = limitedPlan.planlimits ? limitedPlan.planlimits.map(limit => ({
                        page: limit.page,
                        limit: typeof limit.limit === 'string' ? limit.limit : limit.limit.toString(),
                        usagelimits: "0"
                    })) : [];

                    // Get active fiscal year id
                    const FiscalYearModel = FiscalYearSetting(req.db);
                    const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
                    const fiscalyearid = activeFiscalYear ? activeFiscalYear.fiscalyearid : null;

                    if (!fiscalyearid) {
                        return res.status(400).json({ message: "Active fiscal year not found. Please set an active fiscal year first." });
                    }

                    // Create subscription history for the limited plan
                    const SubscriptionHistoryModel = SubscriptionHistory(req.db);
                    const newLimitedSubscription = new SubscriptionHistoryModel({
                        planid: limitedPlan.planid,
                        ownerid: nextOwnerId,
                        fiscalyearid: fiscalyearid,
                        ownername: `${ownerfirstname} ${ownerlastname}`,
                        planname: limitedPlan.planname,
                        plantype: limitedPlan.plantype,
                        planaccess: limitedPlan.planaccess,
                        duration: limitedPlan.duration,
                        durationvalue: limitedPlan.durationvalue,
                        price: limitedPlan.price || 0,
                        isdiscount: limitedPlan.isdiscount || false,
                        discounttype: limitedPlan.discounttype || "",
                        discount: limitedPlan.discount || 0,
                        planlimits: planlimits,
                        modules: limitedPlan.modules || {},
                        taxes: limitedPlan.taxes || [],
                        status: "active",
                        createdAt: new Date().toISOString()
                    });

                    await newLimitedSubscription.save();

                    const formattedDuration = formatPlanDuration(limitedPlan.duration, limitedPlan.durationvalue);
                    assignedPlanDetails = {
                        planName: limitedPlan.planname || "Limited Plan",
                        duration: formattedDuration,
                        expiryDate: "Active Subscription",
                        price: formatPlanPriceString(limitedPlan.price, currencyDetails),
                        status: "Active",
                    };
                }
            }
        } catch (planAssignmentError) {
            console.log("Error automatically assigning plan after owner creation:", planAssignmentError);
            // Continue even if automatic assignment fails - owner is already created
        }

        // Dispatch welcome email to owner and new signup alert to super admin
        try {
            const clientInfo = {
                ipAddress: ipaddress || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "Unknown",
                device: device || "Unknown",
                browserDetails: browserdetails || req.headers["user-agent"] || "Unknown",
                location: location || "Unknown",
            };

            dispatchOwnerSignupEmails({
                newOwner,
                planDetails: assignedPlanDetails,
                clientInfo,
                db: req.db,
                timeZone: "Asia/Kolkata",
                usedreferralcode: (usedreferralcode && String(usedreferralcode).trim()) || "",
            }).catch((emailErr) => {
                console.error("[signup-email] Async error sending owner signup emails:", emailErr);
            });

        } catch (emailDispatchError) {
            console.error("[signup-email] Error initiating owner signup emails:", emailDispatchError);
        }


        res.cookie(OWNER_COOKIE_NAME, token, getAuthCookieOptions());

        return res.status(201).json({
            message: "Owner created successfully",
            owner: { id: newOwner._id, token: token, subdomain, referralcode: newOwner.referralcode, handoffCode },
        });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getOwnerDetailsById = async (req, res) => {
    try {
        const { ownerid } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDetails = {
            ownerfirstname: owner.ownerfirstname || "",
            ownerlastname: owner.ownerlastname || "",
            email: owner.email || "",
            phone: owner.phone || "",
            address: owner.address || "",
            countryname: owner.countryname || "",
            statename: owner.statename || "",
            cityname: owner.cityname || "",
            gender: owner.gender || "",
            profileimage: owner.profileimage || "",
            referralcode: owner.referralcode || "",
        };

        return res.status(200).json({ message: "Owner details fetched successfully", owner: ownerDetails });
    } catch (error) {
        console.log("Error fetching owner details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateOwner = async (req, res) => {
    try {
        const { ownerid } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        uploadToS3("profileimage")(req, res, async function (err) {
            if (err) {
                console.log("Error uploading profile image:", err);
                return res.status(500).json(getPublicErrorPayload(err, "Error uploading profile image"));
            }

            const updateData = req.body;

            if (req.file) {
                if (owner.profileimage) {
                    await deleteImageFromS3(owner.profileimage, "profileimage");
                    owner.profileimage = req.file.location;
                }
                else owner.profileimage = req.file.location;
            }

            Object.keys(updateData).forEach(key => {
                if (key !== 'image' && key in owner) {
                    owner[key] = updateData[key];
                }
            });

            if (updateData.phone && String(updateData.phone).trim() !== String(owner.phone || "").trim()) {
                const existingPhoneOwner = await findOwnerByPhone(Owner(req.db), updateData.phone);
                if (existingPhoneOwner && existingPhoneOwner._id.toString() !== owner._id.toString()) {
                    return res.status(400).json({ message: "Mobile Number Already Exists" });
                }
            }

            owner.ownerfirstname = updateData.firstname || owner.ownerfirstname;
            owner.ownerlastname = updateData.lastname || owner.ownerlastname;
            owner.email = updateData.email || owner.email;
            owner.phone = updateData.phone || owner.phone;
            owner.gender = updateData.gender || owner.gender;
            owner.address = updateData.address || owner.address;
            owner.countryname = updateData.countryname || owner.countryname;
            owner.statename = updateData.statename || owner.statename;
            owner.cityname = updateData.cityname || owner.cityname;
            owner.updatedAt = new Date().toISOString();
            await owner.save();

            return res.status(200).json({ message: "Owner details updated successfully", owner });
        });
    } catch (error) {
        console.log("Error updating owner details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const generateOTP = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

const formatPhoneNumber = (phone) => {
    if (phone.startsWith('+')) {
        return phone.replace(/[^\d+]/g, '');
    }

    let cleaned = phone.replace(/\D/g, '');

    if (cleaned.length === 10) {
        return '+1' + cleaned;
    }
    else if (cleaned.length === 11 && cleaned.startsWith('1')) {
        return '+' + cleaned;
    }
    else {
        return '+1' + cleaned;
    }
};

const getLoginActivity = async (req, res) => {
    try {
        const { ownerid } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const LoginActivityModel = ownerDbConnection.model("LoginActivity", loginActivitySchema);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting_Owner);

        const activities = await LoginActivityModel.find({ ownerid: owner.ownerid }).sort({ login: -1 });
        const miscSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });

        const dateFormat = miscSettings?.dateFormat || "DD/MM/YYYY";
        const timeFormat = miscSettings?.timeFormat || "hh:mm A";
        const timeZone = miscSettings?.timeZone || "Asia/Kolkata";

        let formattedActivities = activities.map(activity => {
            const formattedLogin = activity.login
                ? moment.tz(activity.login, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "";
            return {
                ...activity.toObject(),
                loginFormatted: formattedLogin
            };
        });

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            formattedActivities = formattedActivities.filter(a =>
                (a.device && a.device.toLowerCase().includes(q)) ||
                (a.ipaddress && a.ipaddress.toLowerCase().includes(q)) ||
                (a.location && a.location.toLowerCase().includes(q)) ||
                (a.browserdetails && a.browserdetails.toLowerCase().includes(q)) ||
                (a.loginFormatted && a.loginFormatted.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            formattedActivities.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = formattedActivities.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = formattedActivities.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                message: "Login activity fetched successfully",
                activities: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true,
                miscSettings: miscSettings ? {
                    timeZone: miscSettings.timeZone,
                    dateFormat: miscSettings.dateFormat,
                    timeFormat: miscSettings.timeFormat
                } : null
            });
        }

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
        console.log("Error fetching login activity:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const ownerForgotPasswordOtpStore = new Map();
const ownerForgotPasswordVerifiedStore = new Map();
const PASSWORD_RESET_VERIFIED_TTL = 10 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [phone, data] of ownerForgotPasswordOtpStore.entries()) {
        if (now > data.expiresAt) {
            ownerForgotPasswordOtpStore.delete(phone);
        }
    }
    for (const [phone, verifiedUntil] of ownerForgotPasswordVerifiedStore.entries()) {
        if (now > verifiedUntil) {
            ownerForgotPasswordVerifiedStore.delete(phone);
        }
    }
}, 60000);

const forgotPasswordSendOTP = async (req, res) => {
    try {
        const { phone } = req.body;

        if (!phone) {
            return res.status(400).json({ message: "Phone number is required" });
        }

        const phoneRegex = /^[\d\s\-+()]+$/;
        if (!phoneRegex.test(phone)) {
            return res.status(400).json({ message: "Invalid phone number format" });
        }

        const OwnerModel = Owner(req.db);
        const owner = await findOwnerByPhone(OwnerModel, phone);
        if (!owner || !owner._id) {
            return res.status(400).json({ message: "No account found for this phone number." });
        }

        const otp = generateOTP();
        const formattedPhone = formatPhoneNumber(phone);
        const normalizedPhone = normalizePhoneForStorage(phone);

        const now = Date.now();
        const expiresAt = now + OTP_EXPIRY_TIME;
        ownerForgotPasswordOtpStore.set(normalizedPhone, {
            otp,
            expiresAt,
            attempts: 0,
            maxAttempts: 5,
            originalPhone: phone,
            resendCount: 0,
            lastSentAt: now
        });

        const message = `SavoryOps: ${otp} is your OTP to reset your password. Valid for 5 minutes. Do not share this OTP with anyone.`;

        const params = {
            PhoneNumber: formattedPhone,
            Message: message,
            MessageAttributes: {
                'AWS.SNS.SMS.SMSType': {
                    DataType: 'String',
                    StringValue: 'Transactional'
                }
            }
        };

        try {
            const command = new PublishCommand(params);
            await snsClient.send(command);

            return res.status(200).json({
                message: "An OTP has been sent to your registered mobile number. It is valid for 5 minutes. Do not share your OTP with anyone.",
                phone: phone,
                expiresIn: "5 minutes"
            });
        } catch (snsError) {
            console.error("Error sending OTP via AWS SNS:", snsError);
            ownerForgotPasswordOtpStore.delete(normalizedPhone);

            if (snsError.name === 'AuthorizationError' || snsError.code === 'AuthorizationError' || snsError.Error?.Code === 'AuthorizationError') {
                return res.status(500).json({
                    message: "SMS service is not properly configured. Please contact administrator.",
                    error: "AWS IAM permissions not configured"
                });
            } else if (snsError.name === 'InvalidParameter' || snsError.code === 'InvalidParameter') {
                return res.status(400).json({
                    message: "Invalid phone number. Please provide a valid phone number with country code."
                });
            } else if (snsError.name === 'OptedOut' || snsError.code === 'OptedOut') {
                return res.status(400).json({
                    message: "This phone number has opted out of receiving SMS messages."
                });
            } else if (snsError.name === 'Throttling' || snsError.code === 'Throttling') {
                return res.status(429).json({
                    message: "SMS sending rate limit exceeded. Please try again later."
                });
            } else {
                return res.status(500).json({
                    message: "Failed to send OTP. Please try again later.",
                    error: snsError.Error?.Message || snsError.message || "Unknown error"
                });
            }
        }
    } catch (error) {
        console.error("Error in forgotPasswordSendOTP:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const forgotPasswordVerifyOTP = async (req, res) => {
    try {
        const { phone, otp } = req.body;

        if (!phone || !otp) {
            return res.status(400).json({ message: "Phone number and OTP are required" });
        }

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(otp)) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const normalizedPhone = normalizePhoneForStorage(phone);
        const otpData = ownerForgotPasswordOtpStore.get(normalizedPhone);

        if (!otpData) {
            return res.status(404).json({
                message: "OTP not found or expired. Please request a new OTP."
            });
        }
        if (Date.now() > otpData.expiresAt) {
            ownerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(400).json({
                message: "OTP has expired. Please request a new OTP."
            });
        }

        if (otpData.attempts >= otpData.maxAttempts) {
            ownerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(429).json({
                message: "Maximum verification attempts exceeded. Please request a new OTP."
            });
        }

        if (otpData.otp !== String(otp)) {
            otpData.attempts += 1;
            const remainingAttempts = otpData.maxAttempts - otpData.attempts;

            return res.status(400).json({
                message: `Invalid OTP. ${remainingAttempts} attempt(s) remaining.`,
                remainingAttempts: remainingAttempts
            });
        }

        ownerForgotPasswordOtpStore.delete(normalizedPhone);
        ownerForgotPasswordVerifiedStore.set(
            normalizedPhone,
            Date.now() + PASSWORD_RESET_VERIFIED_TTL
        );

        return res.status(200).json({
            message: "OTP verified successfully",
            verified: true
        });
    } catch (error) {
        console.log("Error in forgotPasswordVerifyOTP:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const forgotPasswordResendOTP = async (req, res) => {
    try {
        const { phone } = req.body;

        if (!phone) {
            return res.status(400).json({ message: "Phone number is required" });
        }

        const phoneRegex = /^[\d\s\-+()]+$/;
        if (!phoneRegex.test(phone)) {
            return res.status(400).json({ message: "Invalid phone number format" });
        }

        const formattedPhone = formatPhoneNumber(phone);
        const normalizedPhone = normalizePhoneForStorage(phone);

        const existingOtpData = ownerForgotPasswordOtpStore.get(normalizedPhone);

        if (!existingOtpData) {
            return res.status(404).json({
                message: "No OTP found to resend. Please request a new OTP first."
            });
        }

        const now = Date.now();
        const lastSentAt = existingOtpData.lastSentAt || 0;
        const timeSinceLastSend = now - lastSentAt;

        if (timeSinceLastSend < OTP_RESEND_COOLDOWN) {
            const waitTime = Math.ceil((OTP_RESEND_COOLDOWN - timeSinceLastSend) / 1000);
            return res.status(429).json({
                message: `Please wait ${waitTime} second(s) before requesting another OTP.`
            });
        }

        const resendCount = existingOtpData.resendCount || 0;
        if (resendCount >= OTP_MAX_RESEND) {
            ownerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(429).json({
                message: "Maximum OTP resend attempts exceeded. Please request a new OTP after some time."
            });
        }

        const otp = generateOTP();
        const expiresAt = now + OTP_EXPIRY_TIME;

        ownerForgotPasswordOtpStore.set(normalizedPhone, {
            otp,
            expiresAt,
            attempts: 0,
            maxAttempts: existingOtpData.maxAttempts || 5,
            originalPhone: existingOtpData.originalPhone || phone,
            resendCount: resendCount + 1,
            lastSentAt: now
        });

        const message = `SavoryOps: ${otp} is your OTP to reset your password. Valid for 5 minutes. Do not share this OTP with anyone.`;

        const params = {
            PhoneNumber: formattedPhone,
            Message: message,
            MessageAttributes: {
                'AWS.SNS.SMS.SMSType': {
                    DataType: 'String',
                    StringValue: 'Transactional'
                }
            }
        };

        try {
            const command = new PublishCommand(params);
            await snsClient.send(command);

            return res.status(200).json({
                message: "OTP resent successfully to your phone number",
                phone: phone,
                expiresIn: "5 minutes"
            });
        } catch (snsError) {
            console.error("Error resending OTP via AWS SNS:", snsError);
            ownerForgotPasswordOtpStore.delete(normalizedPhone);

            if (snsError.name === 'AuthorizationError' || snsError.code === 'AuthorizationError' || snsError.Error?.Code === 'AuthorizationError') {
                return res.status(500).json({
                    message: "SMS service is not properly configured. Please contact administrator.",
                    error: "AWS IAM permissions not configured"
                });
            } else if (snsError.name === 'InvalidParameter' || snsError.code === 'InvalidParameter') {
                return res.status(400).json({
                    message: "Invalid phone number. Please provide a valid phone number with country code."
                });
            } else if (snsError.name === 'OptedOut' || snsError.code === 'OptedOut') {
                return res.status(400).json({
                    message: "This phone number has opted out of receiving SMS messages."
                });
            } else if (snsError.name === 'Throttling' || snsError.code === 'Throttling') {
                return res.status(429).json({
                    message: "SMS sending rate limit exceeded. Please try again later."
                });
            } else {
                return res.status(500).json({
                    message: "Failed to resend OTP. Please try again later.",
                    error: snsError.Error?.Message || snsError.message || "Unknown error"
                });
            }
        }
    } catch (error) {
        console.log("Error in forgotPasswordResendOTP function:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const forgotPasswordResetPassword = async (req, res) => {
    try {
        const { phone, password } = req.body;

        if (!phone || !password) {
            return res.status(400).json({
                message: "Phone number and password are required"
            });
        }

        if (typeof password !== "string" || password.length < 8 || password.length > 14) {
            return res.status(400).json({ message: "Password must be between 8 and 14 characters long." });
        }

        const phoneRegex = /^[\d\s\-+()]+$/;
        if (!phoneRegex.test(phone)) {
            return res.status(400).json({ message: "Invalid phone number format" });
        }

        const normalizedPhone = normalizePhoneForStorage(phone);
        const verifiedUntil = ownerForgotPasswordVerifiedStore.get(normalizedPhone);
        if (!verifiedUntil || Date.now() > verifiedUntil) {
            return res.status(400).json({
                message: "Please verify your phone with OTP first, or start again — your verification has expired."
            });
        }

        const OwnerModel = Owner(req.db);
        const owner = await findOwnerByPhone(OwnerModel, phone);
        if (!owner || !owner._id) {
            return res.status(400).json({ message: "No account found for this phone number." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        owner.password = hashedPassword;
        owner.updatedAt = new Date().toISOString();

        ownerForgotPasswordVerifiedStore.delete(normalizedPhone);
        await owner.save();

        return res.status(200).json({ message: "Password has been reset successfully." });
    } catch (error) {
        console.error("Error in forgotPasswordResetPassword:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const logout_owner = async (req, res) => {
    try {
        res.clearCookie(OWNER_COOKIE_NAME, getAuthClearCookieOptions());

        const authHeader = req.header("Authorization");
        const rawHeader = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
        const validHeader = rawHeader && rawHeader !== "cookie_session" ? rawHeader : "";
        const jwttoken = req.token || req.cookies?.[OWNER_COOKIE_NAME] || validHeader || (req.body?.token || "");

        if (!jwttoken) {
            return res.status(200).json({ success: true, message: "Logged out successfully" });
        }

        let ownerId = req.user?._id;
        if (!ownerId) {
            try {
                const decoded = jwt.decode(jwttoken);
                ownerId = decoded?.ownerId;
            } catch {
                // ignore
            }
        }

        const fcmTokenToRemove = req.body?.fcmToken ? String(req.body.fcmToken).trim() : null;

        if (ownerId) {
            await Owner(req.db).updateOne(
                { _id: ownerId },
                {
                    $pull: {
                        tokens: { token: jwttoken },
                        fcmTokens: { authToken: jwttoken }
                    }
                }
            );
            if (fcmTokenToRemove) {
                await Owner(req.db).updateOne(
                    { _id: ownerId },
                    { $pull: { fcmTokens: { token: fcmTokenToRemove } } }
                );
            }
            // If all tokens are gone or expired, clear remaining fcmTokens
            const currentOwner = await Owner(req.db).findById(ownerId).select("tokens fcmTokens");
            if (currentOwner) {
                const nowSec = Math.floor(Date.now() / 1000);
                const activeRemaining = (currentOwner.tokens || []).some(t => {
                    try {
                        const d = jwt.decode(t.token);
                        return d && d.exp && d.exp > nowSec;
                    } catch {
                        return false;
                    }
                });
                if (!activeRemaining) {
                    await Owner(req.db).updateOne({ _id: ownerId }, { $set: { tokens: [], fcmTokens: [] } });
                }
            }
        } else {
            await Owner(req.db).updateMany(
                { "tokens.token": jwttoken },
                {
                    $pull: {
                        tokens: { token: jwttoken },
                        fcmTokens: { authToken: jwttoken }
                    }
                }
            );
            if (fcmTokenToRemove) {
                await Owner(req.db).updateMany(
                    { "fcmTokens.token": fcmTokenToRemove },
                    { $pull: { fcmTokens: { token: fcmTokenToRemove } } }
                );
            }
        }

        return res.status(200).json({ success: true, message: "Logged out successfully and token removed" });
    } catch (error) {
        console.error("Error in logout_owner:", error);
        return res.status(500).json({ success: false, message: "Server error during logout" });
    }
};

const saveFcmToken = async (req, res) => {
    try {
        const { fcmToken, device } = req.body;
        if (!fcmToken || !String(fcmToken).trim()) {
            return res.status(400).json({ success: false, message: "fcmToken is required" });
        }

        const cleanToken = String(fcmToken).trim();
        const currentAuthToken = req.token || (req.header("Authorization") ? req.header("Authorization").replace("Bearer", "").trim() : "");

        let targetOwnerDocId = req.user?._id;
        if (req.userType === "Manager" || req.token) {
            try {
                const decoded = jwt.decode(req.token);
                if (decoded?.ownerId) {
                    targetOwnerDocId = decoded.ownerId;
                }
            } catch {
                // keep req.user?._id
            }
        }

        if (!targetOwnerDocId) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const owner = await Owner(req.db).findById(targetOwnerDocId);
        if (!owner) {
            return res.status(404).json({ success: false, message: "Owner not found" });
        }

        // Atomic update: strictly prevent duplicates even under concurrent requests.
        // 1. Only push if the token does NOT already exist in fcmTokens
        const updateResult = await Owner(req.db).updateOne(
            { _id: targetOwnerDocId, "fcmTokens.token": { $ne: cleanToken } },
            {
                $push: {
                    fcmTokens: {
                        token: cleanToken,
                        authToken: currentAuthToken,
                        device: device || "Web Browser",
                        createdAt: new Date().toISOString()
                    }
                }
            }
        );

        // 2. If it was already present, update its device, authToken and timestamp in-place
        if (updateResult.modifiedCount === 0) {
            await Owner(req.db).updateOne(
                { _id: targetOwnerDocId, "fcmTokens.token": cleanToken },
                {
                    $set: {
                        "fcmTokens.$.device": device || "Web Browser",
                        "fcmTokens.$.authToken": currentAuthToken,
                        "fcmTokens.$.createdAt": new Date().toISOString()
                    }
                }
            );
        }

        return res.status(200).json({ success: true, message: "FCM token saved successfully" });
    } catch (error) {
        console.error("Error saving owner FCM token:", error);
        return res.status(500).json({ success: false, message: "Server error saving FCM token" });
    }
};

const removeFcmToken = async (req, res) => {
    try {
        const { fcmToken } = req.body;
        if (!fcmToken || !String(fcmToken).trim()) {
            return res.status(400).json({ success: false, message: "fcmToken is required" });
        }

        const cleanToken = String(fcmToken).trim();
        const authHeader = req.header("Authorization");
        const jwttoken = req.token || (authHeader ? authHeader.replace("Bearer", "").trim() : "");

        let targetOwnerDocId = req.user?._id;
        if (req.userType === "Manager" || (!targetOwnerDocId && jwttoken)) {
            try {
                const decoded = jwt.decode(jwttoken);
                if (decoded?.ownerId) {
                    targetOwnerDocId = decoded.ownerId;
                }
            } catch {
                // keep targetOwnerDocId
            }
        }

        if (targetOwnerDocId) {
            await Owner(req.db).updateOne(
                { _id: targetOwnerDocId },
                { $pull: { fcmTokens: { token: cleanToken } } }
            );
        } else {
            await Owner(req.db).updateMany(
                { "fcmTokens.token": cleanToken },
                { $pull: { fcmTokens: { token: cleanToken } } }
            );
        }

        return res.status(200).json({ success: true, message: "FCM token removed successfully" });
    } catch (error) {
        console.error("Error removing owner FCM token:", error);
        return res.status(500).json({ success: false, message: "Server error removing FCM token" });
    }
};

const verifyToken = async (req, res) => {
    const cookieToken = req.cookies?.[OWNER_COOKIE_NAME];
    const authHeader = req.header("Authorization");
    const rawHeader = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
    const validHeader = rawHeader && rawHeader !== "cookie_session" && rawHeader !== "null" ? rawHeader : "";
    const token = validHeader || cookieToken;

    if (!token) return res.status(401).json({ message: "Token missing" });

    try {
        const decoded = jwt.verify(token, process.env.JWT_KEY);
        if (decoded?.employeeId && decoded?.ownerId) {
            await connectEmployeeDB();
            const empConn = getEmployeeDBConnection();
            const CentralEmp = empConn ? Employee(empConn) : null;
            const managerDoc = CentralEmp ? await CentralEmp.findOne({ _id: decoded.employeeId, "tokens.token": token }).select("_id") : null;
            if (!managerDoc) return res.status(401).json({ message: "Invalid token" });
            return res.status(200).json({
                authenticated: true,
                userType: "Manager",
                id: decoded.ownerId,
                employeeId: managerDoc._id.toString(),
            });
        }
        if (decoded?.ownerId) {
            const ownerDoc = await Owner(req.db).findOne({ _id: decoded.ownerId, "tokens.token": token }).select("_id");
            if (!ownerDoc) return res.status(401).json({ message: "Invalid token" });
            return res.status(200).json({
                authenticated: true,
                userType: "Owner",
                id: ownerDoc._id.toString(),
            });
        }
        return res.status(401).json({ message: "Invalid token" });
    } catch {
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

module.exports = {
    verifyToken,
    login_owner,
    logout_owner,
    add_owner,
    getOwnerDetailsById,
    updateOwner,
    validate_referral_code,
    getLoginActivity,
    forgotPasswordSendOTP,
    forgotPasswordVerifyOTP,
    forgotPasswordResendOTP,
    forgotPasswordResetPassword,
    saveFcmToken,
    removeFcmToken,
};