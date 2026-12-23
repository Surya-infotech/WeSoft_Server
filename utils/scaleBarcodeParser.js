"use strict";

const DEFAULT_SCALE_PREFIXES = ["20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "02"];

const normalizeDigitsOrText = (raw) => String(raw ?? "").trim();

/**
 * Normalizes a scale PLU code for comparison so "00142" and "142" match identically.
 */
const normalizeScalePluCode = (raw) => {
    const clean = normalizeDigitsOrText(raw);
    if (!clean) return "";
    if (/^\d+$/.test(clean)) {
        const stripped = clean.replace(/^0+/, "");
        return stripped || "0";
    }
    return clean.toLowerCase();
};

/**
 * Computes the 13th GS1 EAN-13 modulo-10 check digit for a 12-digit numeric prefix.
 */
const computeEan13CheckDigit = (base12) => {
    const clean = String(base12 ?? "").trim();
    if (!/^\d{12}$/.test(clean)) return null;
    let sum = 0;
    for (let i = 0; i < 12; i += 1) {
        const digit = Number(clean[i]);
        sum += i % 2 === 0 ? digit : digit * 3;
    }
    return (10 - (sum % 10)) % 10;
};

/**
 * Validates that a string is a 13-digit numeric EAN-13 barcode with a valid modulo-10 check digit.
 */
const verifyEan13CheckDigit = (rawCode) => {
    const code = normalizeDigitsOrText(rawCode);
    if (!/^\d{13}$/.test(code)) return false;
    const expected = computeEan13CheckDigit(code.slice(0, 12));
    return expected !== null && Number(code[12]) === expected;
};

/**
 * Normalizes branch scaleBarcodeConfig with safe defaults.
 */
const normalizeScaleBarcodeConfig = (rawConfig = {}) => {
    const cfg = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
    let prefixes = Array.isArray(cfg.prefixes)
        ? cfg.prefixes.map((p) => String(p ?? "").trim()).filter((p) => /^\d{2}$/.test(p))
        : (typeof cfg.prefixes === "string"
            ? cfg.prefixes.split(",").map((p) => p.trim()).filter((p) => /^\d{2}$/.test(p))
            : DEFAULT_SCALE_PREFIXES);

    if (prefixes.length === 0) {
        prefixes = [...DEFAULT_SCALE_PREFIXES];
    }

    const mode = cfg.mode === "price_embedded" ? "price_embedded" : "weight_embedded";
    const pluDigitsRaw = Number(cfg.pluDigits);
    const pluDigits = Number.isFinite(pluDigitsRaw) ? Math.min(6, Math.max(3, Math.round(pluDigitsRaw))) : 5;
    const valueDigitsRaw = Number(cfg.valueDigits);
    const valueDigits = Number.isFinite(valueDigitsRaw) ? Math.min(6, Math.max(4, Math.round(valueDigitsRaw))) : 5;
    const valueDecimalsRaw = Number(cfg.valueDecimals);
    const defaultDecimals = mode === "price_embedded" ? 2 : 3;
    const valueDecimals = Number.isFinite(valueDecimalsRaw)
        ? Math.min(4, Math.max(0, Math.round(valueDecimalsRaw)))
        : defaultDecimals;

    return {
        enabled: Boolean(cfg.enabled),
        prefixes: Array.from(new Set(prefixes)),
        mode,
        pluDigits,
        valueDigits,
        valueDecimals,
        useExactEmbeddedPrice: cfg.useExactEmbeddedPrice !== undefined ? Boolean(cfg.useExactEmbeddedPrice) : true,
        hasMiddleCheckDigit: Boolean(cfg.hasMiddleCheckDigit),
    };
};

/**
 * Parses a GS1 / EAN-13 scale barcode using branch scaleBarcodeConfig.
 * Default layout: [PP (2)] [PLU (5)] [VALUE (5)] [Check (1)]
 * Supports configurable PLU length (e.g., 4 or 5), value length, decimals, and optional middle check digit.
 */
const parseScaleBarcode = (rawCode, rawConfig = {}, { ignoreEnabled = false } = {}) => {
    const code = normalizeDigitsOrText(rawCode);
    const config = normalizeScaleBarcodeConfig(rawConfig);

    if (!ignoreEnabled && !config.enabled) {
        return { isScaleBarcode: false, reason: "scale_config_disabled" };
    }

    if (!/^\d{13}$/.test(code)) {
        return { isScaleBarcode: false, reason: "not_13_digits" };
    }

    if (!verifyEan13CheckDigit(code)) {
        return { isScaleBarcode: false, reason: "invalid_ean13_check_digit" };
    }

    const prefix = code.slice(0, 2);
    if (!config.prefixes.includes(prefix)) {
        return { isScaleBarcode: false, reason: "prefix_mismatch", prefix };
    }

    const pluStart = 2;
    const pluEnd = pluStart + config.pluDigits;
    const hasMiddleCheck =
        config.hasMiddleCheckDigit ||
        (pluEnd + config.valueDigits === 11); // e.g., 2 + 4 PLU + 1 mid check + 5 val + 1 end check = 13

    const valueStart = hasMiddleCheck ? pluEnd + 1 : pluEnd;
    const valueEnd = valueStart + config.valueDigits;

    if (valueEnd > 12) {
        return { isScaleBarcode: false, reason: "invalid_digit_layout", prefix };
    }

    const pluCode = code.slice(pluStart, pluEnd);
    const rawValue = code.slice(valueStart, valueEnd);
    const rawValueNumber = Number(rawValue);

    if (!Number.isFinite(rawValueNumber) || rawValueNumber <= 0) {
        return { isScaleBarcode: false, reason: "zero_or_invalid_value", prefix, pluCode };
    }

    const divisor = Math.pow(10, config.valueDecimals);
    const scaledValue = rawValueNumber / divisor;

    const parsedWeight = config.mode === "weight_embedded"
        ? parseFloat(scaledValue.toFixed(Math.max(3, config.valueDecimals)))
        : null;
    const parsedPrice = config.mode === "price_embedded"
        ? parseFloat(scaledValue.toFixed(Math.max(2, config.valueDecimals)))
        : null;

    return {
        isScaleBarcode: true,
        code,
        prefix,
        pluCode,
        normalizedPlu: normalizeScalePluCode(pluCode),
        rawValue,
        rawValueNumber,
        mode: config.mode,
        parsedWeight,
        parsedPrice,
        useExactEmbeddedPrice: config.useExactEmbeddedPrice,
    };
};

module.exports = {
    normalizeScalePluCode,
    verifyEan13CheckDigit,
    normalizeScaleBarcodeConfig,
    parseScaleBarcode,
};
