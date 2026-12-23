"use strict";

const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const {
    roundMoney,
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getCashbackModels,
    getNextCashbackSequence,
    normalizeCurrencyCode,
    ensureWalletAccountCurrencyIndex,
    hasMultipleCashbackCurrencies,
    resolveEffectiveCashbackRule,
    findMatchingCashbackRule,
    reconcileRefundedWalletAccounts,
} = require("../../../utils/cashbackHelpers");
const {
    resolveCurrencyFromBranchList,
    BRANCH_CURRENCY_PROJECTION,
} = require("../../../utils/currencyMetaHelper");

const sanitizeCurrencyConfigs = (rawConfigs, rewardType = "percentage", branches = [], businessId = null) => {
    if (!Array.isArray(rawConfigs)) return [];
    const seen = new Set();
    const out = [];
    for (const item of rawConfigs) {
        const curr = normalizeCurrencyCode(item?.currency);
        if (!curr || seen.has(curr)) continue;
        seen.add(curr);
        const currencyMeta = resolveCurrencyFromBranchList(branches, {
            businessId,
            currency: curr,
            source: item,
        });
        out.push({
            ...currencyMeta,
            rewardValue: rewardType === "fixed" ? Math.max(0, Number(item?.rewardValue ?? 0)) : 0,
            maxCashbackPerOrder: rewardType === "fixed" ? 0 : Math.max(0, Number(item?.maxCashbackPerOrder ?? 0)),
            minOrderAmount: Math.max(0, Number(item?.minOrderAmount ?? 0)),
        });
    }
    return out;
};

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
        const isEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "cashback");
        if (!isEnabled) {
            return {
                errorStatus: 403,
                errorMessage: "Cashback & Wallet module is not enabled in your active subscription plan.",
                code: "MODULE_LOCKED",
            };
        }
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { adminDb, owner, ownerDbConnection };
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

