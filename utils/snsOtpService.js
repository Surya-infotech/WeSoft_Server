"use strict";

const crypto = require("crypto");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");

const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;

let cachedSnsClient = null;
let cachedSnsClientKey = "";

/**
 * Returns a shared AWS SNS client configured from environment variables, falling back
 * to the default AWS SDK credential chain (e.g., EC2 IAM role) when static keys are unset.
 */
const getSnsClient = () => {
    const region = process.env.AWS_REGION || "eu-central-1";
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID || "";
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY || "";
    const cacheKey = `${region}:${accessKeyId ? "static" : "default"}`;

    if (cachedSnsClient && cachedSnsClientKey === cacheKey) {
        return cachedSnsClient;
    }

    const config = { region };
    if (accessKeyId && secretAccessKey) {
        config.credentials = { accessKeyId, secretAccessKey };
    }

    cachedSnsClient = new SNSClient(config);
    cachedSnsClientKey = cacheKey;
    return cachedSnsClient;
};

/**
 * Generates a cryptographically random 6-digit OTP string.
 */
const generateOTP = () => {
    return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Strips all non-digit characters from a phone input for numeric comparisons/storage.
 */
const normalizePhoneForStorage = (phone) => {
    return String(phone || "").trim().replace(/\D/g, "");
};

/**
 * Normalizes international and Azerbaijan (+994) phone numbers into valid E.164 format.
 * Preserves explicit `+<country><number>` inputs and falls back cleanly for local formats.
 */
const formatPhoneNumber = (phone, fallbackCountryCode = process.env.DEFAULT_SMS_COUNTRY_CODE || "+994") => {
    const trimmed = String(phone || "").trim();
    if (!trimmed) return "";

    if (trimmed.startsWith("+")) {
        const digits = trimmed.slice(1).replace(/\D/g, "");
        return digits ? `+${digits}` : "";
    }

    const cleaned = trimmed.replace(/\D/g, "");
    if (!cleaned) return "";

    if (cleaned.startsWith("00") && cleaned.length > 4) {
        return `+${cleaned.slice(2)}`;
    }
    if (cleaned.length === 12 && cleaned.startsWith("994")) {
        return `+${cleaned}`;
    }
    if (cleaned.length === 10 && cleaned.startsWith("0")) {
        return `+994${cleaned.slice(1)}`;
    }
    if (cleaned.length === 9) {
        return `+994${cleaned}`;
    }
    if (cleaned.length === 11 && cleaned.startsWith("1")) {
        return `+${cleaned}`;
    }
    if (cleaned.length === 12 && cleaned.startsWith("91")) {
        return `+${cleaned}`;
    }

    const prefixDigits = String(fallbackCountryCode || "+994").replace(/\D/g, "") || "994";
    if (cleaned.length === 10) {
        return `+${prefixDigits}${cleaned}`;
    }
    if (cleaned.length >= 11 && cleaned.length <= 15) {
        return `+${cleaned}`;
    }
    return `+${prefixDigits}${cleaned}`;
};

const isValidE164Phone = (formattedPhone) => {
    return E164_PHONE_REGEX.test(String(formattedPhone || ""));
};

/**
 * Derives a canonical digit-only key from E.164 formatting so send and verify match
 * regardless of whether the caller includes `+`, spaces, or leading `0`.
 */
const getCanonicalOtpKey = (phone) => {
    const formatted = formatPhoneNumber(phone);
    const digits = formatted.replace(/\D/g, "");
    return digits || normalizePhoneForStorage(phone);
};

/**
 * Checks whether an active OTP entry is still inside the resend cooldown window.
 * Returns null if sending is allowed, or `{ status, message, retryAfterSeconds }` if throttled.
 */
const checkOtpSendCooldown = (existingEntry, { cooldownMs = 30000, maxResend = 5 } = {}) => {
    if (!existingEntry) return null;

    const now = Date.now();
    if (existingEntry.expiresAt && now > existingEntry.expiresAt) {
        return null;
    }

    const elapsed = now - (existingEntry.lastSentAt || 0);
    if (elapsed < cooldownMs) {
        const waitSeconds = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        return {
            status: 429,
            retryAfterSeconds: waitSeconds,
            message: `Please wait ${waitSeconds} second(s) before requesting another OTP.`,
        };
    }

    if ((existingEntry.sendCount || 0) >= maxResend) {
        return {
            status: 429,
            retryAfterSeconds: Math.max(1, Math.ceil((existingEntry.expiresAt - now) / 1000)),
            message: "SMS sending rate limit exceeded. Please try again later.",
        };
    }

    return null;
};

/**
 * Dispatches a Transactional SMS through AWS SNS.
 */
const sendTransactionalSms = async ({ phoneNumber, message, snsClient = getSnsClient() }) => {
    const params = {
        PhoneNumber: phoneNumber,
        Message: message,
        MessageAttributes: {
            "AWS.SNS.SMS.SMSType": {
                DataType: "String",
                StringValue: "Transactional",
            },
        },
    };
    const command = new PublishCommand(params);
    return snsClient.send(command);
};

/**
 * Maps AWS SNS exceptions to safe HTTP status codes and user-facing messages.
 */
const mapSnsErrorToHttp = (snsError) => {
    const errCode = snsError?.name || snsError?.code || snsError?.Error?.Code || "";
    const errMsg = String(snsError?.Error?.Message || snsError?.message || "");

    if (errCode === "AuthorizationError" || errCode === "AccessDeniedException") {
        return {
            status: 500,
            message: "SMS service is not properly configured. Please contact administrator.",
        };
    }
    if (errCode === "InvalidParameter" || errCode === "InvalidParameterException") {
        return {
            status: 400,
            message: "Invalid phone number. Please provide a valid phone number with country code.",
        };
    }
    if (errCode === "OptedOut") {
        return {
            status: 400,
            message: "This phone number has opted out of receiving SMS messages.",
        };
    }
    if (errCode === "Throttling" || errCode === "ThrottlingException") {
        return {
            status: 429,
            message: "SMS sending rate limit exceeded. Please try again later.",
        };
    }
    if (/sandbox|verified destination/i.test(errMsg)) {
        return {
            status: 503,
            message: "SMS service is currently in sandbox mode for this phone number. Please verify the number or try again later.",
        };
    }
    return {
        status: 502,
        message: "Failed to send OTP. Please try again later.",
    };
};

module.exports = {
    getSnsClient,
    generateOTP,
    normalizePhoneForStorage,
    formatPhoneNumber,
    isValidE164Phone,
    getCanonicalOtpKey,
    checkOtpSendCooldown,
    sendTransactionalSms,
    mapSnsErrorToHttp,
};
