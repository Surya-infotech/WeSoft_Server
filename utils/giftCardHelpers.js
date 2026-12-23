"use strict";

const crypto = require("crypto");
const QRCode = require("qrcode");

const GiftCardSettingSchema = require("../models/Owner/Marketing/giftcard-setting-model");
const GiftCardSchema = require("../models/Owner/Marketing/giftcard-model");
const GiftCardLedgerSchema = require("../models/Owner/Marketing/giftcard-ledger-model");
const { getNextModelSequence } = require("./atomicCounterHelper");

// Unambiguous uppercase alphanumeric alphabet (excludes 0, O, 1, I)
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const roundMoney = (num, decimals = 2) => {
    const val = Number(num);
    if (!Number.isFinite(val)) return 0;
    const dec = Number.isFinite(Number(decimals)) ? Math.max(0, Math.min(4, Number(decimals))) : 2;
    const factor = 10 ** dec;
    return Math.round((val + Number.EPSILON) * factor) / factor;
};

const getGiftCardModels = (ownerDbConnection) => {
    if (!ownerDbConnection || typeof ownerDbConnection.model !== "function") {
        throw new Error("Valid ownerDbConnection is required for gift card models");
    }
    const GiftCardSettingModel =
        ownerDbConnection.models.GiftCardSetting ||
        ownerDbConnection.model("GiftCardSetting", GiftCardSettingSchema);
    const GiftCardModel =
        ownerDbConnection.models.GiftCard ||
        ownerDbConnection.model("GiftCard", GiftCardSchema);
    const GiftCardLedgerModel =
        ownerDbConnection.models.GiftCardLedger ||
        ownerDbConnection.model("GiftCardLedger", GiftCardLedgerSchema);
    return {
        GiftCardSettingModel,
        GiftCardModel,
        GiftCardLedgerModel,
    };
};

const getNextGiftCardSequence = async (Model, idField) =>
    getNextModelSequence(Model, idField, { keyPrefix: "giftcard" });

const getSigningSecret = () =>
    process.env.GIFT_CARD_QR_SECRET ||
    process.env.JWT_SECRET ||
    process.env.ENCRYPTION_SECRET_KEY ||
    "savoryops_gift_card_qr_secret";

const normalizeGiftCardCode = (rawCode) =>
    String(rawCode || "")
        .replace(/[^A-Za-z0-9]/g, "")
        .toUpperCase();

const formatGiftCardCodeDisplay = (plainCode) => {
    const norm = normalizeGiftCardCode(plainCode);
    if (!norm) return "";
    return norm.match(/.{1,4}/g)?.join("-") || norm;
};

const formatMaskedGiftCardCode = (last4) => {
    const clean4 = String(last4 || "").slice(-4).toUpperCase().padStart(4, "*");
    return `****-****-****-${clean4}`;
};

const hashGiftCardCode = (rawCode) => {
    const normalized = normalizeGiftCardCode(rawCode);
    if (!normalized) return "";
    return crypto.createHash("sha256").update(normalized).digest("hex");
};

const generateRandomPlainCode = (length = 16) => {
    let out = "";
    for (let i = 0; i < length; i++) {
        out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    }
    return out;
};

/**
 * Generates a unique 16-char alphanumeric gift card code + SHA-256 lookup hash.
 */
const generateUniqueGiftCardCode = async (GiftCardModel) => {
    for (let attempt = 0; attempt < 10; attempt++) {
        const plainCode = generateRandomPlainCode(16);
        const cardCodeHash = hashGiftCardCode(plainCode);
        if (GiftCardModel) {
            const exists = await GiftCardModel.exists({ cardCodeHash });
            if (exists) continue;
        }
        const cardNumberLast4 = plainCode.slice(-4);
        return {
            plainCode,
            formattedCode: formatGiftCardCodeDisplay(plainCode),
            cardNumberLast4,
            cardCodeHash,
            maskedCode: formatMaskedGiftCardCode(cardNumberLast4),
        };
    }
    throw new Error("Unable to allocate unique gift card code after retries");
};

/**
 * Builds a signed HMAC QR token payload (`GC1.<base64url>.<sig>`) and raw random qrToken.
 */