// GET /Owner/Marketing/CashbackRules/:ownerId
const get_cashback_rules = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { businessId = "all" } = req.query;

        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);

        const filter = { ownerid: owner.ownerid };
        if (businessId && businessId !== "all" && Number.isFinite(Number(businessId))) {
            filter.businessid = Number(businessId);
        }

        const [rules, businesses, branches] = await Promise.all([
            CashbackRuleModel.find(filter).sort({ priority: -1, ruleId: -1 }).lean(),
            BusinessModel.find({ ownerid: owner.ownerid }).select("businessid businessname").lean(),
            BranchModel.find({ ownerid: owner.ownerid, status: true })
                .select("branchid businessid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
        ]);

        const bizMap = new Map(businesses.map((b) => [Number(b.businessid), b.businessname || ""]));
        const enrichedRules = rules.map((r) => ({
            ...r,
            businessname: bizMap.get(Number(r.businessid)) || "",
        }));

        const targetBranches =
            businessId && businessId !== "all" && Number.isFinite(Number(businessId))
                ? branches.filter((b) => Number(b.businessid) === Number(businessId))
                : branches;
        const { hasMultipleCurrencies, availableCurrencies } = hasMultipleCashbackCurrencies(targetBranches);

        return res.status(200).json({
            rules: enrichedRules,
            businesses,
            branches: targetBranches,
            hasMultipleCurrencies,
            availableCurrencies,
            currencyDetails: resolveCurrencyFromBranches(targetBranches.length > 0 ? targetBranches : branches),
        });
    } catch (error) {
        console.error("Error fetching cashback rules:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// POST /Owner/Marketing/CashbackRules/:ownerId
const create_cashback_rule = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "add_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const body = req.body || {};
        const businessId = Number(body.businessId ?? body.businessid);
        if (!Number.isFinite(businessId)) {
            return res.status(400).json({ message: "Valid businessId is required." });
        }

        const title = String(body.title || "").trim();
        if (!title) return res.status(400).json({ message: "Rule title is required." });

        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const branches = await BranchModel.find({ ownerid: owner.ownerid })
            .select(BRANCH_CURRENCY_PROJECTION)
            .lean();

        const rewardType = body.rewardType === "fixed" ? "fixed" : "percentage";
        const currencyConfigs = sanitizeCurrencyConfigs(body.currencyConfigs, rewardType, branches, businessId);
        let rewardValue = Number(body.rewardValue ?? 0);
        if (rewardType === "fixed" && currencyConfigs.length > 0 && (!Number.isFinite(rewardValue) || rewardValue <= 0)) {
            const firstPos = currencyConfigs.find((c) => c.rewardValue > 0);
            if (firstPos) rewardValue = firstPos.rewardValue;
        }
        if (!Number.isFinite(rewardValue) || rewardValue <= 0) {
            return res.status(400).json({ message: "Reward value must be greater than zero." });
        }
        if (rewardType === "percentage" && rewardValue > 100) {
            return res.status(400).json({ message: "Percentage cashback cannot exceed 100%." });
        }

        const level = body.level === "branch" ? "branch" : "business";
        const bizBranchIdSet = new Set(
            branches
                .filter((b) => Number(b.businessid) === businessId)
                .map((b) => Number(b.branchid))
                .filter(Number.isFinite)
        );
        const branchids = level === "branch" && Array.isArray(body.branchids)
            ? [...new Set(body.branchids.map(Number).filter((id) => Number.isFinite(id) && bizBranchIdSet.has(id)))]
            : [];

        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);
        const ruleId = await getNextCashbackSequence(CashbackRuleModel, "ruleId");
        const nowIso = new Date().toISOString();

        const created = await CashbackRuleModel.create({
            ruleId,
            ownerid: owner.ownerid,
            businessid: businessId,
            title,
            status: body.status !== undefined ? Boolean(body.status) : true,
            level,
            branchids,
            rewardType,
            rewardValue,
            maxCashbackPerOrder: rewardType === "fixed" ? 0 : Math.max(0, Number(body.maxCashbackPerOrder ?? 0)),
            minOrderAmount: Math.max(0, Number(body.minOrderAmount ?? 0)),
            currencyConfigs,
            firstOrderOnly: Boolean(body.firstOrderOnly),
            maxUsesPerCustomer: Math.max(0, Math.round(Number(body.maxUsesPerCustomer ?? 0))),
            validFromUtc: body.validFromUtc || null,
            validUntilUtc: body.validUntilUtc || null,
            happyHours: {
                enabled: Boolean(body.happyHours?.enabled),
                days: Array.isArray(body.happyHours?.days) ? body.happyHours.days.map(Number) : [],
                startTime: String(body.happyHours?.startTime || "00:00").trim(),
                endTime: String(body.happyHours?.endTime || "23:59").trim(),
            },
            cashbackExpiryDays: body.cashbackExpiryDays != null
                ? Math.max(0, Math.round(Number(body.cashbackExpiryDays)))
                : 90,
            priority: body.priority != null && Number.isFinite(Number(body.priority)) ? Number(body.priority) : 100,
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        return res.status(201).json({
            message: "Cashback rule created successfully.",
            rule: created,
        });
    } catch (error) {
        console.error("Error creating cashback rule:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// PUT /Owner/Marketing/CashbackRules/:ownerId (and /:ruleId)
const update_cashback_rule = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const rawRuleId = req.params.ruleId ?? req.body?.ruleId ?? req.body?._id ?? req.query?.ruleId;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "edit_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const ruleQuery = buildIdOrNumericQuery(rawRuleId, "ruleId");
        if (!ruleQuery) return res.status(400).json({ message: "Valid ruleId is required." });

        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);
        const rule = await CashbackRuleModel.findOne({ ownerid: owner.ownerid, ...ruleQuery });
        if (!rule) return res.status(404).json({ message: "Cashback rule not found." });

        const body = req.body || {};
        if (body.title !== undefined) {
            const cleanTitle = String(body.title || "").trim();
            if (!cleanTitle) return res.status(400).json({ message: "Rule title cannot be empty." });
            rule.title = cleanTitle;
        }
        if (body.status !== undefined) rule.status = Boolean(body.status);
        if (body.level !== undefined) rule.level = body.level === "branch" ? "branch" : "business";
        if (body.branchids !== undefined) {
            if (rule.level === "branch" && Array.isArray(body.branchids)) {
                const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
                const bizBranches = await BranchModel.find({
                    ownerid: owner.ownerid,
                    businessid: Number(rule.businessid),
                })
                    .select("branchid")
                    .lean();
                const bizBranchIdSet = new Set(bizBranches.map((b) => Number(b.branchid)).filter(Number.isFinite));
                rule.branchids = [...new Set(body.branchids.map(Number).filter((id) => Number.isFinite(id) && bizBranchIdSet.has(id)))];
            } else {
                rule.branchids = [];
            }
        }
        if (body.rewardType !== undefined) rule.rewardType = body.rewardType === "fixed" ? "fixed" : "percentage";
        if (body.currencyConfigs !== undefined) {
            const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
            const branches = await BranchModel.find({ ownerid: owner.ownerid })
                .select(BRANCH_CURRENCY_PROJECTION)
                .lean();
            rule.currencyConfigs = sanitizeCurrencyConfigs(body.currencyConfigs, rule.rewardType, branches, rule.businessid);
        }
        if (body.rewardValue !== undefined) {
            let val = Number(body.rewardValue);
            if (rule.rewardType === "fixed" && Array.isArray(rule.currencyConfigs) && rule.currencyConfigs.length > 0 && (!Number.isFinite(val) || val <= 0)) {
                const firstPos = rule.currencyConfigs.find((c) => c.rewardValue > 0);
                if (firstPos) val = firstPos.rewardValue;
            }
            if (!Number.isFinite(val) || val <= 0) return res.status(400).json({ message: "Reward value must be positive." });
            if (rule.rewardType === "percentage" && val > 100) {
                return res.status(400).json({ message: "Percentage cashback cannot exceed 100%." });
            }
            rule.rewardValue = val;
        }
        if (rule.rewardType === "fixed") {
            rule.maxCashbackPerOrder = 0;
            if (Array.isArray(rule.currencyConfigs) && rule.currencyConfigs.length > 0 && body.currencyConfigs === undefined) {
                rule.currencyConfigs = rule.currencyConfigs.map((cfg) => ({
                    ...(cfg?.toObject ? cfg.toObject() : cfg),
                    maxCashbackPerOrder: 0,
                }));
            }
        } else if (body.maxCashbackPerOrder !== undefined) {
            rule.maxCashbackPerOrder = Math.max(0, Number(body.maxCashbackPerOrder || 0));
        }
        if (body.minOrderAmount !== undefined) rule.minOrderAmount = Math.max(0, Number(body.minOrderAmount || 0));
        if (body.firstOrderOnly !== undefined) rule.firstOrderOnly = Boolean(body.firstOrderOnly);
        if (body.maxUsesPerCustomer !== undefined) rule.maxUsesPerCustomer = Math.max(0, Math.round(Number(body.maxUsesPerCustomer || 0)));
        if (body.validFromUtc !== undefined) rule.validFromUtc = body.validFromUtc || null;
        if (body.validUntilUtc !== undefined) rule.validUntilUtc = body.validUntilUtc || null;
        if (body.happyHours !== undefined) {
            rule.happyHours = {
                enabled: Boolean(body.happyHours?.enabled),
                days: Array.isArray(body.happyHours?.days) ? body.happyHours.days.map(Number) : [],
                startTime: String(body.happyHours?.startTime || "00:00").trim(),
                endTime: String(body.happyHours?.endTime || "23:59").trim(),
            };
        }
        if (body.cashbackExpiryDays !== undefined) rule.cashbackExpiryDays = Math.max(0, Math.round(Number(body.cashbackExpiryDays || 0)));
        if (body.priority !== undefined && Number.isFinite(Number(body.priority))) rule.priority = Number(body.priority);

        rule.updatedAt = new Date().toISOString();
        await rule.save();

        return res.status(200).json({
            message: "Cashback rule updated successfully.",
            rule,
        });
    } catch (error) {
        console.error("Error updating cashback rule:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// DELETE /Owner/Marketing/CashbackRules/:ownerId (and /:ruleId)
const delete_cashback_rule = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const rawRuleId = req.params.ruleId ?? req.query?.ruleId ?? req.body?.ruleId ?? req.body?._id;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "edit_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const ruleQuery = buildIdOrNumericQuery(rawRuleId, "ruleId");
        if (!ruleQuery) return res.status(400).json({ message: "Valid ruleId is required." });

        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);
        const deleted = await CashbackRuleModel.findOneAndDelete({ ownerid: owner.ownerid, ...ruleQuery }).lean();
        if (!deleted) return res.status(404).json({ message: "Cashback rule not found." });

        return res.status(200).json({
            message: "Cashback rule deleted successfully.",
            deletedRuleId: deleted.ruleId,
        });
    } catch (error) {
        console.error("Error deleting cashback rule:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// GET /Owner/Marketing/GetWalletAccounts/:ownerId
const get_wallet_accounts = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { businessId = "all", currency = "all", search = "", page = 1, limit = 20 } = req.query;

        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const { CustomerWalletAccountModel } = getCashbackModels(ownerDbConnection);
        await ensureWalletAccountCurrencyIndex(CustomerWalletAccountModel);

        const [businesses, branches] = await Promise.all([
            BusinessModel.find({ ownerid: owner.ownerid }).select("businessid businessname").lean(),
            BranchModel.find({ ownerid: owner.ownerid, status: true })
                .select("branchid businessid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
        ]);

        const bizMap = new Map(businesses.map((b) => [Number(b.businessid), b.businessname || ""]));
        const bizBranches = businessId && businessId !== "all" && Number.isFinite(Number(businessId))
            ? branches.filter((b) => Number(b.businessid) === Number(businessId))
            : branches;
        const { hasMultipleCurrencies, availableCurrencies } = hasMultipleCashbackCurrencies(bizBranches);
        const scopedBranchPool = bizBranches.length > 0 ? bizBranches : branches;
        const defaultCurrencyDetails = resolveCurrencyFromBranches(scopedBranchPool);

        const filter = { ownerid: owner.ownerid };
        if (businessId && businessId !== "all" && Number.isFinite(Number(businessId))) {
            filter.businessid = Number(businessId);
        }
        await reconcileRefundedWalletAccounts(ownerDbConnection, filter).catch(() => { });
        const rawCurrFilter = normalizeCurrencyCode(currency);
        const currFilter =
            rawCurrFilter === "DEFAULT" || (!rawCurrFilter && availableCurrencies.length > 0)
                ? normalizeCurrencyCode(availableCurrencies[0]?.currency)
                : rawCurrFilter;
        if (currFilter && currFilter !== "ALL") {
            filter.currency = currFilter;
        }
        if (search && String(search).trim()) {
            const esc = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = new RegExp(esc, "i");
            filter.$or = [{ customername: re }, { customerphone: re }];
        }

        const safeLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 20));
        const requestedPage = Math.max(1, parseInt(page, 10) || 1);

        const [totalRecords, accounts, summaryAgg, summaryByCurrAgg] = await Promise.all([
            CustomerWalletAccountModel.countDocuments(filter),
            CustomerWalletAccountModel.find(filter)
                .sort({ availableBalance: -1, lastActivityAt: -1 })
                .skip((requestedPage - 1) * safeLimit)
                .limit(safeLimit)
                .lean(),
            CustomerWalletAccountModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: null,
                        totalAccounts: { $sum: 1 },
                        totalLiabilityBalance: { $sum: "$availableBalance" },
                        totalCashbackEarned: { $sum: "$lifetimeCashbackEarned" },
                        totalRedeemed: { $sum: "$lifetimeRedeemed" },
                        totalExpired: { $sum: "$lifetimeExpired" },
                    },
                },
            ]),
            CustomerWalletAccountModel.aggregate([
                { $match: filter },
                {
                    $group: {
                        _id: { $toUpper: { $ifNull: ["$currency", ""] } },
                        totalAccounts: { $sum: 1 },
                        totalLiabilityBalance: { $sum: "$availableBalance" },
                        totalCashbackEarned: { $sum: "$lifetimeCashbackEarned" },
                        totalRedeemed: { $sum: "$lifetimeRedeemed" },
                        totalExpired: { $sum: "$lifetimeExpired" },
                    },
                },
                { $sort: { _id: 1 } },
            ]),
        ]);

        const resolveCurrencyByCode = (rawCode) => {
            const code = normalizeCurrencyCode(rawCode);
            if (!code) return defaultCurrencyDetails;
            const matched = scopedBranchPool.find((b) => normalizeCurrencyCode(b.currency) === code)
                || branches.find((b) => normalizeCurrencyCode(b.currency) === code);
            return matched ? resolveCurrencyFromBranches([matched]) : defaultCurrencyDetails;
        };

        const resolveAccountCurrencyDetails = (acct) => {
            const accCurr = normalizeCurrencyCode(acct?.currency);
            const sameBiz = branches.filter((b) => Number(b.businessid) === Number(acct?.businessid));
            if (accCurr) {
                const matched = sameBiz.find((b) => normalizeCurrencyCode(b.currency) === accCurr)
                    || branches.find((b) => normalizeCurrencyCode(b.currency) === accCurr);
                if (matched) return resolveCurrencyFromBranches([matched]);
            }
            return resolveCurrencyFromBranches(sameBiz.length > 0 ? sameBiz : branches);
        };

        const statsByCurrency = (summaryByCurrAgg || []).map((row) => ({
            currency: row._id || "",
            totalAccounts: row.totalAccounts || 0,
            totalLiabilityBalance: roundMoney(row.totalLiabilityBalance || 0),
            totalCashbackEarned: roundMoney(row.totalCashbackEarned || 0),
            totalRedeemed: roundMoney(row.totalRedeemed || 0),
            totalExpired: roundMoney(row.totalExpired || 0),
            currencyDetails: resolveCurrencyByCode(row._id),
        }));

        const effectiveCurrencyDetails = currFilter && currFilter !== "ALL"
            ? resolveCurrencyByCode(currFilter)
            : (statsByCurrency.length === 1 && statsByCurrency[0].currency
                ? statsByCurrency[0].currencyDetails
                : defaultCurrencyDetails);

        const agg = summaryAgg[0] || {};
        const totalPages = Math.max(1, Math.ceil(totalRecords / safeLimit));

        return res.status(200).json({
            accounts: accounts.map((a) => ({
                ...a,
                businessname: bizMap.get(Number(a.businessid)) || "",
                currencyDetails: resolveAccountCurrencyDetails(a),
            })),
            totalRecords,
            totalPages,
            currentPage: Math.min(requestedPage, totalPages),
            pageSize: safeLimit,
            stats: {
                totalAccounts: agg.totalAccounts || 0,
                totalLiabilityBalance: roundMoney(agg.totalLiabilityBalance || 0),
                totalCashbackEarned: roundMoney(agg.totalCashbackEarned || 0),
                totalRedeemed: roundMoney(agg.totalRedeemed || 0),
                totalExpired: roundMoney(agg.totalExpired || 0),
            },
            statsByCurrency,
            businesses,
            branches: businessId && businessId !== "all" && Number.isFinite(Number(businessId)) ? bizBranches : branches,
            hasMultipleCurrencies,
            availableCurrencies,
            currencyDetails: effectiveCurrencyDetails,
        });
    } catch (error) {
        console.error("Error fetching wallet accounts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// GET /Owner/Marketing/GetWalletLedger/:ownerId/:customerId
const get_wallet_ledger = async (req, res) => {
    try {
        const { ownerId, customerId } = req.params;
        const { businessId, phone, page = 1, limit = 25 } = req.query;

        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, ...(ctx.code ? { code: ctx.code } : {}) });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_cashback");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);

        const bizFilter = businessId && businessId !== "all" && Number.isFinite(Number(businessId))
            ? { businessid: Number(businessId) }
            : {};

        await reconcileRefundedWalletAccounts(ownerDbConnection, { ownerid: owner.ownerid, ...bizFilter }).catch(() => { });

        let account = null;
        if (/^[0-9a-fA-F]{24}$/.test(String(customerId || "").trim())) {
            account = await CustomerWalletAccountModel.findOne({ ownerid: owner.ownerid, _id: customerId, ...bizFilter }).lean();
        } else if (Number.isFinite(Number(customerId))) {
            account = await CustomerWalletAccountModel.findOne({
                ownerid: owner.ownerid,
                ...bizFilter,
                $or: [{ accountId: Number(customerId) }, { customerid: Number(customerId) }],
            }).lean();
        }
        if (!account && (phone || customerId)) {
            const digits = normalizePhoneDigits(phone || customerId);
            if (digits.length >= 6) {
                const pq = buildPhoneLookupQuery(digits, "customerphone");
                account = await CustomerWalletAccountModel.findOne({ ownerid: owner.ownerid, ...bizFilter, ...(pq || {}) }).lean();
            }
        }
        if (!account) {
            return res.status(404).json({ message: "Customer wallet account not found." });
        }

        const ledgerFilter = { ownerid: owner.ownerid, accountId: account.accountId };
        const safeLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 25));
        const requestedPage = Math.max(1, parseInt(page, 10) || 1);

        const [totalRecords, entries, miscSetting, branches] = await Promise.all([
            WalletLedgerModel.countDocuments(ledgerFilter),
            WalletLedgerModel.find(ledgerFilter)
                .sort({ createdAt: -1, ledgerId: -1 })
                .skip((requestedPage - 1) * safeLimit)
                .limit(safeLimit)
                .lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.find({ ownerid: owner.ownerid, businessid: account.businessid })
                .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
        ]);

        const branchMap = new Map(branches.map((b) => [Number(b.branchid), b.branchname || ""]));
        const accCurr = normalizeCurrencyCode(account.currency);
        const currMatchingBranches = accCurr
            ? branches.filter((b) => normalizeCurrencyCode(b.currency) === accCurr)
            : branches;
        const resolvedAccCurrencyDetails = resolveCurrencyFromBranches(
            currMatchingBranches.length > 0 ? currMatchingBranches : branches
        );
        const rawTz = String(miscSetting?.timeZone || "UTC").trim();
        const tz = moment.tz.zone(rawTz) ? rawTz : "UTC";
        const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
        const fmt = `${dateFormat} ${miscSetting?.timeFormat || "hh:mm A"}`;

        const totalPages = Math.max(1, Math.ceil(totalRecords / safeLimit));

        return res.status(200).json({
            account,
            ledger: entries.map((e) => ({
                ...e,
                branchname: e.branchid != null ? (branchMap.get(Number(e.branchid)) || "") : "",
                createdAtFormatted: e.createdAt ? moment.tz(e.createdAt, tz).format(fmt) : "-",
                expiresAtFormatted: e.expiresAt ? moment.tz(e.expiresAt, tz).format(dateFormat) : "",
            })),
            totalRecords,
            totalPages,
            currentPage: Math.min(requestedPage, totalPages),
            pageSize: safeLimit,
            currencyDetails: resolvedAccCurrencyDetails,
        });
    } catch (error) {
        console.error("Error fetching wallet ledger:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// GET /Owner/Home/LookupCustomerWallet/:ownerId/:branchId?phone=... (+ PublicPos & Employee variants)
const lookup_customer_wallet_pos = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId ?? req.params.ownerid ?? req.query?.ownerId;
        const branchIdParam = req.params.branchId ?? req.params.branchid ?? req.query?.branchId;
        const ctx = await resolveOwnerContext(req, ownerIdParam, true);
        if (ctx.errorStatus) {
            if (ctx.code === "MODULE_LOCKED") {
                return res.status(200).json({
                    enabled: false,
                    availableBalance: 0,
                    account: null,
                    matchingRule: null,
                });
            }
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const { owner, ownerDbConnection } = ctx;
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

        const branchQuery = buildIdOrNumericQuery(branchIdParam ?? req.user?.branchid, "branchid");
        const branchData = branchQuery ? await BranchModel.findOne(branchQuery).lean() : null;
        if (!branchData) return res.status(404).json({ message: "Branch not found." });

        const { CustomerWalletAccountModel } = getCashbackModels(ownerDbConnection);
        await ensureWalletAccountCurrencyIndex(CustomerWalletAccountModel);
        const branchCurrency = normalizeCurrencyCode(branchData.currency);
        const rawPhone = String(req.query?.phone || req.body?.phone || "").trim();
        const digits = normalizePhoneDigits(rawPhone);
        const customerIdParam = req.query?.customerId ?? req.query?.customerid ?? null;

        const findBranchCurrencyAccount = async (identityFilter) => {
            if (!branchCurrency) {
                return await CustomerWalletAccountModel.findOne({
                    businessid: Number(branchData.businessid),
                    ...identityFilter,
                }).lean();
            }
            const exact = await CustomerWalletAccountModel.findOne({
                businessid: Number(branchData.businessid),
                ...identityFilter,
                currency: branchCurrency,
            }).lean();
            if (exact) return exact;
            return await CustomerWalletAccountModel.findOne({
                businessid: Number(branchData.businessid),
                ...identityFilter,
                $or: [{ currency: "" }, { currency: null }, { currency: { $exists: false } }],
            }).lean();
        };

        let account = null;
        if (digits.length >= 6) {
            const pq = buildPhoneLookupQuery(digits, "customerphone");
            account = await findBranchCurrencyAccount(pq || { customerphone: digits });
        } else if (customerIdParam != null && Number.isFinite(Number(customerIdParam))) {
            account = await findBranchCurrencyAccount({ customerid: Number(customerIdParam) });
        }

        const [miscSetting, branchHours] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).select("timeZone").lean().catch(() => null),
            BranchHoursModel.findOne({ branchid: Number(branchData.branchid) }).select("timezone").lean().catch(() => null),
        ]);
        const timeZone = miscSetting?.timeZone || branchHours?.timezone || "UTC";

        const matchingRule = await findMatchingCashbackRule({
            ownerDbConnection,
            ownerId: owner.ownerid,
            businessId: branchData.businessid,
            branchId: branchData.branchid,
            currency: branchCurrency,
            orderAmount: Number(req.query?.orderAmount || 0),
            qualifyingOrdersCount: account?.qualifyingOrdersCount || 0,
            customerphone: digits,
            nowDate: new Date(),
            timeZone,
        });

        const effectiveRule = matchingRule
            ? resolveEffectiveCashbackRule(matchingRule, branchCurrency)
            : null;

        return res.status(200).json({
            enabled: true,
            redeemAllowed: false,
            availableBalance: roundMoney(account?.availableBalance || 0),
            account: account || null,
            matchingRule: effectiveRule
                ? {
                    ruleId: effectiveRule.ruleId,
                    title: effectiveRule.title,
                    rewardType: effectiveRule.rewardType,
                    rewardValue: effectiveRule.rewardValue,
                    maxCashbackPerOrder: effectiveRule.maxCashbackPerOrder,
                    minOrderAmount: effectiveRule.minOrderAmount,
                }
                : null,
            currencyDetails: resolveCurrencyFromBranches([branchData]),
        });
    } catch (error) {
        console.error("Error in lookup_customer_wallet_pos:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_cashback_rules,
    create_cashback_rule,
    update_cashback_rule,
    delete_cashback_rule,
    get_wallet_accounts,
    get_wallet_ledger,
    lookup_customer_wallet_pos,
};
