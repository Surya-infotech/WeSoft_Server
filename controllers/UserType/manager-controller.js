const mongoose = require("mongoose");
const Owner = require("../../models/UserType/owner-model");
const Employee = require("../../models/UserType/employee-model");
const Employee_Owner = require("../../models/Owner/HRMS/employee-model");
const EmployeePermission_Owner = require("../../models/Owner/HRMS/employeepermission-model");
const jobhistorySchema = require("../../models/Employee/Profile/jobhistory-model-owner");
const employeeLoginActivitySchema = require("../../models/Employee/Setting/loginactivity-model");
const DateTime = require("../../models/Employee/Setting/datetime-model");
const { getDatabaseConnection } = require("../../src/dbManager");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../src/employeeDB");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");
const { uploadToS3, deleteImageFromS3 } = require("../../utils/S3uiploader");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const { OWNER_COOKIE_NAME, getAuthCookieOptions, getAuthClearCookieOptions } = require("../../utils/cookieConfig");
const { issueOneTimeAuthCode } = require("../../utils/authHandoffHelper");
const { getPublicErrorPayload } = require("../../middlewares/securityMiddleware");

const AWS_REGION = process.env.AWS_REGION;

const snsClient = new SNSClient({
    region: AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    }
});

const managerForgotPasswordOtpStore = new Map();
const managerForgotPasswordVerifiedStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN = 60 * 1000;
const OTP_MAX_RESEND = 3;
const PASSWORD_RESET_VERIFIED_TTL = 10 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [phone, data] of managerForgotPasswordOtpStore.entries()) {
        if (now > data.expiresAt) {
            managerForgotPasswordOtpStore.delete(phone);
        }
    }
    for (const [phone, verifiedUntil] of managerForgotPasswordVerifiedStore.entries()) {
        if (now > verifiedUntil) {
            managerForgotPasswordVerifiedStore.delete(phone);
        }
    }
}, 60000);

const generateOTP = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

const formatPhoneNumber = (phone) => {
    if (phone.startsWith("+")) {
        return phone.replace(/[^\d+]/g, "");
    }
    let cleaned = phone.replace(/\D/g, "");
    if (cleaned.length === 10) {
        return "+1" + cleaned;
    } else if (cleaned.length === 11 && cleaned.startsWith("1")) {
        return "+" + cleaned;
    } else {
        return "+1" + cleaned;
    }
};

const normalizePhoneForStorage = (phone) => {
    return phone.replace(/\D/g, "");
};

const findManagerByPhone = async (Emp, phone, JobHistoryModel) => {
    let employee = await Emp.findOne({ phone });
    if (!employee) {
        const normalizedInput = normalizePhoneForStorage(phone);
        if (normalizedInput) {
            employee = await Emp.findOne({ phone: normalizedInput });
            if (!employee) {
                const docs = await Emp.find({}).select("_id phone").lean();
                const matched = docs.find(
                    (doc) => normalizePhoneForStorage(String(doc.phone ?? "")) === normalizedInput
                );
                if (matched) {
                    employee = await Emp.findById(matched._id).exec();
                }
            }
        }
    }

    if (!employee) return null;

    if (JobHistoryModel) {
        const activeJob = await JobHistoryModel.findOne({
            employeeid: employee.employeeid,
            status: true,
            availabilitystatus: "Active"
        });
        if (!activeJob || !activeJob.role || activeJob.role.trim().toLowerCase() !== "manager") {
            return null;
        }
    }

    return employee;
};

