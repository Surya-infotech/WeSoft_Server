/**
 * Shared HttpOnly cookie configuration for Web Portals (Admin Panel, Owner Panel, User Website).
 * Enforces HttpOnly, SameSite, and environment-aware Secure attributes.
 */

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;

const isProductionCookieEnv = () =>
    process.env.NODE_ENV === "production" ||
    String(process.env.IS_PRODUCTION || "").toLowerCase() === "true";

const getAuthCookieOptions = (maxAgeMs = SEVEN_DAYS_MS) => {
    const isProduction = isProductionCookieEnv();
    return {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? "none" : "lax",
        path: "/",
        maxAge: maxAgeMs,
    };
};

const getAuthClearCookieOptions = () => {
    const isProduction = isProductionCookieEnv();
    return {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? "none" : "lax",
        path: "/",
    };
};

const CUSTOMER_COOKIE_NAME = "customer_token";
const EMPLOYEE_COOKIE_NAME = "employee_token";

/**
 * Extracts a customer JWT from a valid Authorization Bearer header (ignoring placeholders
 * like `cookie_session` / `null` / `undefined`) or falls back to the `customer_token` HttpOnly cookie.
 */
const extractCustomerTokenFromRequest = (req) => {
    const authHeader = String(req?.headers?.authorization || "").trim();
    const rawHeader = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
    const validHeader =
        rawHeader &&
            rawHeader !== "cookie_session" &&
            rawHeader !== "null" &&
            rawHeader !== "undefined"
            ? rawHeader
            : "";
    const cookieToken = String(req?.cookies?.[CUSTOMER_COOKIE_NAME] || "").trim();
    return validHeader || cookieToken;
};

/**
 * Extracts an employee JWT from a valid Authorization Bearer header or `employee_token` cookie.
 */
const extractEmployeeTokenFromCookieOrHeader = (req) => {
    const authHeader = String(req?.headers?.authorization || "").trim();
    const rawHeader = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
    const validHeader =
        rawHeader &&
            rawHeader !== "cookie_session" &&
            rawHeader !== "null" &&
            rawHeader !== "undefined"
            ? rawHeader
            : "";
    const cookieToken = String(req?.cookies?.[EMPLOYEE_COOKIE_NAME] || "").trim();
    return validHeader || cookieToken;
};

module.exports = {
    ADMIN_COOKIE_NAME: "admin_token",
    OWNER_COOKIE_NAME: "owner_token",
    CUSTOMER_COOKIE_NAME,
    EMPLOYEE_COOKIE_NAME,
    extractCustomerTokenFromRequest,
    extractEmployeeTokenFromCookieOrHeader,
    getAuthCookieOptions,
    getAuthClearCookieOptions,
    getAdminCookieOptions: () => getAuthCookieOptions(SEVEN_DAYS_MS),
    getAdminClearCookieOptions: getAuthClearCookieOptions,
};