"use strict";

const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const { encryptSecret } = require("../../../utils/cryptoSecretHelper");
const {
    roundMoney,
    getGiftCardModels,
    getNextGiftCardSequence,
    formatGiftCardCodeDisplay,
    generateUniqueGiftCardCode,
    createSignedGiftCardQrPayload,
    parseAndVerifyGiftCardQrPayload,
    computeGiftCardExpiresAtIso,
    hasMultipleGiftCardCurrencies,
    resolveEffectiveGiftCardLimits,
    buildGiftCardQrDataUrl,
} = require("../../../utils/giftCardHelpers");
const {
    findGiftCardForRedemption,
    resolveGiftCardInactiveReason,
    dispatchGiftCardDeliveryIfDue,
} = require("../../../utils/giftCardValidator");
const {
    resolveCurrencyFromBranchList,
    resolveTenantCurrencyMeta,
    BRANCH_CURRENCY_PROJECTION,
} = require("../../../utils/currencyMetaHelper");

const buildIdOrNumericQuery = (rawId, numericField) => {
    const clean = String(rawId || "").trim();
    if (!clean) return null;
    if (/^[0-9a-fA-F]{24}$/.test(clean)) return { _id: clean };
    const n = Number(clean);
    if (Number.isFinite(n)) return { [numericField]: n };
    return null;
};

const resolveOwnerContext = async (req, ownerIdParam, requireModule = true) => {
    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const effectiveOwnerId = ownerIdParam ?? req.user?.ownerid;
    const ownerQuery = buildIdOrNumericQuery(effectiveOwnerId, "ownerid");
    if (!ownerQuery) return { errorStatus: 400, errorMessage: "Valid owner ID is required." };

    const owner = await Owner(adminDb).findOne(ownerQuery).lean();
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found." };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner." };

    if (requireModule) {
        const isEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "giftcards");
        if (!isEnabled) {
            return {
                errorStatus: 403,
                errorMessage: "Gift Cards module is not enabled in your active subscription plan.",
                code: "MODULE_LOCKED",
            };
        }
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { adminDb, owner, ownerDbConnection };
};

const resolveActorIdentity = (req, owner) => {
    if (req.user?.employeeid != null && req.userType !== "Owner" && !req.user?.ownerfirstname) {
        const full = `${req.user.employeefirstname || ""} ${req.user.employeelastname || ""}`.trim()
            || req.user.employeename
            || req.user.name
            || "Employee";
        return { employeeId: Number(req.user.employeeid), employeeName: full };
    }
    const ownerFull = req.user?.ownerfirstname
        ? `${req.user.ownerfirstname} ${req.user.ownerlastname || ""}`.trim()
        : (owner?.ownerfirstname ? `${owner.ownerfirstname} ${owner.ownerlastname || ""}`.trim() : "Owner");
    return { employeeId: null, employeeName: ownerFull || "Owner" };
};

const resolveCurrencyFromBranches = (branches = [], targetBranchId = null) => {
    const branch = (targetBranchId != null
        ? branches.find((b) => Number(b.branchid) === Number(targetBranchId))
        : null) || branches[0] || {};
    return {
        currency: branch.currency || "USD",
        currencysymbol: branch.currencysymbol || "$",
        currencyposition: branch.currencyposition || "left",
        decimal: branch.decimal ?? 2,
        thousandseparator: branch.thousandseparator || ",",
        decimalseparator: branch.decimalseparator || ".",
    };
};

const resolveMiscDateTimeFormats = (miscSetting) => {
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    const tz = moment.tz.zone(rawTz) ? rawTz : "UTC";
    const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
    const dateTimeFormat = `${dateFormat} ${miscSetting?.timeFormat || "hh:mm A"}`;
    return { tz, dateFormat, dateTimeFormat };
};

const buildDefaultGiftCardSetting = (ownerId, businessDoc) => ({
    settingId: null,
    ownerid: Number(ownerId),
    businessid: Number(businessDoc.businessid),
    businessname: businessDoc.businessname || "",
    status: false,
    presetAmounts: [25, 50, 100, 200],
    allowCustomAmount: true,
    minCustomAmount: 10,
    maxCustomAmount: 1000,
    expiryDays: 0,
    currencyConfigs: [],
});

/**
 * Shared internal issue helper used by Owner Marketing `IssueGiftCard` and customer purchase flows.
 */