const login_manager = async (req, res) => {
    try {
        const { email, password, browserdetails, ipaddress, device, location } = req.body;
        if (!email || !password) {
            return res.status(400).json({ message: "All fields are required" });
        }

        // 1. Connect to Central Employee DB
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const centralEmployee = await EmpModel.findOne({ email: email.trim().toLowerCase() });
        if (!centralEmployee) {
            return res.status(404).json({ message: "Manager account not found for that email address" });
        }

        // 2. Validate password
        if (!centralEmployee.password) {
            return res.status(400).json({ message: "Password is not set for this employee account" });
        }

        const isPasswordValid = await bcrypt.compare(password, centralEmployee.password);
        if (!isPasswordValid) {
            return res.status(401).json({ message: "Invalid email or password" });
        }

        // 3. Find active JobHistory in EmployeeDB
        const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
        const activeJob = await JobHistoryModel.findOne({
            employeeid: centralEmployee.employeeid,
            status: true,
            availabilitystatus: "Active"
        });

        if (!activeJob) {
            return res.status(403).json({ message: "No active employment record found for this account" });
        }

        // 4. Verify that active role is strictly 'Manager'
        if (!activeJob.role || activeJob.role.trim().toLowerCase() !== "manager") {
            return res.status(403).json({ message: "Access restricted. Only active Managers can sign in through this portal." });
        }

        // 5. Look up Owner from central database by activeJob.ownerid
        const owner = await Owner(req.db).findOne({ ownerid: activeJob.ownerid });
        if (!owner) {
            return res.status(404).json({ message: "Associated restaurant owner not found" });
        }

        if (!owner.dbName) {
            return res.status(400).json({ message: "Database not found for this organization" });
        }

        // 6. Connect to Owner Tenant DB and verify employee status
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TenantEmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const tenantEmployee = await TenantEmployeeModel.findOne({
            employeeid: centralEmployee.employeeid
        });

        if (!tenantEmployee || tenantEmployee.status === false || tenantEmployee.availabilitystatus !== "Active") {
            return res.status(403).json({ message: "Manager is not active in this organization" });
        }

        // 7. Fetch permissions from Tenant DB
        const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission_Owner);
        const permissionRecord = await EmployeePermissionModel.findOne({
            employeeid: centralEmployee.employeeid
        });
        const permissions = permissionRecord?.permissions || {};

        // 8. Generate token for Manager session
        const token = jwt.sign(
            {
                employeeId: centralEmployee._id.toString(),
                employeeNumericId: centralEmployee.employeeid,
                ownerId: owner._id.toString(),
                ownerNumericId: owner.ownerid,
                role: "Manager",
                userType: "Manager"
            },
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );

        const loginTimestamp = new Date().toISOString();
        const clientBrowser = browserdetails || req.headers["user-agent"] || "Unknown";
        const clientIp = ipaddress || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "Unknown";
        const clientDevice = device || "Unknown";

        if (!Array.isArray(centralEmployee.tokens)) {
            centralEmployee.tokens = [];
        }

        // Clean up expired tokens
        if (typeof centralEmployee.removeExpiredTokens === "function") {
            centralEmployee.removeExpiredTokens();
        } else {
            const nowInSeconds = Math.floor(Date.now() / 1000);
            centralEmployee.tokens = centralEmployee.tokens.filter((item) => {
                try {
                    const decoded = jwt.decode(item.token);
                    return decoded && decoded.exp && decoded.exp > nowInSeconds;
                } catch {
                    return false;
                }
            });
        }

        // Add current session without logging out previous devices
        centralEmployee.tokens.push({
            token: token,
            device: clientDevice,
            browser: clientBrowser,
            ipaddress: clientIp,
            createdAt: loginTimestamp,
        });

        // Keep maximum of latest 10 active device sessions
        if (centralEmployee.tokens.length > 10) {
            centralEmployee.tokens = centralEmployee.tokens.slice(-10);
        }

        centralEmployee.updatedAt = loginTimestamp;
        await centralEmployee.save();

        const handoffCode = issueOneTimeAuthCode({
            ownerDoc: owner,
            token,
            userType: "Manager",
            employeeId: centralEmployee._id.toString(),
            isImpersonated: false,
        });
        await owner.save();

        // 9. Record login activity in the Employee database (EmployeeDB)
        try {
            const EmployeeLoginActivityModel = employeeDbConnection.model("LoginActivity", employeeLoginActivitySchema);
            const maxLoginActivityId = await EmployeeLoginActivityModel.findOne().sort({ loginacitivityid: -1 });
            const nextLoginActivityId = maxLoginActivityId ? parseInt(maxLoginActivityId.loginacitivityid) + 1 : 1;

            const newActivity = new EmployeeLoginActivityModel({
                loginacitivityid: nextLoginActivityId,
                employeeid: centralEmployee.employeeid,
                ownerid: owner.ownerid,
                browserdetails: browserdetails || req.headers["user-agent"] || "Unknown",
                ipaddress: ipaddress || req.ip || "Unknown",
                device: device || "Unknown",
                location: location || "Unknown",
                login: new Date().toISOString()
            });
            await newActivity.save();
        } catch (activityError) {
            console.error("Failed to record manager login activity in EmployeeDB:", activityError);
        }

        res.cookie(OWNER_COOKIE_NAME, token, getAuthCookieOptions());

        return res.status(200).json({
            message: "Login successful",
            userType: "Manager",
            owner: {
                id: owner._id,
                ownerid: owner.ownerid,
                subdomain: owner.subdomain
            },
            employee: {
                _id: centralEmployee._id,
                tenant_id: tenantEmployee?._id,
                central_id: centralEmployee._id,
                employeeid: centralEmployee.employeeid,
                empid: centralEmployee.empid,
                name: `${centralEmployee.employeefirstname || ''} ${centralEmployee.employeelastname || ''}`.trim(),
                role: activeJob.role,
                branchid: activeJob.branchid,
                branchname: activeJob.branchname
            },
            permissions,
            Token: token,
            handoffCode
        });
    } catch (error) {
        console.error("Error in login_manager:", error);
        return res.status(500).json({ message: "Server error" });
    }
};


