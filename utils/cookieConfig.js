/**
 * Cookie configuration for Admin Panel JWT authentication.
 * Enforces HttpOnly, SameSite, and environment-aware Secure attributes.
 */

const getAdminCookieOptions = () => {
    const isProduction = process.env.NODE_ENV === "production";
    return {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? "none" : "lax",
        path: "/",
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    };
};

const getAdminClearCookieOptions = () => {
    const isProduction = process.env.NODE_ENV === "production";
    return {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? "none" : "lax",
        path: "/",
    };
};

module.exports = {
    ADMIN_COOKIE_NAME: "admin_token",
    getAdminCookieOptions,
    getAdminClearCookieOptions,
};