const createIssuedGiftCardRecord = async ({
    ownerDbConnection,
    owner,
    businessId,
    branchId = null,
    currency = "USD",
    amount = 0,
    purchaserCustomerId = null,
    purchaserName = "",
    purchaserEmail = "",
    purchaserPhone = "",
    paymentMethod = "Cash",
    expiryDays = null,
    channel = "owner_panel",
    employeeId = null,
    employeeName = "Owner",
    reason = "",
}) => {
    const numAmount = roundMoney(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
        return { errorStatus: 400, errorMessage: "Gift card amount must be greater than zero." };
    }

    const { GiftCardSettingModel, GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
    const setting = await GiftCardSettingModel.findOne({ businessid: Number(businessId) }).lean();

    const effectiveLimits = resolveEffectiveGiftCardLimits(setting, currency);
    const presets = Array.isArray(effectiveLimits?.presetAmounts) ? effectiveLimits.presetAmounts.map(Number) : [];
    const isPresetMatch = presets.some((p) => Math.abs(p - numAmount) < 0.01);
    if (!isPresetMatch && setting) {
        if (setting.allowCustomAmount === false) {
            return { errorStatus: 400, errorMessage: "Please select one of the preset gift card amounts." };
        }
        if (numAmount < Number(effectiveLimits.minCustomAmount || 1) || numAmount > Number(effectiveLimits.maxCustomAmount || 100000)) {
            return {
                errorStatus: 400,
                errorMessage: `Gift card amount must be between ${effectiveLimits.minCustomAmount} and ${effectiveLimits.maxCustomAmount}.`,
            };
        }
    }

    const { plainCode, cardNumberLast4, cardCodeHash, maskedCode } = await generateUniqueGiftCardCode(GiftCardModel);
    const giftCardId = await getNextGiftCardSequence(GiftCardModel, "giftCardId");
    const qrToken = createSignedGiftCardQrPayload({
        ownerid: owner.ownerid,
        businessid: businessId,
        giftCardId,
    });

    const resolvedExpiryDays = expiryDays != null ? Number(expiryDays) : Number(setting?.expiryDays || 0);

    const normalizedPm = ["Cash", "POS_Card", "Online"].includes(paymentMethod) ? paymentMethod : "Cash";
    const nowIso = new Date().toISOString();

    let encryptedCardCode = "";
    if (plainCode) {
        try {
            encryptedCardCode = encryptSecret(plainCode);
        } catch {
            encryptedCardCode = "";
        }
    }

    const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId,
        businessId,
        currency: currency || "USD",
    });

    const cardDoc = await GiftCardModel.create({
        giftCardId,
        ownerid: Number(owner.ownerid),
        businessid: Number(businessId),
        issuedBranchId: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        cardNumberLast4,
        cardCodeHash,
        maskedCode,
        qrToken,
        encryptedCardCode,
        ...currencyMeta,
        initialAmount: numAmount,
        currentBalance: numAmount,
        totalRedeemed: 0,
        purchaserCustomerId: purchaserCustomerId != null ? Number(purchaserCustomerId) : null,
        purchaserName: String(purchaserName || "").trim(),
        purchaserEmail: String(purchaserEmail || "").trim(),
        purchaserPhone: String(purchaserPhone || "").trim(),
        deliveryStatus: "pending",
        claimedByCustomerId: purchaserCustomerId != null ? Number(purchaserCustomerId) : null,
        status: "active",
        paymentMethod: normalizedPm,
        paymentTransactionId: "",
        expiresAt: computeGiftCardExpiresAtIso(resolvedExpiryDays),
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");
    await GiftCardLedgerModel.create({
        ledgerId,
        giftCardId: cardDoc.giftCardId,
        ownerid: cardDoc.ownerid,
        businessid: cardDoc.businessid,
        branchid: cardDoc.issuedBranchId,
        ...currencyMeta,
        transactionType: "issue",
        amount: numAmount,
        balanceBefore: 0,
        balanceAfter: numAmount,
        channel,
        employeeId: employeeId != null ? Number(employeeId) : null,
        employeeName: String(employeeName || "").trim(),
        reason: reason || `Issued gift card (${normalizedPm})`,
        createdAt: nowIso,
    });

    await dispatchGiftCardDeliveryIfDue({
        ownerDbConnection,
        owner,
        cardDoc,
        plainCode,
    });

    const sanitizedCard = cardDoc.toObject ? cardDoc.toObject() : { ...cardDoc };
    delete sanitizedCard.cardCodeHash;
    delete sanitizedCard.pinHash;

    return {
        card: sanitizedCard,
        plainCode,
        formattedCode: formatGiftCardCodeDisplay(plainCode),
    };
};

// GET /Owner/Marketing/GiftCardSettings/:ownerId/:businessId
const get_gift_card_settings = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_gift_cards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const { GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);

        const bizQuery = buildIdOrNumericQuery(businessId, "businessid");
        if (!bizQuery) return res.status(400).json({ message: "Valid business ID is required." });

        const businessDoc = await BusinessModel.findOne({ ...bizQuery, ownerid: owner.ownerid }).lean();
        if (!businessDoc) return res.status(404).json({ message: "Business not found." });

        const [setting, branches] = await Promise.all([
            GiftCardSettingModel.findOne({ ownerid: owner.ownerid, businessid: businessDoc.businessid }).lean(),
            BranchModel.find({ ownerid: owner.ownerid, businessid: businessDoc.businessid, status: true })
                .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .sort({ branchid: 1 })
                .lean(),
        ]);

        const currencyMap = new Map();
        for (const br of branches) {
            const curr = String(br?.currency || "USD").trim().toUpperCase();
            if (!curr) continue;
            if (!currencyMap.has(curr)) {
                currencyMap.set(curr, {
                    currencyid: br.currencyid ?? null,
                    currency: curr,
                    currencysymbol: br.currencysymbol || "$",
                    currencyposition: br.currencyposition || "left",
                    decimal: br.decimal ?? 2,
                    thousandseparator: br.thousandseparator || ",",
                    decimalseparator: br.decimalseparator || ".",
                });
            }
        }

        return res.status(200).json({
            setting: setting || buildDefaultGiftCardSetting(owner.ownerid, businessDoc),
            branches,
            hasMultipleCurrencies: hasMultipleGiftCardCurrencies(branches),
            availableCurrencies: Array.from(currencyMap.values()),
            currencyDetails: resolveCurrencyFromBranches(branches),
        });
    } catch (error) {
        console.error("Error fetching gift card settings:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// PUT /Owner/Marketing/GiftCardSettings/:ownerId/:businessId
const save_gift_card_settings = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const { GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);

        const bizQuery = buildIdOrNumericQuery(businessId, "businessid");
        if (!bizQuery) return res.status(400).json({ message: "Valid business ID is required." });

        const businessDoc = await BusinessModel.findOne({ ...bizQuery, ownerid: owner.ownerid }).lean();
        if (!businessDoc) return res.status(404).json({ message: "Business not found." });

        const existing = await GiftCardSettingModel.findOne({
            ownerid: owner.ownerid,
            businessid: businessDoc.businessid,
        });

        const permErr = await verifyManagerPermission(
            req,
            ownerDbConnection,
            existing ? "edit_gift_cards" : "add_gift_cards"
        );
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const body = req.body || {};
        const presetAmounts = Array.isArray(body.presetAmounts)
            ? body.presetAmounts.map(Number).filter((n) => Number.isFinite(n) && n > 0)
            : [25, 50, 100, 200];
        const minCustomAmount = Math.max(1, Number(body.minCustomAmount ?? 10));
        const maxCustomAmount = Math.max(minCustomAmount, Number(body.maxCustomAmount ?? 1000));
        const expiryDays = Math.max(0, Math.round(Number(body.expiryDays ?? 0)));

        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const ownerBranches = await BranchModel.find({ ownerid: owner.ownerid })
            .select(BRANCH_CURRENCY_PROJECTION)
            .lean();

        const rawCurrencyConfigs = Array.isArray(body.currencyConfigs) ? body.currencyConfigs : [];
        const currencyConfigs = [];
        const seenCurrencies = new Set();
        for (const entry of rawCurrencyConfigs) {
            const curr = String(entry?.currency || "").trim().toUpperCase();
            if (!curr || seenCurrencies.has(curr)) continue;
            seenCurrencies.add(curr);
            const currencyMeta = resolveCurrencyFromBranchList(ownerBranches, {
                businessId: businessDoc.businessid,
                currency: curr,
                source: entry,
            });
            const entryPresets = Array.isArray(entry.presetAmounts)
                ? [...new Set(entry.presetAmounts.map(Number).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
                : presetAmounts;
            const entryMin = Math.max(1, Number(entry.minCustomAmount ?? minCustomAmount));
            const entryMax = Math.max(entryMin, Number(entry.maxCustomAmount ?? maxCustomAmount));
            currencyConfigs.push({
                ...currencyMeta,
                presetAmounts: entryPresets.length > 0 ? entryPresets : presetAmounts,
                minCustomAmount: entryMin,
                maxCustomAmount: entryMax,
            });
        }

        const nowIso = new Date().toISOString();
        const payload = {
            ownerid: owner.ownerid,
            businessid: businessDoc.businessid,
            businessname: businessDoc.businessname || "",
            status: body.status !== undefined ? Boolean(body.status) : true,
            presetAmounts,
            allowCustomAmount: body.allowCustomAmount !== undefined ? Boolean(body.allowCustomAmount) : true,
            minCustomAmount,
            maxCustomAmount,
            expiryDays,
            currencyConfigs,
            updatedAt: nowIso,
        };

        let saved = null;
        if (existing) {
            existing.set(payload);
            saved = await existing.save();
        } else {
            const settingId = await getNextGiftCardSequence(GiftCardSettingModel, "settingId");
            saved = await GiftCardSettingModel.create({
                settingId,
                ...payload,
                createdAt: nowIso,
            });
        }

        return res.status(200).json({
            message: "Gift card settings saved successfully.",
            setting: saved,
        });
    } catch (error) {
        console.error("Error saving gift card settings:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// GET /Owner/Marketing/GetGiftCards/:ownerId
const get_gift_cards = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const {
            businessId = "all",
            branchId = "all",
            status = "all",
            search = "",
            page = 1,
            limit = 20,
        } = req.query;

        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_gift_cards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const { GiftCardModel } = getGiftCardModels(ownerDbConnection);

        const [branches, miscSetting] = await Promise.all([
            BranchModel.find({ ownerid: owner.ownerid })
                .select("branchid businessid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);

        const filter = { ownerid: owner.ownerid };
        if (businessId && businessId !== "all" && Number.isFinite(Number(businessId))) {
            filter.businessid = Number(businessId);
        }
        if (branchId && branchId !== "all" && Number.isFinite(Number(branchId))) {
            filter.issuedBranchId = Number(branchId);
        }
        if (status && status !== "all") {
            filter.status = String(status).trim().toLowerCase();
        }
        if (search && String(search).trim()) {
            const esc = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = new RegExp(esc, "i");
            filter.$and = filter.$and || [];
            filter.$and.push({
                $or: [
                    { maskedCode: re },
                    { cardNumberLast4: re },
                    { purchaserName: re },
                    { purchaserPhone: re },
                    { purchaserEmail: re },
                ],
            });
        }

        const safeLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 20));
        const requestedPage = Math.max(1, parseInt(page, 10) || 1);

        const [totalRecords, cards, summaryAgg, summaryByCurrAgg] = await Promise.all([
            GiftCardModel.countDocuments(filter),
            GiftCardModel.find(filter)
                .select("-cardCodeHash -pinHash -encryptedCardCode")
                .sort({ createdAt: -1, giftCardId: -1 })
                .skip((requestedPage - 1) * safeLimit)
                .limit(safeLimit)
                .lean(),
            GiftCardModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: null,
                        totalCards: { $sum: 1 },
                        totalIssuedValue: { $sum: "$initialAmount" },
                        totalRedeemedValue: { $sum: "$totalRedeemed" },
                        activeLiability: {
                            $sum: {
                                $cond: [{ $in: ["$status", ["active", "frozen"]] }, "$currentBalance", 0],
                            },
                        },
                        activeCount: {
                            $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] },
                        },
                    },
                },
            ]),
            GiftCardModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: { $toUpper: { $ifNull: ["$currency", ""] } },
                        totalCards: { $sum: 1 },
                        totalIssuedValue: { $sum: "$initialAmount" },
                        totalRedeemedValue: { $sum: "$totalRedeemed" },
                        activeLiability: {
                            $sum: {
                                $cond: [{ $in: ["$status", ["active", "frozen"]] }, "$currentBalance", 0],
                            },
                        },
                        activeCount: {
                            $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] },
                        },
                    },
                },
                { $sort: { _id: 1 } },
            ]),
        ]);

        const bizBranches = businessId && businessId !== "all" && Number.isFinite(Number(businessId))
            ? branches.filter((b) => Number(b.businessid) === Number(businessId))
            : branches;
        const scopedBranchPool = bizBranches.length > 0 ? bizBranches : branches;
        const branchMap = new Map(branches.map((br) => [Number(br.branchid), br.branchname || ""]));

        const resolveCurrByCode = (rawCode) => {
            const code = String(rawCode || "").trim().toUpperCase();
            if (!code) return resolveCurrencyFromBranches(scopedBranchPool);
            const matched = scopedBranchPool.find((b) => String(b.currency || "").trim().toUpperCase() === code)
                || branches.find((b) => String(b.currency || "").trim().toUpperCase() === code);
            return matched ? resolveCurrencyFromBranches([matched]) : resolveCurrencyFromBranches(scopedBranchPool);
        };

        const statsByCurrency = (summaryByCurrAgg || []).map((row) => ({
            currency: row._id || "",
            totalCards: row.totalCards || 0,
            activeCount: row.activeCount || 0,
            totalIssuedValue: roundMoney(row.totalIssuedValue || 0),
            totalRedeemedValue: roundMoney(row.totalRedeemedValue || 0),
            activeLiability: roundMoney(row.activeLiability || 0),
            currencyDetails: resolveCurrByCode(row._id),
        }));

        const effectiveCurrencyDetails = branchId !== "all" && Number.isFinite(Number(branchId))
            ? resolveCurrencyFromBranches(scopedBranchPool, Number(branchId))
            : (statsByCurrency.length === 1 && statsByCurrency[0].currency
                ? statsByCurrency[0].currencyDetails
                : resolveCurrencyFromBranches(scopedBranchPool));

        const { tz, dateFormat } = resolveMiscDateTimeFormats(miscSetting);
        const enrichedCards = cards.map((c) => ({
            ...c,
            issuedBranchName: c.issuedBranchId != null ? (branchMap.get(Number(c.issuedBranchId)) || "") : "",
            expiresAtFormatted: c.expiresAt ? moment.tz(c.expiresAt, tz).format(dateFormat) : "",
        }));

        const aggRow = summaryAgg[0] || {};
        const totalPages = Math.max(1, Math.ceil(totalRecords / safeLimit));

        return res.status(200).json({
            cards: enrichedCards,
            totalRecords,
            totalPages,
            stats: {
                totalCards: aggRow.totalCards || 0,
                activeCount: aggRow.activeCount || 0,
                totalIssuedValue: roundMoney(aggRow.totalIssuedValue || 0),
                totalRedeemedValue: roundMoney(aggRow.totalRedeemedValue || 0),
                activeLiability: roundMoney(aggRow.activeLiability || 0),
            },
            statsByCurrency,
            currencyDetails: effectiveCurrencyDetails,
        });
    } catch (error) {
        console.error("Error fetching gift cards:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// GET /Owner/Marketing/GetGiftCardDetails/:ownerId/:giftCardId
const get_gift_card_details = async (req, res) => {
    try {
        const { ownerId, giftCardId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_gift_cards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);

        const cardQuery = buildIdOrNumericQuery(giftCardId, "giftCardId");
        if (!cardQuery) return res.status(400).json({ message: "Valid gift card ID is required." });

        const card = await GiftCardModel.findOne({ ownerid: owner.ownerid, ...cardQuery })
            .select("-cardCodeHash -pinHash -encryptedCardCode")
            .lean();
        if (!card) return res.status(404).json({ message: "Gift card not found." });

        const [ledger, branches, miscSetting] = await Promise.all([
            GiftCardLedgerModel.find({ ownerid: owner.ownerid, giftCardId: card.giftCardId })
                .sort({ createdAt: -1, ledgerId: -1 })
                .lean(),
            BranchModel.find({ ownerid: owner.ownerid, businessid: card.businessid })
                .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);

        const branchMap = new Map(branches.map((b) => [Number(b.branchid), b.branchname || ""]));
        const { tz, dateFormat, dateTimeFormat } = resolveMiscDateTimeFormats(miscSetting);

        const formattedLedger = ledger.map((row) => ({
            ...row,
            branchname: row.branchid != null ? (branchMap.get(Number(row.branchid)) || "") : "",
            createdAtFormatted: row.createdAt ? moment.tz(row.createdAt, tz).format(dateTimeFormat) : "-",
        }));

        return res.status(200).json({
            giftCard: {
                ...card,
                issuedBranchName: card.issuedBranchId != null ? (branchMap.get(Number(card.issuedBranchId)) || "") : "",
                expiresAtFormatted: card.expiresAt ? moment.tz(card.expiresAt, tz).format(dateFormat) : "",
            },
            ledger: formattedLedger,
            currencyDetails: resolveCurrencyFromBranches(branches, card.issuedBranchId),
        });
    } catch (error) {
        console.error("Error fetching gift card details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// POST /Owner/Marketing/IssueGiftCard/:ownerId
const issue_gift_card = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "add_gift_cards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const body = req.body || {};
        const businessId = Number(body.businessId ?? body.businessid);
        if (!Number.isFinite(businessId)) {
            return res.status(400).json({ message: "Valid businessId is required." });
        }

        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const [branches, miscSetting] = await Promise.all([
            BranchModel.find({ ownerid: owner.ownerid, businessid: businessId }).lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);
        const branchId = body.branchId ?? body.issuedBranchId ?? branches[0]?.branchid ?? null;
        const curr = body.currency || resolveCurrencyFromBranches(branches, branchId).currency;
        const actor = resolveActorIdentity(req, owner);

        const issued = await createIssuedGiftCardRecord({
            ownerDbConnection,
            owner,
            businessId,
            branchId,
            currency: curr,
            amount: body.amount ?? body.initialAmount,
            purchaserCustomerId: body.purchaserCustomerId,
            purchaserName: body.purchaserName,
            purchaserEmail: body.purchaserEmail,
            purchaserPhone: body.purchaserPhone,
            paymentMethod: body.paymentMethod || "Cash",
            expiryDays: body.expiryDays,
            channel: "owner_panel",
            employeeId: actor.employeeId,
            employeeName: actor.employeeName,
            reason: body.reason,
        });

        if (issued.errorStatus) {
            return res.status(issued.errorStatus).json({ message: issued.errorMessage });
        }

        const { tz, dateFormat } = resolveMiscDateTimeFormats(miscSetting);
        return res.status(201).json({
            message: "Gift card issued successfully.",
            giftCard: {
                ...issued.card,
                expiresAtFormatted: issued.card?.expiresAt ? moment.tz(issued.card.expiresAt, tz).format(dateFormat) : "",
            },
            plainCode: issued.plainCode,
            formattedCode: issued.formattedCode,
        });
    } catch (error) {
        console.error("Error issuing gift card:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// PUT /Owner/Marketing/UpdateGiftCardStatus/:ownerId/:giftCardId
const update_gift_card_status = async (req, res) => {
    try {
        const { ownerId, giftCardId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "edit_gift_cards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
        const cardQuery = buildIdOrNumericQuery(giftCardId, "giftCardId");
        const card = cardQuery ? await GiftCardModel.findOne({ ownerid: owner.ownerid, ...cardQuery }) : null;
        if (!card) return res.status(404).json({ message: "Gift card not found." });

        const action = String(req.body?.action || req.body?.status || "").trim().toLowerCase();
        const reason = String(req.body?.reason || "").trim();

        let nextStatus = null;
        let ledgerType = "manual_adjust";
        if (action === "freeze" || action === "frozen") {
            if (card.status !== "active") {
                return res.status(400).json({ message: "Only active gift cards can be frozen." });
            }
            nextStatus = "frozen";
            ledgerType = "freeze";
        } else if (action === "unfreeze" || action === "active") {
            if (card.status !== "frozen") {
                return res.status(400).json({ message: "Only frozen gift cards can be unfrozen." });
            }
            nextStatus = roundMoney(card.currentBalance) > 0 ? "active" : "depleted";
            ledgerType = "unfreeze";
        } else if (action === "cancel" || action === "cancelled") {
            if (card.status === "cancelled") {
                return res.status(400).json({ message: "Gift card is already cancelled." });
            }
            nextStatus = "cancelled";
            ledgerType = "cancel";
        } else {
            return res.status(400).json({ message: "Invalid action. Use freeze, unfreeze, or cancel." });
        }

        const nowIso = new Date().toISOString();
        const prevBalance = roundMoney(card.currentBalance);
        card.status = nextStatus;
        card.updatedAt = nowIso;
        await card.save();

        const actor = resolveActorIdentity(req, owner);
        const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: card.issuedBranchId,
            businessId: card.businessid,
            currency: card.currency,
            source: card,
        });
        const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");
        await GiftCardLedgerModel.create({
            ledgerId,
            giftCardId: card.giftCardId,
            ownerid: card.ownerid,
            businessid: card.businessid,
            branchid: card.issuedBranchId ?? null,
            ...currencyMeta,
            transactionType: ledgerType,
            amount: 0,
            balanceBefore: prevBalance,
            balanceAfter: prevBalance,
            channel: "owner_panel",
            employeeId: actor.employeeId,
            employeeName: actor.employeeName,
            reason: reason || `Gift card status changed to ${nextStatus}`,
            createdAt: nowIso,
        });

        const sanitized = card.toObject ? card.toObject() : { ...card };
        delete sanitized.cardCodeHash;
        delete sanitized.pinHash;

        return res.status(200).json({
            message: `Gift card status updated to ${nextStatus}.`,
            giftCard: sanitized,
        });
    } catch (error) {
        console.error("Error updating gift card status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// POST /Owner/Home/CheckGiftCardBalance/:ownerId/:branchId (+ PublicPos & Employee variants)
const check_gift_card_balance_pos = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId ?? req.params.ownerid ?? req.body?.ownerId;
        const branchIdParam = req.params.branchId ?? req.params.branchid ?? req.body?.branchId;
        const ctx = await resolveOwnerContext(req, ownerIdParam, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { ownerDbConnection } = ctx;
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const branchQuery = buildIdOrNumericQuery(branchIdParam ?? req.user?.branchid, "branchid");
        const branchData = branchQuery ? await BranchModel.findOne(branchQuery).lean() : null;
        if (!branchData) return res.status(404).json({ message: "Branch not found." });

        const rawQrToken = req.body?.qrToken || req.body?.giftCardQrToken || "";
        const parsedQr = parseAndVerifyGiftCardQrPayload(rawQrToken);
        if (!parsedQr) {
            return res.status(400).json({
                valid: false,
                message: "Please scan a valid gift card QR code.",
            });
        }

        const { GiftCardSettingModel, GiftCardModel } = getGiftCardModels(ownerDbConnection);
        const [setting, card] = await Promise.all([
            GiftCardSettingModel.findOne({ businessid: Number(branchData.businessid) }).lean(),
            findGiftCardForRedemption(GiftCardModel, branchData.businessid, {
                qrToken: parsedQr.qrToken,
            }),
        ]);

        if (setting && setting.status === false) {
            return res.status(400).json({ valid: false, message: "Gift Cards are currently disabled for this business." });
        }

        if (!card) return res.status(404).json({ message: "Gift card not found." });

        const inactiveReason = resolveGiftCardInactiveReason(card);
        if (inactiveReason) {
            return res.status(400).json({
                valid: false,
                status: inactiveReason.status,
                message: inactiveReason.message,
            });
        }

        const branchCurrency = String(branchData.currency || "").toUpperCase();
        const cardCurrency = String(card.currency || "").toUpperCase();
        if (branchCurrency && cardCurrency && branchCurrency !== cardCurrency) {
            return res.status(400).json({
                valid: false,
                message: `Gift card currency (${cardCurrency}) does not match branch currency (${branchCurrency}).`,
            });
        }

        const qrCodeDataUrl = await buildGiftCardQrDataUrl(card.qrToken);

        return res.status(200).json({
            valid: card.status === "active" && roundMoney(card.currentBalance) > 0,
            giftCard: {
                giftCardId: card.giftCardId,
                maskedCode: card.maskedCode,
                cardNumberLast4: card.cardNumberLast4,
                qrToken: card.qrToken || "",
                qrCodeDataUrl,
                status: card.status,
                currency: card.currency || branchCurrency,
                currentBalance: roundMoney(card.currentBalance),
                initialAmount: roundMoney(card.initialAmount),
                expiresAt: card.expiresAt || null,
            },
            currencyDetails: resolveCurrencyFromBranches([branchData]),
        });
    } catch (error) {
        console.error("Error checking POS gift card balance:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_gift_card_settings,
    save_gift_card_settings,
    get_gift_cards,
    get_gift_card_details,
    issue_gift_card,
    update_gift_card_status,
    check_gift_card_balance_pos,
};