const findCentralManager = async (EmpModel, employeeId, req) => {
    let employee;

    // 1. Direct match by req.user from authmiddleware
    if (req.user && req.user._id) {
        employee = await EmpModel.findOne({ _id: req.user._id });
        if (employee) return employee;
    }

    if (!employeeId) return null;

    // 2. Direct match by ObjectId in Central Employee DB
    if (mongoose.Types.ObjectId.isValid(employeeId)) {
        employee = await EmpModel.findOne({ _id: employeeId });
        if (employee) return employee;
    }

    // 3. Match by numeric employeeid
    if (/^\d+$/.test(String(employeeId))) {
        employee = await EmpModel.findOne({ employeeid: Number(employeeId) });
        if (employee) return employee;
    }

    // 4. Match by string empid
    employee = await EmpModel.findOne({ empid: String(employeeId).trim() });
    if (employee) return employee;

    // 5. Tenant DB lookup fallback if employeeId was a tenant employee _id
    if (mongoose.Types.ObjectId.isValid(employeeId)) {
        try {
            const ownerId = req.query?.ownerId || req.headers?.ownerid || req.body?.ownerId;
            let owner = null;
            if (ownerId && mongoose.Types.ObjectId.isValid(ownerId)) {
                owner = await Owner(req.db).findOne({ _id: ownerId });
            }
            if (!owner) {
                // Find any owner that might contain this employee in tenant DB
                const allOwners = await Owner(req.db).find({ dbName: { $exists: true, $ne: "" } });
                for (const o of allOwners) {
                    try {
                        const ownerDbConnection = await getDatabaseConnection(o.dbName);
                        const TenantEmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
                        const tenantEmp = await TenantEmployeeModel.findOne({ _id: employeeId });
                        if (tenantEmp && tenantEmp.employeeid) {
                            employee = await EmpModel.findOne({ employeeid: tenantEmp.employeeid });
                            if (employee) return employee;
                        }
                    } catch { /* ignore inaccessible tenant DB */ }
                }
            } else if (owner.dbName) {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const TenantEmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
                const tenantEmp = await TenantEmployeeModel.findOne({ _id: employeeId });
                if (tenantEmp && tenantEmp.employeeid) {
                    employee = await EmpModel.findOne({ employeeid: tenantEmp.employeeid });
                    if (employee) return employee;
                }
            }
        } catch (tenantErr) {
            console.log("Tenant lookup error in findCentralManager:", tenantErr);
        }
    }

    return null;
};

