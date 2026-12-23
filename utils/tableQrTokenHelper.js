"use strict";

const crypto = require("crypto");

const QR_TOKEN_PREFIX = "tbl1";

const getTableQrSigningSecret = () => {
    const secret = String(
        process.env.TABLE_QR_SIGNING_KEY ||
        process.env.JWT_KEY ||
        ""
    ).trim();
    if (!secret) {
        throw new Error("TABLE_QR_SIGNING_KEY or JWT_KEY must be configured for table QR signing.");
    }
    return secret;
};

const toBase64Url = (bufOrStr) => {
    const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
    return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (str) => {
    const padLen = (4 - (str.length % 4)) % 4;
    const base64 = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
    return Buffer.from(base64, "base64");
};

const signHmac = (payloadB64, secret) =>
    toBase64Url(crypto.createHmac("sha256", secret).update(payloadB64).digest().subarray(0, 18));

/**
 * Generates a backend-signed compact table QR token: `tbl1.<b64(ownerId&branchId&tableId)>.<sig>`.
 */
const signTableQrPayload = ({ ownerId, branchId, tableId }) => {
    const o = String(ownerId ?? "").trim();
    const b = String(branchId ?? "").trim();
    const t = String(tableId ?? "").trim();
    if (!o || !b || !t) {
        throw new Error("ownerId, branchId, and tableId are required to sign table QR.");
    }
    const secret = getTableQrSigningSecret();
    const payloadB64 = toBase64Url(`${o}&${b}&${t}`);
    const sig = signHmac(payloadB64, secret);
    return `${QR_TOKEN_PREFIX}.${payloadB64}.${sig}`;
};

/**
 * Extracts raw QR payload from either a full URL (`?data=...` or `?qr=...`) or direct string.
 */
const extractQrTokenCandidate = (rawScanned) => {
    const trimmed = String(rawScanned || "").trim();
    if (!trimmed) return "";

    if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.includes("?")) {
        try {
            const parsed = new URL(trimmed.startsWith("http") ? trimmed : `http://dummy.local/${trimmed.replace(/^\/+/, "")}`);
            const param = parsed.searchParams.get("data") || parsed.searchParams.get("qr");
            if (param) return String(param).trim();
        } catch {
            // Fall through to regex extraction
        }
        const match = trimmed.match(/[?&](?:data|qr)=([^&#]+)/);
        if (match && match[1]) {
            try {
                return decodeURIComponent(match[1]).trim();
            } catch {
                return match[1].trim();
            }
        }
    }
    return trimmed;
};

/**
 * Optional server-side legacy CryptoJS AES ("Salted__") decoder when LEGACY_TABLE_QR_SECRET
 * env var is configured for previously printed stickers. Never uses hardcoded client secrets.
 */
const tryDecryptLegacyCryptoJsAes = (ciphertext, passphrase) => {
    try {
        if (!ciphertext || !passphrase) return null;
        const rawBuf = Buffer.from(ciphertext, "base64");
        if (rawBuf.length < 16 || rawBuf.subarray(0, 8).toString("utf8") !== "Salted__") {
            return null;
        }
        const salt = rawBuf.subarray(8, 16);
        const encrypted = rawBuf.subarray(16);

        // OpenSSL EVP_BytesToKey (MD5, 1 iteration) matching CryptoJS AES passphrase mode
        const passBuf = Buffer.from(passphrase, "utf8");
        let derived = Buffer.alloc(0);
        let prev = Buffer.alloc(0);
        while (derived.length < 48) {
            const hash = crypto.createHash("md5");
            if (prev.length > 0) hash.update(prev);
            hash.update(passBuf);
            hash.update(salt);
            prev = hash.digest();
            derived = Buffer.concat([derived, prev]);
        }
        const key = derived.subarray(0, 32);
        const iv = derived.subarray(32, 48);

        const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
        const out = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
        return out || null;
    } catch {
        return null;
    }
};

/**
 * Verifies a signed `tbl1.` QR token (or optional legacy encrypted payload if
 * `LEGACY_TABLE_QR_SECRET` is configured) and parses `{ ownerId, branchId, tableId }`.
 */
const verifyTableQrPayload = (rawScanned) => {
    const candidate = extractQrTokenCandidate(rawScanned);
    if (!candidate) {
        return { ok: false, message: "Invalid table QR code." };
    }

    if (candidate.startsWith(`${QR_TOKEN_PREFIX}.`)) {
        const parts = candidate.split(".");
        if (parts.length !== 3) {
            return { ok: false, message: "Malformed table QR token." };
        }
        const [, payloadB64, providedSig] = parts;
        const secret = getTableQrSigningSecret();
        const expectedSig = signHmac(payloadB64, secret);
        const a = Buffer.from(String(providedSig));
        const b = Buffer.from(String(expectedSig));
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            return { ok: false, message: "Invalid table QR signature." };
        }
        const decoded = fromBase64Url(payloadB64).toString("utf8");
        const segs = decoded.split("&").map((s) => s.trim());
        if (segs.length !== 3 || segs.some((s) => !s)) {
            return { ok: false, message: "Invalid table QR payload." };
        }
        return {
            ok: true,
            ownerId: segs[0],
            branchId: segs[1],
            tableId: segs[2],
            format: "signed_v1",
        };
    }

    // Legacy AES QR support ONLY if server explicitly configures LEGACY_TABLE_QR_SECRET
    const legacySecret = String(process.env.LEGACY_TABLE_QR_SECRET || "").trim();
    if (legacySecret) {
        const decrypted = tryDecryptLegacyCryptoJsAes(candidate, legacySecret);
        if (decrypted && decrypted.includes("&")) {
            const segs = decrypted.split("&").map((s) => s.trim());
            if (segs.length === 3 && segs.every(Boolean)) {
                return {
                    ok: true,
                    ownerId: segs[0],
                    branchId: segs[1],
                    tableId: segs[2],
                    format: "legacy_aes",
                };
            }
        }
    }

    return { ok: false, message: "Invalid or expired table QR code." };
};

module.exports = {
    signTableQrPayload,
    verifyTableQrPayload,
};
