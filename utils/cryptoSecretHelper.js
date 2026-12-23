const crypto = require("crypto");

const ENC_PREFIX = "enc:v1:";
const KEY_SALT = "savoryops-payment-gateway-secret-v1";
let warnedFallbackKey = false;

/**
 * Derives a 32-byte AES-256 key from `PAYMENT_SECRET_ENC_KEY` (or falls back
 * cleanly to `JWT_KEY` in dev environments without a dedicated encryption key).
 */
const isProductionMode = () =>
    process.env.NODE_ENV === "production" ||
    String(process.env.IS_PRODUCTION || "").toLowerCase() === "true";

const resolveEncryptionKey = () => {
    const dedicatedKey = String(process.env.PAYMENT_SECRET_ENC_KEY || "").trim();
    if (dedicatedKey) {
        if (/^[0-9a-fA-F]{64}$/.test(dedicatedKey)) {
            return Buffer.from(dedicatedKey, "hex");
        }
        return crypto.scryptSync(dedicatedKey, KEY_SALT, 32);
    }

    if (isProductionMode()) {
        throw new Error("PAYMENT_SECRET_ENC_KEY must be configured in production for payment secret encryption.");
    }

    const fallbackSeed = String(process.env.JWT_KEY || "").trim();
    if (!fallbackSeed) {
        throw new Error("Neither PAYMENT_SECRET_ENC_KEY nor JWT_KEY is configured for payment secret encryption.");
    }

    if (!warnedFallbackKey) {
        warnedFallbackKey = true;
        console.warn("[CryptoSecretHelper] PAYMENT_SECRET_ENC_KEY is not set; deriving cipher key from JWT_KEY in non-production mode.");
    }

    return crypto.scryptSync(fallbackSeed, KEY_SALT, 32);
};

/**
 * Encrypts a plaintext credential secret using AES-256-GCM.
 * Returns "" for empty inputs and leaves already-encrypted values unchanged.
 * @param {string} plainText
 * @returns {string}
 */
const encryptSecret = (plainText) => {
    const raw = String(plainText ?? "").trim();
    if (!raw) return "";
    if (raw.startsWith(ENC_PREFIX)) return raw;

    const key = resolveEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `${ENC_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
};

/**
 * Decrypts a stored `enc:v1:` credential string. Returns plaintext values
 * untouched so callers can uniformly handle legacy unencrypted records.
 * @param {string} storedValue
 * @returns {string}
 */
const decryptSecret = (storedValue) => {
    const raw = String(storedValue ?? "").trim();
    if (!raw) return "";
    if (!raw.startsWith(ENC_PREFIX)) {
        const allowPlaintext = String(process.env.ALLOW_PLAINTEXT_PAYMENT_SECRETS ?? "true").toLowerCase() !== "false";
        if (!allowPlaintext) {
            throw new Error("Plaintext payment secrets are disabled (ALLOW_PLAINTEXT_PAYMENT_SECRETS=false).");
        }
        return raw;
    }

    const parts = raw.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) {
        throw new Error("Malformed encrypted payment secret payload.");
    }

    const [ivHex, tagHex, dataHex] = parts;
    const key = resolveEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, "hex")),
        decipher.final(),
    ]);

    return decrypted.toString("utf8");
};

/**
 * Returns a masked preview (e.g. "****1234") suitable for UI display & audit logs.
 * @param {string} storedOrPlainValue
 * @returns {string}
 */
const maskSecret = (storedOrPlainValue) => {
    let plain;
    try {
        plain = decryptSecret(storedOrPlainValue);
    } catch {
        plain = "";
    }
    if (!plain) return "";
    if (plain.length <= 4) return "****";
    return `****${plain.slice(-4)}`;
};

/**
 * Checks whether an input value looks like a masked placeholder rather than a new secret.
 * @param {string} value
 * @returns {boolean}
 */
const isMaskedSecret = (value) => {
    const trimmed = String(value ?? "").trim();
    return /^\*{4}.{0,4}$/.test(trimmed);
};

module.exports = {
    encryptSecret,
    decryptSecret,
    maskSecret,
    isMaskedSecret,
};