const getManagerLoginActivity = async (req, res) => {
    try {
        const { employeeId } = req.params;
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, employeeId, req);

        if (!employee) {
            return res.status(404).json({ message: "Manager not found" });
        }

        const EmployeeLoginActivityModel = employeeDbConnection.model("LoginActivity", employeeLoginActivitySchema);
        const DateTimeModel = DateTime(employeeDbConnection);

        const activities = await EmployeeLoginActivityModel.find({ employeeid: employee.employeeid }).sort({ login: -1 });
        const dateTimeSettings = await DateTimeModel.findOne({ employeeid: employee.employeeid });

        const dateFormat = dateTimeSettings?.dateformat || "DD/MM/YYYY";
        const timeFormat = dateTimeSettings?.timeformat || "hh:mm A";
        const timeZone = dateTimeSettings?.timezone || "Asia/Kolkata";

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
                dateTimeSettings: dateTimeSettings ? {
                    timezone: dateTimeSettings.timezone,
                    dateformat: dateTimeSettings.dateformat,
                    timeformat: dateTimeSettings.timeformat
                } : null
            });
        }

        return res.status(200).json({
            message: "Login activity fetched successfully",
            activities: formattedActivities,
            dateTimeSettings: dateTimeSettings ? {
                timezone: dateTimeSettings.timezone,
                dateformat: dateTimeSettings.dateformat,
                timeformat: dateTimeSettings.timeformat
            } : null
        });
    } catch (error) {
        console.error("Error in getManagerLoginActivity:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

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

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
        const manager = await findManagerByPhone(EmpModel, phone, JobHistoryModel);

        if (!manager || !manager._id) {
            return res.status(400).json({ message: "No account found for this phone number." });
        }

        const otp = generateOTP();
        const formattedPhone = formatPhoneNumber(phone);
        const normalizedPhone = normalizePhoneForStorage(phone);

        const now = Date.now();
        const expiresAt = now + OTP_EXPIRY_TIME;

        managerForgotPasswordOtpStore.set(normalizedPhone, {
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
                message: "OTP sent successfully to your phone number",
                phone: phone,
                expiresIn: "5 minutes"
            });
        } catch (snsError) {
            console.error("Error sending OTP via AWS SNS:", snsError);
            managerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(500).json({
                message: "Failed to send OTP. Please try again later.",
                error: snsError.message || "Unknown error"
            });
        }
    } catch (error) {
        console.error("Error in manager forgotPasswordSendOTP:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const forgotPasswordVerifyOTP = async (req, res) => {
    try {
        const { phone, otp } = req.body;
        if (!phone || !otp) {
            return res.status(400).json({ message: "Phone number and OTP are required" });
        }

        if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const normalizedPhone = normalizePhoneForStorage(phone);
        const otpData = managerForgotPasswordOtpStore.get(normalizedPhone);

        if (!otpData) {
            return res.status(400).json({ message: "OTP not found or expired. Please request a new OTP." });
        }

        if (Date.now() > otpData.expiresAt) {
            managerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
        }

        if (otpData.attempts >= otpData.maxAttempts) {
            managerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(429).json({ message: "Maximum verification attempts exceeded. Please request a new OTP." });
        }

        if (otpData.otp !== otp) {
            otpData.attempts += 1;
            const remainingAttempts = otpData.maxAttempts - otpData.attempts;
            if (remainingAttempts <= 0) {
                managerForgotPasswordOtpStore.delete(normalizedPhone);
                return res.status(429).json({ message: "Maximum verification attempts exceeded. Please request a new OTP." });
            }
            return res.status(400).json({ message: "Invalid OTP. Please Enter Correct OTP." });
        }

        managerForgotPasswordOtpStore.delete(normalizedPhone);
        managerForgotPasswordVerifiedStore.set(normalizedPhone, Date.now() + PASSWORD_RESET_VERIFIED_TTL);

        return res.status(200).json({ message: "OTP verified successfully." });
    } catch (error) {
        console.error("Error in manager forgotPasswordVerifyOTP:", error);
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

        const existingOtpData = managerForgotPasswordOtpStore.get(normalizedPhone);
        if (!existingOtpData) {
            return res.status(404).json({ message: "No OTP found to resend. Please request a new OTP first." });
        }

        const now = Date.now();
        const lastSentAt = existingOtpData.lastSentAt || 0;
        const timeSinceLastSend = now - lastSentAt;

        if (timeSinceLastSend < OTP_RESEND_COOLDOWN) {
            const waitTime = Math.ceil((OTP_RESEND_COOLDOWN - timeSinceLastSend) / 1000);
            return res.status(429).json({ message: `Please wait ${waitTime} second(s) before requesting another OTP.` });
        }

        const resendCount = existingOtpData.resendCount || 0;
        if (resendCount >= OTP_MAX_RESEND) {
            managerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(429).json({ message: "Maximum OTP resend attempts exceeded. Please request a new OTP after some time." });
        }

        const otp = generateOTP();
        const expiresAt = now + OTP_EXPIRY_TIME;

        managerForgotPasswordOtpStore.set(normalizedPhone, {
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
            managerForgotPasswordOtpStore.delete(normalizedPhone);
            return res.status(500).json({ message: "Failed to resend OTP. Please try again later." });
        }
    } catch (error) {
        console.error("Error in manager forgotPasswordResendOTP:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const forgotPasswordResetPassword = async (req, res) => {
    try {
        const { phone, password } = req.body;
        if (!phone || !password) {
            return res.status(400).json({ message: "Phone number and password are required" });
        }

        if (typeof password !== "string" || password.length < 8 || password.length > 14) {
            return res.status(400).json({ message: "Password must be between 8 and 14 characters long." });
        }

        const phoneRegex = /^[\d\s\-+()]+$/;
        if (!phoneRegex.test(phone)) {
            return res.status(400).json({ message: "Invalid phone number format" });
        }

        const normalizedPhone = normalizePhoneForStorage(phone);
        const verifiedUntil = managerForgotPasswordVerifiedStore.get(normalizedPhone);
        if (!verifiedUntil || Date.now() > verifiedUntil) {
            return res.status(400).json({
                message: "Please verify your phone with OTP first, or start again — your verification has expired."
            });
        }

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
        const manager = await findManagerByPhone(EmpModel, phone, JobHistoryModel);

        if (!manager || !manager._id) {
            return res.status(400).json({ message: "No account found for this phone number." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        manager.password = hashedPassword;
        manager.updatedAt = new Date().toISOString();

        managerForgotPasswordVerifiedStore.delete(normalizedPhone);
        await manager.save();

        return res.status(200).json({ message: "Password has been reset successfully." });
    } catch (error) {
        console.error("Error in manager forgotPasswordResetPassword:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getManagerDetailsById = async (req, res) => {
    try {
        const { employeeId } = req.params;
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, employeeId, req);

        if (!employee) {
            return res.status(404).json({ message: "Manager not found" });
        }

        const managerDetails = {
            firstname: employee.employeefirstname || "",
            lastname: employee.employeelastname || "",
            employeefirstname: employee.employeefirstname || "",
            employeelastname: employee.employeelastname || "",
            ownerfirstname: employee.employeefirstname || "",
            ownerlastname: employee.employeelastname || "",
            email: employee.email || "",
            phone: employee.phone || "",
            address: employee.address || "",
            countryname: employee.countryname || "",
            statename: employee.statename || "",
            cityname: employee.cityname || "",
            gender: employee.gender || "Male",
            profileimage: employee.profileurl || "",
            profileurl: employee.profileurl || "",
            employeeid: employee.employeeid || "",
            empid: employee.empid || "",
        };

        return res.status(200).json({
            message: "Manager details fetched successfully",
            manager: managerDetails,
            owner: managerDetails
        });
    } catch (error) {
        console.error("Error in getManagerDetailsById:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateManager = async (req, res) => {
    try {
        const { employeeId } = req.params;
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, employeeId, req);

        if (!employee) {
            return res.status(404).json({ message: "Manager not found" });
        }

        req.params.ownerDbName = "employee_profiles";

        uploadToS3("profileimage")(req, res, async function (err) {
            if (err) {
                console.log("Error uploading profile image:", err);
                return res.status(500).json(getPublicErrorPayload(err, "Error uploading profile image"));
            }

            const updateData = req.body;

            if (req.file) {
                if (employee.profileurl) {
                    try {
                        await deleteImageFromS3(employee.profileurl, "employee_profiles", "profileimage");
                    } catch (e) {
                        console.log("Old profile image delete warning:", e.message);
                    }
                }
                employee.profileurl = req.file.location;
            }

            employee.employeefirstname = updateData.firstname || updateData.employeefirstname || employee.employeefirstname;
            employee.employeelastname = updateData.lastname || updateData.employeelastname || employee.employeelastname;
            employee.email = updateData.email || employee.email;
            employee.phone = updateData.phone || employee.phone;
            employee.gender = updateData.gender || employee.gender;
            employee.address = updateData.address || employee.address;
            employee.countryname = updateData.countryname || employee.countryname;
            employee.statename = updateData.statename || employee.statename;
            employee.cityname = updateData.cityname || employee.cityname;
            employee.updatedAt = new Date().toISOString();
            await employee.save();

            // Sync with Tenant DB if ownerId is provided
            try {
                const ownerId = req.query?.ownerId || req.body?.ownerId || req.headers?.ownerid;
                if (ownerId && mongoose.Types.ObjectId.isValid(ownerId)) {
                    const owner = await Owner(req.db).findOne({ _id: ownerId });
                    if (owner && owner.dbName) {
                        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                        const TenantEmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
                        await TenantEmployeeModel.findOneAndUpdate(
                            { employeeid: employee.employeeid },
                            {
                                employeefirstname: employee.employeefirstname,
                                employeelastname: employee.employeelastname,
                                email: employee.email,
                                phone: employee.phone,
                                profileurl: employee.profileurl,
                                updatedAt: new Date().toISOString()
                            }
                        );
                    }
                }
            } catch (tenantSyncErr) {
                console.log("Error syncing manager to tenant DB:", tenantSyncErr);
            }

            return res.status(200).json({
                message: "Manager details updated successfully",
                manager: employee,
                owner: employee
            });
        });
    } catch (error) {
        console.error("Error in updateManager:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verifyOldPassword = async (req, res) => {
    try {
        const { oldPassword } = req.body;
        if (!oldPassword) return res.status(400).json({ message: "Old password is required" });

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, req.params.employeeId, req);

        if (!employee) return res.status(404).json({ message: "Manager not found" });

        const isPasswordMatch = await bcrypt.compare(oldPassword, employee.password);
        if (!isPasswordMatch) return res.status(401).json({ message: "Incorrect old password" });

        return res.status(200).json({ message: "Old password verified successfully" });
    } catch (error) {
        console.log("Error verifying old password for manager:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const changePassword = async (req, res) => {
    try {
        const { newPassword } = req.body;
        if (!newPassword) return res.status(400).json({ message: "New password is required" });

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, req.params.employeeId, req);

        if (!employee) return res.status(404).json({ message: "Manager not found" });

        const currentToken = req.token || (req.header("Authorization") ? req.header("Authorization").replace("Bearer", "").trim() : null);

        employee.password = await bcrypt.hash(newPassword, 10);
        employee.updatedAt = new Date().toISOString();

        // Invalidate all other tokens, keeping only the current active session token
        if (typeof employee.removeOtherTokens === "function") {
            employee.removeOtherTokens(currentToken);
        } else if (Array.isArray(employee.tokens)) {
            if (currentToken) {
                employee.tokens = employee.tokens.filter((item) => item.token === currentToken);
            } else {
                employee.tokens = [];
            }
        }

        await employee.save();

        return res.status(200).json({ message: "Password updated successfully" });
    } catch (error) {
        console.log("Error changing password for manager:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getManagerMiscSetting = async (req, res) => {
    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, req.params.employeeId, req);

        if (!employee) {
            return res.status(404).json({ message: "Manager not found" });
        }

        const DateTimeModel = DateTime(employeeDbConnection);
        let dateTimeSettings = await DateTimeModel.findOne({ employeeid: employee.employeeid });

        if (!dateTimeSettings) {
            dateTimeSettings = new DateTimeModel({
                employeeid: employee.employeeid,
                dateformat: 'DD/MM/YYYY',
                timeformat: 'hh:mm A',
                timezone: 'Asia/Kolkata',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            await dateTimeSettings.save();
        }

        return res.status(200).json({
            message: "Misc setting fetched successfully",
            timeZone: dateTimeSettings.timezone || '',
            dateFormat: dateTimeSettings.dateformat || '',
            timeFormat: dateTimeSettings.timeformat || '',
            timezone: dateTimeSettings.timezone || '',
            dateformat: dateTimeSettings.dateformat || '',
            timeformat: dateTimeSettings.timeformat || '',
            employeeid: employee.employeeid
        });
    } catch (error) {
        console.error("Error in getManagerMiscSetting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateManagerMiscSetting = async (req, res) => {
    try {
        const { timeZone, dateFormat, timeFormat, timezone, dateformat, timeformat } = req.body;
        const finalTimeZone = timeZone || timezone || 'Asia/Kolkata';
        const finalDateFormat = dateFormat || dateformat || 'DD/MM/YYYY';
        const finalTimeFormat = timeFormat || timeformat || 'hh:mm A';

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const EmpModel = Employee(employeeDbConnection);
        const employee = await findCentralManager(EmpModel, req.params.employeeId, req);

        if (!employee) {
            return res.status(404).json({ message: "Manager not found" });
        }

        const DateTimeModel = DateTime(employeeDbConnection);
        let dateTimeSettings = await DateTimeModel.findOne({ employeeid: employee.employeeid });

        if (!dateTimeSettings) {
            dateTimeSettings = new DateTimeModel({
                employeeid: employee.employeeid,
                dateformat: finalDateFormat,
                timeformat: finalTimeFormat,
                timezone: finalTimeZone,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            await dateTimeSettings.save();
        } else {
            dateTimeSettings.dateformat = finalDateFormat;
            dateTimeSettings.timeformat = finalTimeFormat;
            dateTimeSettings.timezone = finalTimeZone;
            dateTimeSettings.updatedAt = new Date().toISOString();
            await dateTimeSettings.save();
        }

        return res.status(200).json({
            message: "Misc setting updated successfully",
            timeZone: dateTimeSettings.timezone,
            dateFormat: dateTimeSettings.dateformat,
            timeFormat: dateTimeSettings.timeformat,
            timezone: dateTimeSettings.timezone,
            dateformat: dateTimeSettings.dateformat,
            timeformat: dateTimeSettings.timeformat,
            updatedDateTime: dateTimeSettings
        });
    } catch (error) {
        console.error("Error in updateManagerMiscSetting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const logout_manager = async (req, res) => {
    try {
        res.clearCookie(OWNER_COOKIE_NAME, getAuthClearCookieOptions());

        const authHeader = req.header("Authorization");
        const rawHeader = authHeader ? authHeader.replace(/^Bearer\s*/i, "").trim() : "";
        const validHeader = rawHeader && rawHeader !== "cookie_session" ? rawHeader : "";
        const jwttoken = req.token || req.cookies?.[OWNER_COOKIE_NAME] || validHeader || (req.body?.token || "");

        if (!jwttoken) {
            return res.status(200).json({ success: true, message: "Logged out successfully" });
        }

        let employeeId = req.user?._id;
        if (!employeeId) {
            try {
                const decoded = jwt.decode(jwttoken);
                employeeId = decoded?.employeeId;
            } catch {
                // ignore
            }
        }

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (employeeDbConnection) {
            const CentralEmp = Employee(employeeDbConnection);
            if (employeeId) {
                await CentralEmp.updateOne(
                    { _id: employeeId },
                    { $pull: { tokens: { token: jwttoken } } }
                );
            } else {
                await CentralEmp.updateOne(
                    { "tokens.token": jwttoken },
                    { $pull: { tokens: { token: jwttoken } } }
                );
            }
        }

        const fcmTokenToRemove = req.body?.fcmToken ? String(req.body.fcmToken).trim() : null;
        let ownerId = null;
        try {
            const decoded = jwt.decode(jwttoken);
            ownerId = decoded?.ownerId;
        } catch { /* ignore malformed JWT */ }
        if (ownerId && req.db) {
            await Owner(req.db).updateOne(
                { _id: ownerId },
                { $pull: { fcmTokens: { authToken: jwttoken } } }
            ).catch(() => {});
            if (fcmTokenToRemove) {
                await Owner(req.db).updateOne(
                    { _id: ownerId },
                    { $pull: { fcmTokens: { token: fcmTokenToRemove } } }
                ).catch(() => {});
            }
        }

        return res.status(200).json({ success: true, message: "Logged out successfully and token removed" });
    } catch (error) {
        console.error("Error in logout_manager:", error);
        return res.status(500).json({ success: false, message: "Server error during logout" });
    }
};

module.exports = {
    logout_manager,
    getManagerDetailsById,
    updateManager,
    login_manager,
    getManagerLoginActivity,
    forgotPasswordSendOTP,
    forgotPasswordVerifyOTP,
    forgotPasswordResendOTP,
    forgotPasswordResetPassword,
    verifyOldPassword,
    changePassword,
    getManagerMiscSetting,
    updateManagerMiscSetting
};