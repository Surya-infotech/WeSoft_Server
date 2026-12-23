const jwt = require("jsonwebtoken");
const Customer = require("../models/UserType/customer-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { extractCustomerTokenFromRequest } = require("../utils/cookieConfig");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const verifyCustomerTokenCore = async (req, res, next, { requireToken = true } = {}) => {
    const rawToken = extractCustomerTokenFromRequest(req);
    if (!rawToken) {
        if (!requireToken) {
            return next();
        }
        return res.status(401).json({
            message: "Unauthorized customer session.",
            authExpired: true,
        });
    }

    if (!process.env.JWT_KEY) {
        return res.status(500).json({ message: "Server auth configuration unavailable." });
    }

    let decoded;
    try {
        decoded = jwt.verify(rawToken, process.env.JWT_KEY);
    } catch {
        return res.status(401).json({
            message: "Unauthorized customer session.",
            authExpired: true,
        });
    }

    const customerId = decoded?.customerId ? String(decoded.customerId).trim() : "";
    if (!customerId || !isValidObjectIdString(customerId)) {
        return res.status(401).json({
            message: "Unauthorized customer session.",
            authExpired: true,
        });
    }

    try {
        let customerDb = req.userRole === "customer" && req.db ? req.db : null;
        if (!customerDb) {
            await connectCustomerDB();
            customerDb = getCustomerDBConnection();
        }
        if (!customerDb) {
            return res.status(500).json({ message: "Customer database unavailable." });
        }

        const CustomerModel = Customer(customerDb);
        const activeCustomer = await CustomerModel.findOne({
            _id: customerId,
            "tokens.token": rawToken,
        })
            .select("_id customerid")
            .lean();

        if (!activeCustomer) {
            return res.status(401).json({
                message: "Unauthorized customer session.",
                authExpired: true,
            });
        }

        req.authenticatedCustomerId = String(activeCustomer._id);
        req.authenticatedCustomerNumericId = activeCustomer.customerid;
        return next();
    } catch (error) {
        console.error("Error in verifyCustomerTokenCore:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Verifies the customer JWT when an Authorization Bearer token or customer cookie is present.
 * Allows unauthenticated/guest requests (no token) to pass through while rejecting expired,
 * malformed, or revoked customer tokens with HTTP 401 so clients can force automatic logout.
 */
const verifyCustomerSessionIfTokenPresent = (req, res, next) =>
    verifyCustomerTokenCore(req, res, next, { requireToken: false });

/**
 * Requires a valid, non-expired, DB-matched customer JWT (Bearer or HttpOnly cookie) regardless of `x-user`.
 */
const requireCustomerSession = (req, res, next) =>
    verifyCustomerTokenCore(req, res, next, { requireToken: true });

/**
 * Ensures `:customerId` / `:customerid` routes only target the authenticated customer's own `_id` or numeric `customerid`.
 */
const requireSelfCustomerParam = (paramKey = "customerId") => (req, res, next) => {
    if (!req.authenticatedCustomerId) {
        return res.status(401).json({
            message: "Unauthorized customer session.",
            authExpired: true,
        });
    }
    const rawTarget = req.params?.[paramKey];
    if (rawTarget === undefined || rawTarget === null || rawTarget === "") {
        return next();
    }
    const target = String(rawTarget).trim();
    if (
        target === String(req.authenticatedCustomerId) ||
        (req.authenticatedCustomerNumericId != null && target === String(req.authenticatedCustomerNumericId))
    ) {
        return next();
    }
    return res.status(403).json({
        message: "Forbidden: Cannot access another customer's resource.",
    });
};

module.exports = verifyCustomerSessionIfTokenPresent;
module.exports.verifyCustomerSessionIfTokenPresent = verifyCustomerSessionIfTokenPresent;
module.exports.requireCustomerSession = requireCustomerSession;
module.exports.requireSelfCustomerParam = requireSelfCustomerParam;
