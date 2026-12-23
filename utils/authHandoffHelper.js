"use strict";

const crypto = require("crypto");

const DEFAULT_HANDOFF_TTL_MS = 60 * 1000;

/**
 * Issues a single-use short-lived handoff code attached to an Owner record,
 * avoiding raw JWT exposure in cross-subdomain redirect URL query parameters.
 * @param {object} params
 * @param {object} params.ownerDoc - Mongoose Owner document
 * @param {string} params.token - Session JWT to exchange
 * @param {string} [params.userType="Owner"] - "Owner" | "Manager"
 * @param {string} [params.employeeId=""] - Manager Employee Mongo _id when userType is "Manager"
 * @param {boolean} [params.isImpersonated=false] - True only for Super Admin impersonation sessions
 * @param {string} [params.ownerDisplayName=""]
 * @param {string} [params.impersonatedBy=""]
 * @param {number} [params.ttlMs=60000]
 * @returns {string} Raw hex handoff code (only SHA-256 hash is persisted)
 */
const issueOneTimeAuthCode = ({
    ownerDoc,
    token,
    userType = "Owner",
    employeeId = "",
    isImpersonated = false,
    ownerDisplayName = "",
    impersonatedBy = "",
    ttlMs = DEFAULT_HANDOFF_TTL_MS,
}) => {
    const rawCode = crypto.randomBytes(24).toString("hex");
    const codeHash = crypto.createHash("sha256").update(rawCode).digest("hex");
    const nowMs = Date.now();

    if (!Array.isArray(ownerDoc.impersonationCodes)) {
        ownerDoc.impersonationCodes = [];
    }

    ownerDoc.impersonationCodes = ownerDoc.impersonationCodes
        .filter((entry) => entry && !entry.used && Number(entry.expiresAt) > nowMs)
        .slice(-7);

    const fallbackName =
        [ownerDoc.ownerfirstname, ownerDoc.ownerlastname].filter(Boolean).join(" ") || "Tenant";

    ownerDoc.impersonationCodes.push({
        codeHash,
        token,
        expiresAt: nowMs + ttlMs,
        used: false,
        userType: String(userType || "Owner"),
        employeeId: employeeId ? String(employeeId) : "",
        isImpersonated: Boolean(isImpersonated),
        ownerDisplayName: ownerDisplayName || fallbackName,
        impersonatedBy: impersonatedBy || (isImpersonated ? "admin" : "self"),
        createdAt: new Date(nowMs).toISOString(),
    });

    return rawCode;
};

module.exports = {
    issueOneTimeAuthCode,
};