const createSignedGiftCardQrPayload = ({ ownerid, businessid, giftCardId }) => {
    const nonce = crypto.randomBytes(12).toString("hex");
    const payload = {
        v: 1,
        o: Number(ownerid),
        b: Number(businessid),
        g: Number(giftCardId),
        n: nonce,
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
    return `GC1.${encoded}.${sig}`;
};

const extractGiftCardQrToken = (rawInput) => {
    const str = String(rawInput || "").trim();
    if (!str) return "";
    if (str.startsWith("GC1.")) {
        const directMatch = str.match(/^GC1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
        return directMatch ? directMatch[0] : "";
    }
    try {
        if (/^https?:\/\//i.test(str) || str.includes("claimToken=") || str.includes("qrToken=")) {
            const url = str.startsWith("http") ? new URL(str) : new URL(`https://local.invalid/?${str.replace(/^\?/, "")}`);
            const paramToken = url.searchParams.get("claimToken") || url.searchParams.get("qrToken") || url.searchParams.get("token");
            if (paramToken) {
                const cleanParam = String(paramToken).trim();
                if (cleanParam.startsWith("GC1.")) {
                    const paramMatch = cleanParam.match(/^GC1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
                    if (paramMatch) return paramMatch[0];
                }
            }
        }
    } catch {
        /* ignore URL parse errors and try regex extraction */
    }
    const embeddedMatch = str.match(/GC1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    return embeddedMatch ? embeddedMatch[0] : "";
};

const parseAndVerifyGiftCardQrPayload = (rawToken) => {
    const str = extractGiftCardQrToken(rawToken);
    if (!str.startsWith("GC1.")) return null;
    const parts = str.split(".");
    if (parts.length !== 3) return null;
    const [, encoded, providedSig] = parts;
    const expectedSig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
    const bufA = Buffer.from(providedSig);
    const bufB = Buffer.from(expectedSig);
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
        return null;
    }
    try {
        const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
        if (!parsed || !Number.isFinite(Number(parsed.g))) return null;
        return {
            ownerid: Number(parsed.o),
            businessid: Number(parsed.b),
            giftCardId: Number(parsed.g),
            qrToken: str,
        };
    } catch {
        return null;
    }
};

const computeGiftCardExpiresAtIso = (expiryDays, baseDate = new Date()) => {
    const days = Number(expiryDays || 0);
    if (!Number.isFinite(days) || days <= 0) return null;
    const baseMs = baseDate instanceof Date ? baseDate.getTime() : new Date(baseDate).getTime();
    const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
    return new Date(safeMs + Math.round(days) * 24 * 60 * 60 * 1000).toISOString();
};

const hasMultipleGiftCardCurrencies = (branches = []) => {
    if (!Array.isArray(branches) || branches.length <= 1) return false;
    const currencies = new Set(
        branches
            .map((b) => String(b?.currency || "").trim().toUpperCase())
            .filter(Boolean)
    );
    return currencies.size > 1;
};

const resolveEffectiveGiftCardLimits = (setting = null, currency = "") => {
    const basePresets = Array.isArray(setting?.presetAmounts) && setting.presetAmounts.length > 0
        ? setting.presetAmounts.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : [25, 50, 100, 200];
    const baseMin = Math.max(1, Number(setting?.minCustomAmount ?? 10));
    const baseMax = Math.max(baseMin, Number(setting?.maxCustomAmount ?? 1000));

    const targetCurr = String(currency || "").trim().toUpperCase();
    const overrides = Array.isArray(setting?.currencyConfigs) ? setting.currencyConfigs : [];
    const matched = targetCurr
        ? overrides.find((c) => String(c?.currency || "").trim().toUpperCase() === targetCurr)
        : null;

    if (!matched) {
        return {
            currency: targetCurr || "",
            presetAmounts: basePresets,
            minCustomAmount: baseMin,
            maxCustomAmount: baseMax,
        };
    }

    const presets = Array.isArray(matched.presetAmounts) && matched.presetAmounts.length > 0
        ? matched.presetAmounts.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : basePresets;
    const minCustom = Math.max(1, Number(matched.minCustomAmount ?? baseMin));
    const maxCustom = Math.max(minCustom, Number(matched.maxCustomAmount ?? baseMax));

    return {
        currency: targetCurr,
        presetAmounts: presets,
        minCustomAmount: minCustom,
        maxCustomAmount: maxCustom,
    };
};

/**
 * Renders a PNG Data URL QR image for a gift card's signed qrToken payload.
 */
const buildGiftCardQrDataUrl = async (qrToken) => {
    const token = String(qrToken || "").trim();
    if (!token) return "";
    try {
        return await QRCode.toDataURL(token, { width: 240, margin: 2 });
    } catch {
        return "";
    }
};

/**
 * Checks whether Gift Cards are active for a business (requires both subscription module and program setting status).
 */
const isGiftCardProgramActive = async (ownerDbConnection, businessId, moduleEnabled = true) => {
    if (!moduleEnabled || !ownerDbConnection || !Number.isFinite(Number(businessId))) {
        return false;
    }
    const { GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);
    const setting = await GiftCardSettingModel.findOne({ businessid: Number(businessId) })
        .select("status")
        .lean();
    return setting ? setting.status !== false : true;
};

/**
 * Indexes branches for fast currency metadata lookup by branchid, business+currency, or currency.
 */
const buildBranchCurrencyLookup = (branches = []) => {
    const byBranchId = new Map();
    const byBiz = new Map();
    const byBizCurr = new Map();
    const byCurr = new Map();

    for (const br of Array.isArray(branches) ? branches : []) {
        if (!br) continue;
        if (br.branchid != null && !byBranchId.has(Number(br.branchid))) {
            byBranchId.set(Number(br.branchid), br);
        }
        if (br.businessid != null && !byBiz.has(Number(br.businessid))) {
            byBiz.set(Number(br.businessid), br);
        }
        const curr = String(br.currency || "").trim().toUpperCase();
        if (curr) {
            if (br.businessid != null && !byBizCurr.has(`${Number(br.businessid)}::${curr}`)) {
                byBizCurr.set(`${Number(br.businessid)}::${curr}`, br);
            }
            if (!byCurr.has(curr)) {
                byCurr.set(curr, br);
            }
        }
    }

    return { byBranchId, byBiz, byBizCurr, byCurr };
};

/**
 * Resolves display formatting and issuing branch metadata in the gift card's own currency.
 */
const resolveGiftCardCurrencyMeta = (card = {}, branchLookup = {}, fallbackCurrencyDetails = {}) => {
    const cardCurr = String(card?.currency || "").trim().toUpperCase();
    const issuedId = card?.issuedBranchId != null ? Number(card.issuedBranchId) : null;
    const bizId = card?.businessid != null ? Number(card.businessid) : null;

    const issuedBr =
        issuedId != null && Number.isFinite(issuedId)
            ? branchLookup?.byBranchId?.get(issuedId) || null
            : null;
    const issuedBrCurr = String(issuedBr?.currency || "").trim().toUpperCase();

    const matchedBr =
        (issuedBr && (!cardCurr || issuedBrCurr === cardCurr) ? issuedBr : null) ||
        (cardCurr && bizId != null ? branchLookup?.byBizCurr?.get(`${bizId}::${cardCurr}`) : null) ||
        (cardCurr ? branchLookup?.byCurr?.get(cardCurr) : null) ||
        (bizId != null ? branchLookup?.byBiz?.get(bizId) : null) ||
        null;

    const fallbackCurr = String(fallbackCurrencyDetails?.currency || "").trim().toUpperCase();
    const sameFallbackCurr = !cardCurr || !fallbackCurr || cardCurr === fallbackCurr;

    const currencyDetails = {
        currencyid:
            card?.currencyid ??
            matchedBr?.currencyid ??
            (sameFallbackCurr ? fallbackCurrencyDetails?.currencyid : null) ??
            null,
        currency: cardCurr || matchedBr?.currency || fallbackCurrencyDetails?.currency || "USD",
        currencysymbol:
            matchedBr?.currencysymbol ||
            (sameFallbackCurr ? fallbackCurrencyDetails?.currencysymbol : "") ||
            (cardCurr === "EUR" ? "€" : cardCurr === "AUD" ? "A$" : "$"),
        currencyposition:
            matchedBr?.currencyposition ||
            (sameFallbackCurr ? fallbackCurrencyDetails?.currencyposition : "") ||
            "left",
        decimal:
            matchedBr?.decimal ??
            (sameFallbackCurr ? fallbackCurrencyDetails?.decimal : undefined) ??
            2,
        thousandseparator:
            matchedBr?.thousandseparator ||
            (sameFallbackCurr ? fallbackCurrencyDetails?.thousandseparator : "") ||
            ",",
        decimalseparator:
            matchedBr?.decimalseparator ||
            (sameFallbackCurr ? fallbackCurrencyDetails?.decimalseparator : "") ||
            ".",
    };

    return {
        ...currencyDetails,
        issuedBranchName: issuedBr?.branchname || matchedBr?.branchname || "",
        currencyDetails,
    };
};

module.exports = {
    roundMoney,
    getGiftCardModels,
    getNextGiftCardSequence,
    normalizeGiftCardCode,
    formatGiftCardCodeDisplay,
    formatMaskedGiftCardCode,
    hashGiftCardCode,
    generateUniqueGiftCardCode,
    createSignedGiftCardQrPayload,
    parseAndVerifyGiftCardQrPayload,
    computeGiftCardExpiresAtIso,
    hasMultipleGiftCardCurrencies,
    resolveEffectiveGiftCardLimits,
    isGiftCardProgramActive,
    buildBranchCurrencyLookup,
    resolveGiftCardCurrencyMeta,
    buildGiftCardQrDataUrl,
};
