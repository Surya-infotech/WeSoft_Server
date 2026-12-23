"use strict";

const BranchSchema = require("../models/Owner/Main/branch-model");

const DEFAULT_SYMBOL_BY_CODE = {
    USD: "$",
    AUD: "A$",
    CAD: "CA$",
    NZD: "NZ$",
    SGD: "S$",
    HKD: "HK$",
    EUR: "€",
    GBP: "£",
    INR: "₹",
    AED: "AED",
    SAR: "SAR",
    QAR: "QAR",
    JPY: "¥",
    CNY: "¥",
    CHF: "CHF",
};

const STANDARD_CURRENCY_SCHEMA_FIELDS = {
    currencyid: {
        type: Number,
        default: null,
    },
    currency: {
        type: String,
        default: "",
        trim: true,
        uppercase: true,
    },
    currencysymbol: {
        type: String,
        default: "",
        trim: true,
    },
    currencyposition: {
        type: String,
        default: "left",
        trim: true,
    },
    decimal: {
        type: Number,
        default: 2,
    },
    thousandseparator: {
        type: String,
        default: ",",
    },
    decimalseparator: {
        type: String,
        default: ".",
    },
};

const normalizeCurrencyCode = (code) => String(code || "").trim().toUpperCase();

const toNullableNumber = (val) => {
    if (val === undefined || val === null || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
};

const pickCurrencyFields = (source = null, fallback = null) => {
    const src = source && typeof source === "object" ? source : {};
    const fb = fallback && typeof fallback === "object" ? fallback : {};
    const currency = normalizeCurrencyCode(src.currency || fb.currency || "");
    const currencyid = toNullableNumber(src.currencyid ?? fb.currencyid);
    const currencysymbol =
        String(src.currencysymbol || fb.currencysymbol || DEFAULT_SYMBOL_BY_CODE[currency] || "").trim();
    const currencyposition =
        String(src.currencyposition || fb.currencyposition || "left").trim() || "left";
    const rawDec = src.decimal !== undefined && src.decimal !== null && src.decimal !== ""
        ? src.decimal
        : fb.decimal;
    const decimal = rawDec !== undefined && rawDec !== null && rawDec !== "" && Number.isFinite(Number(rawDec))
        ? Number(rawDec)
        : 2;
    const rawThousand = src.thousandseparator !== undefined && src.thousandseparator !== null && src.thousandseparator !== ""
        ? src.thousandseparator
        : fb.thousandseparator;
    const thousandseparator = rawThousand !== undefined && rawThousand !== null && rawThousand !== ""
        ? String(rawThousand)
        : ",";
    const rawDecSep = src.decimalseparator !== undefined && src.decimalseparator !== null && src.decimalseparator !== ""
        ? src.decimalseparator
        : fb.decimalseparator;
    const decimalseparator = rawDecSep !== undefined && rawDecSep !== null && rawDecSep !== ""
        ? String(rawDecSep)
        : ".";

    return {
        currencyid,
        currency,
        currencysymbol,
        currencyposition,
        decimal,
        thousandseparator,
        decimalseparator,
    };
};

const hasCompleteCurrencyMeta = (doc) => {
    if (!doc || typeof doc !== "object") return false;
    return Boolean(
        normalizeCurrencyCode(doc.currency) &&
        String(doc.currencysymbol || "").trim() &&
        toNullableNumber(doc.currencyid) !== null
    );
};

const resolveCurrencyFromBranchList = (
    branches = [],
    { branchId = null, businessId = null, currency = "", source = null, defaultCurrency = "" } = {}
) => {
    const list = Array.isArray(branches) ? branches.filter(Boolean) : [];
    const targetCurr = normalizeCurrencyCode(currency || source?.currency || "");
    const bNum = toNullableNumber(branchId);
    const bizNum = toNullableNumber(businessId);

    const exactBranch = bNum !== null
        ? list.find((b) => toNullableNumber(b.branchid) === bNum) || null
        : null;

    let matchedBranch;
    if (exactBranch && (!targetCurr || normalizeCurrencyCode(exactBranch.currency) === targetCurr)) {
        matchedBranch = exactBranch;
    } else if (targetCurr) {
        matchedBranch =
            (bizNum !== null
                ? list.find((b) => toNullableNumber(b.businessid) === bizNum && normalizeCurrencyCode(b.currency) === targetCurr)
                : null) ||
            list.find((b) => normalizeCurrencyCode(b.currency) === targetCurr) ||
            null;
    } else {
        matchedBranch =
            exactBranch ||
            (bizNum !== null ? list.find((b) => toNullableNumber(b.businessid) === bizNum) : null) ||
            list[0] ||
            null;
    }

    if (matchedBranch) {
        const pickedBranch = pickCurrencyFields(matchedBranch);
        // Preserve caller currencyid/currency if already matching; fill missing formatting fields from branch
        return pickCurrencyFields(
            targetCurr && targetCurr === pickedBranch.currency
                ? {
                    ...pickedBranch,
                    ...(source && typeof source === "object"
                        ? {
                            currencyid: toNullableNumber(source.currencyid) ?? pickedBranch.currencyid,
                            currency: targetCurr,
                            currencysymbol: String(source.currencysymbol || "").trim() || pickedBranch.currencysymbol,
                            currencyposition: String(source.currencyposition || "").trim() || pickedBranch.currencyposition,
                            decimal: toNullableNumber(source.decimal) ?? pickedBranch.decimal,
                            thousandseparator: source.thousandseparator || pickedBranch.thousandseparator,
                            decimalseparator: source.decimalseparator || pickedBranch.decimalseparator,
                        }
                        : {}),
                }
                : pickedBranch
        );
    }

    const fbCurr = targetCurr || normalizeCurrencyCode(defaultCurrency);
    return pickCurrencyFields(source, fbCurr ? { currency: fbCurr } : null);
};

const BRANCH_CURRENCY_PROJECTION =
    "ownerid businessid branchid currencyid currency currencysymbol currencyposition decimal thousandseparator decimalseparator";

const resolveTenantCurrencyMeta = async (
    ownerDbConnection,
    { branchId = null, businessId = null, currency = "", source = null, defaultCurrency = "" } = {}
) => {
    const srcCurr = normalizeCurrencyCode(currency || source?.currency || "");
    if (
        source &&
        hasCompleteCurrencyMeta(source) &&
        (!srcCurr || normalizeCurrencyCode(source.currency) === srcCurr)
    ) {
        return pickCurrencyFields(source);
    }

    if (!ownerDbConnection || typeof ownerDbConnection.model !== "function") {
        return resolveCurrencyFromBranchList([], { branchId, businessId, currency: srcCurr, source, defaultCurrency });
    }

    try {
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", BranchSchema);

        let branches = [];
        const bNum = toNullableNumber(branchId);
        const bizNum = toNullableNumber(businessId);
        if (bNum !== null) {
            const single = await BranchModel.findOne({ branchid: bNum }).select(BRANCH_CURRENCY_PROJECTION).lean();
            if (single) branches.push(single);
        }
        if (bizNum !== null && (branches.length === 0 || (srcCurr && normalizeCurrencyCode(branches[0].currency) !== srcCurr))) {
            const bizBranches = await BranchModel.find({ businessid: bizNum }).select(BRANCH_CURRENCY_PROJECTION).lean();
            branches = [...branches, ...bizBranches];
        }
        if (branches.length === 0 || (srcCurr && !branches.some((b) => normalizeCurrencyCode(b.currency) === srcCurr))) {
            const allBranches = await BranchModel.find({}).select(BRANCH_CURRENCY_PROJECTION).lean();
            branches = [...branches, ...allBranches];
        }

        return resolveCurrencyFromBranchList(branches, { branchId, businessId, currency: srcCurr, source, defaultCurrency });
    } catch {
        return resolveCurrencyFromBranchList([], { branchId, businessId, currency: srcCurr, source, defaultCurrency });
    }
};

module.exports = {
    STANDARD_CURRENCY_SCHEMA_FIELDS,
    normalizeCurrencyCode,
    pickCurrencyFields,
    hasCompleteCurrencyMeta,
    resolveCurrencyFromBranchList,
    resolveTenantCurrencyMeta,
    BRANCH_CURRENCY_PROJECTION,
};
