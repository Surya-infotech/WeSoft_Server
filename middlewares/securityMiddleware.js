const { rateLimit } = require("express-rate-limit");
const { createLogger } = require("../utils/logger");

const logger = createLogger("securityMiddleware");

const isProductionEnv = () =>
    process.env.NODE_ENV === "production" ||
    String(process.env.IS_PRODUCTION || "").toLowerCase() === "true";

const SAFE_OPERATIONAL_MESSAGES = new Set([
    "Owner not found",
    "Database not found for this owner",
    "Admin database connection not available",
    "Branch not found",
]);

/**
 * Builds a client-safe 500 error JSON payload without leaking internal stack or DB details in production.
 */
const getPublicErrorPayload = (err, fallbackMessage = "Server error") => {
    if (!isProductionEnv()) {
        return {
            message: fallbackMessage,
            ...(err?.message ? { error: err.message } : {}),
        };
    }
    return { message: fallbackMessage };
};

/**
 * Returns a safe message string for controllers that pass `error.message` into `message`.
 */
const getSafeErrorMessage = (err, fallbackMessage = "Server error") => {
    if (!isProductionEnv()) {
        return err?.message || fallbackMessage;
    }
    if (err?.message && SAFE_OPERATIONAL_MESSAGES.has(err.message)) {
        return err.message;
    }
    return fallbackMessage;
};

/**
 * Recursively strips MongoDB operator keys (`$...`), dotted keys (`a.b`),
 * and prototype-pollution keys from parsed request objects in-place.
 */
const sanitizeObjectInPlace = (target, seen = new WeakSet()) => {
    if (!target || typeof target !== "object") return target;
    if (Buffer.isBuffer(target) || target instanceof Date || target instanceof RegExp) return target;
    if (seen.has(target)) return target;
    seen.add(target);

    if (Array.isArray(target)) {
        for (let i = 0; i < target.length; i += 1) {
            sanitizeObjectInPlace(target[i], seen);
        }
        return target;
    }

    const keys = Object.keys(target);
    for (const key of keys) {
        if (
            key === "__proto__" ||
            key === "constructor" ||
            key === "prototype" ||
            key.startsWith("$") ||
            key.includes(".")
        ) {
            delete target[key];
            continue;
        }
        sanitizeObjectInPlace(target[key], seen);
    }
    return target;
};

const mongoSanitizeMiddleware = (req, res, next) => {
    if (req.body && typeof req.body === "object") {
        sanitizeObjectInPlace(req.body);
    }
    if (req.params && typeof req.params === "object") {
        sanitizeObjectInPlace(req.params);
    }
    if (req.query && typeof req.query === "object") {
        sanitizeObjectInPlace(req.query);
    }
    next();
};

const STRICT_AUTH_PATTERNS = [
    /^\/General\/[^/]+\/(?:Signin|Signup|ForgotPassword)/i,
    /^\/Employee\/Attendance\/PinLookup/i,
    /^\/(?:Customer|Website|Employee)\/(?:General|Setting)\/(?:Signin|VerifySignInPhoneOtp|DeleteAccountSendOtp|DeleteAccountVerifyAndDelete)/i,
    /^\/(?:Owner|Employee)\/Home\/(?:PublicPos)?CheckGiftCardBalance/i,
    /^\/(?:Customer|Website)\/GiftCards\/CheckGiftCardBalance/i,
];

const ATTENDANCE_PIN_PUNCH_PATTERN = /^\/Employee\/Attendance\/(?:ClockIn|StartBreak|EndBreak|ClockOut)/i;

const isStrictAuthPath = (pathStr, req = null) => {
    const cleanPath = String(pathStr || "").split("?")[0];
    if (STRICT_AUTH_PATTERNS.some((pattern) => pattern.test(cleanPath))) {
        return true;
    }
    if (ATTENDANCE_PIN_PUNCH_PATTERN.test(cleanPath) && req) {
        const hasPinInput = req.body?.pin !== undefined || req.body?.clockPin !== undefined;
        const hasBearerAuth = String(req.headers?.authorization || "").trim().toLowerCase().startsWith("bearer ");
        return hasPinInput || !hasBearerAuth;
    }
    return false;
};

const strictAuthRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        message: "Too many attempts from this IP. Please try again after 15 minutes.",
    },
});

const strictAuthLimiter = (req, res, next) => {
    if (!isStrictAuthPath(req.path, req)) {
        return next();
    }
    return strictAuthRateLimiter(req, res, next);
};

const globalApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: Math.max(300, Number(process.env.GLOBAL_RATE_LIMIT_MAX) || 1500),
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === "/Status" || req.path.startsWith("/Webhook"),
    message: {
        message: "Too many requests from this IP. Please wait a moment and try again.",
    },
});

const strictAiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        message: "Too many AI requests. Please wait a moment before sending another query.",
    },
});

/**
 * Global Express error-handling middleware to catch CORS, JSON syntax, payload-limit, and unhandled errors cleanly.
 */
const globalErrorHandler = (err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }

    if (err && err.message === "Not allowed by CORS") {
        return res.status(403).json({ message: "Origin not allowed by CORS policy" });
    }

    if (err && err.type === "entity.too.large") {
        return res.status(413).json({ message: "Request payload exceeds the allowed size limit" });
    }

    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({ message: "Malformed JSON request body" });
    }

    logger.error("[GlobalErrorHandler]", req.method, req.originalUrl, err);
    const statusCode = Number(err?.status || err?.statusCode) || 500;
    const safeMsg =
        statusCode >= 500
            ? getSafeErrorMessage(err, "Internal server error")
            : err?.message || "Request failed";

    return res.status(statusCode).json({
        message: safeMsg,
        ...(!isProductionEnv() && statusCode >= 500 && err?.message ? { error: err.message } : {}),
    });
};

module.exports = {
    isProductionEnv,
    getPublicErrorPayload,
    getSafeErrorMessage,
    mongoSanitizeMiddleware,
    strictAuthLimiter,
    globalApiLimiter,
    strictAiLimiter,
    globalErrorHandler,
};
