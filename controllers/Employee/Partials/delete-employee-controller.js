const EmployeeModel = require("../../../models/UserType/employee-model");
const DateTime = require("../../../models/Employee/Setting/datetime-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const { deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { resolveEmployeeConnection } = require("../../../utils/dbConnectionResolvers");
const {
    generateOTP,
    formatPhoneNumber,
    isValidE164Phone,
    checkOtpSendCooldown,
    sendTransactionalSms,
    mapSnsErrorToHttp,
} = require("../../../utils/snsOtpService");

const employeeDeleteAccountOtpStore = new Map();
const OTP_EXPIRY_TIME = 5 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [key, data] of employeeDeleteAccountOtpStore.entries()) {
        if (now > data.expiresAt) {
            employeeDeleteAccountOtpStore.delete(key);
        }
    }
}, 60000);

const maskPhoneNumber = (phone) => {
    if (!phone) return "";
    const str = String(phone).trim();
    if (str.length <= 4) return str;
    const last4 = str.slice(-4);
    const maskedPrefix = str.slice(0, -4).replace(/[^\s+]/g, "*");
    return maskedPrefix + last4;
};

const sendDeleteAccountOtp = async (req, res) => {
    try {
        const { employeeId } = req.params;
        if (!employeeId) return res.status(400).json({ message: "Employee ID is required" });

        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable" });
        const Employee = EmployeeModel(empDb);
        const employee = await Employee.findOne({ _id: employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const phone = employee.phone;
        if (!phone || !phone.trim()) {
            return res.status(400).json({ message: "No registered phone number found for this account." });
        }

        const formattedPhone = formatPhoneNumber(phone);
        if (!isValidE164Phone(formattedPhone)) {
            return res.status(400).json({
                message: "Invalid phone number. Please provide a valid phone number with country code."
            });
        }

        const normalizedKey = String(employeeId);
        const existingOtpData = employeeDeleteAccountOtpStore.get(normalizedKey);
        const cooldownError = checkOtpSendCooldown(existingOtpData, { cooldownMs: 30000, maxResend: 5 });
        if (cooldownError) {
            return res.status(cooldownError.status).json({ message: cooldownError.message });
        }

        const otp = generateOTP();
        const now = Date.now();
        const previousSendCount = existingOtpData && now <= existingOtpData.expiresAt
            ? (existingOtpData.sendCount || 0)
            : 0;

        employeeDeleteAccountOtpStore.set(normalizedKey, {
            otp,
            expiresAt: now + OTP_EXPIRY_TIME,
            attempts: 0,
            maxAttempts: 5,
            phone,
            lastSentAt: now,
            sendCount: previousSendCount + 1,
        });

        const message = "WeSoft: " + otp + " is your verification code to delete your employee account. Valid for 5 minutes. Do not share this OTP with anyone.";

        try {
            await sendTransactionalSms({ phoneNumber: formattedPhone, message });
        } catch (snsError) {
            employeeDeleteAccountOtpStore.delete(normalizedKey);
            console.error("⚠️ AWS SNS SMS dispatch error (employee delete):", snsError?.message || snsError);
            const mapped = mapSnsErrorToHttp(snsError);
            return res.status(mapped.status).json({ message: mapped.message });
        }

        return res.status(200).json({
            message: "Verification code sent to your registered phone number.",
            maskedPhone: maskPhoneNumber(phone),
            expiresIn: "5 minutes"
        });
    } catch (error) {
        console.error("Error in sendDeleteAccountOtp:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verifyOtpAndDeleteAccount = async (req, res) => {
    try {
        const { employeeId } = req.params;
        const { otp } = req.body || {};

        if (!employeeId) return res.status(400).json({ message: "Employee ID is required" });
        if (!otp) return res.status(400).json({ message: "Verification code is required" });

        const otpRegex = /^\d{6}$/;
        if (!otpRegex.test(String(otp).trim())) {
            return res.status(400).json({ message: "Invalid OTP format. OTP must be 6 digits." });
        }

        const normalizedKey = String(employeeId);
        const otpData = employeeDeleteAccountOtpStore.get(normalizedKey);
        if (!otpData) {
            return res.status(404).json({ message: "OTP not found or expired. Please request a new OTP." });
        }

        if (Date.now() > otpData.expiresAt) {
            employeeDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
        }

        if (otpData.attempts >= otpData.maxAttempts) {
            employeeDeleteAccountOtpStore.delete(normalizedKey);
            return res.status(429).json({ message: "Maximum verification attempts exceeded. Please request a new OTP." });
        }

        if (String(otpData.otp) !== String(otp).trim()) {
            otpData.attempts += 1;
            return res.status(400).json({ message: "Incorrect OTP. Please check and try again." });
        }

        employeeDeleteAccountOtpStore.delete(normalizedKey);

        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable" });
        const Employee = EmployeeModel(empDb);
        const employee = await Employee.findOne({ _id: employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const employeeid = employee.employeeid;
        const profileUrl = employee.profileurl;

        const DateTimeModel = DateTime(empDb);
        const JobHistoryModel = JobHistory(empDb);

        if (profileUrl) {
            try {
                await deleteImageFromS3(profileUrl, "employee/profile");
                console.log("Employee profile image deleted from S3");
            } catch (error) {
                console.log("Error deleting employee profile image from S3:", error);
            }
        }

        const deletedJobHistory = await JobHistoryModel.deleteMany({ employeeid });
        const deletedDateTime = await DateTimeModel.deleteMany({ employeeid });
        await Employee.findByIdAndDelete(employeeId);

        return res.status(200).json({
            message: "Employee account and associated data deleted successfully",
            deletedData: {
                employee: 1,
                jobHistory: deletedJobHistory.deletedCount,
                datetimeSettings: deletedDateTime.deletedCount,
                profileImageDeleted: !!profileUrl
            }
        });
    } catch (error) {
        console.error("Error in verifyOtpAndDeleteAccount:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    sendDeleteAccountOtp,
    verifyOtpAndDeleteAccount,
};