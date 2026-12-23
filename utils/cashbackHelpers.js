"use strict";

const moment = require("moment-timezone");
const CashbackRuleSchema = require("../models/Owner/Marketing/cashback-rule-model");
const CustomerWalletAccountSchema = require("../models/Owner/Marketing/customer-wallet-account-model");
const WalletLedgerSchema = require("../models/Owner/Marketing/wallet-ledger-model");
const OwnerCustomerSchema = require("../models/Owner/Main/customer-model");
const { getNextModelSequence } = require("./atomicCounterHelper");
const {
    hasCompleteCurrencyMeta,
    resolveTenantCurrencyMeta,
} = require("./currencyMetaHelper");

const roundMoney = (num, decimals = 2) => {
    const val = Number(num);
    if (!Number.isFinite(val)) return 0;
    const dec = Number.isFinite(Number(decimals)) ? Math.max(0, Math.min(4, Number(decimals))) : 2;
    const factor = 10 ** dec;
    return Math.round((val + Number.EPSILON) * factor) / factor;
};

const normalizePhoneDigits = (rawPhone) => String(rawPhone || "").replace(/\D/g, "");

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildPhoneLookupQuery = (rawPhone, fieldName = "phone") => {
    const clean = String(rawPhone || "").trim();
    const digits = normalizePhoneDigits(clean);
    const orClauses = [];
    if (clean) {
        orClauses.push({ [fieldName]: clean });
    }
    if (digits) {
        orClauses.push({ [fieldName]: digits });
        if (digits.length >= 7) {
            const tail = digits.slice(-10);
            orClauses.push({ [fieldName]: { $regex: `${escapeRegex(tail)}$` } });
        }
    }
    if (orClauses.length === 0) return null;
    return orClauses.length === 1 ? orClauses[0] : { $or: orClauses };
};

const getCashbackModels = (ownerDbConnection) => {
    if (!ownerDbConnection || typeof ownerDbConnection.model !== "function") {
        throw new Error("Valid ownerDbConnection is required for cashback & wallet models");
    }
    const CashbackRuleModel =
        ownerDbConnection.models.CashbackRule ||
        ownerDbConnection.model("CashbackRule", CashbackRuleSchema);
    const CustomerWalletAccountModel =
        ownerDbConnection.models.CustomerWalletAccount ||
        ownerDbConnection.model("CustomerWalletAccount", CustomerWalletAccountSchema);
    const WalletLedgerModel =
        ownerDbConnection.models.WalletLedger ||
        ownerDbConnection.model("WalletLedger", WalletLedgerSchema);
    return {
        CashbackRuleModel,
        CustomerWalletAccountModel,
        WalletLedgerModel,
    };
};

const getOwnerCustomerModel = (ownerDbConnection) =>
    ownerDbConnection.models.OwnerCustomer ||
    ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

const getNextCashbackSequence = async (Model, idField) =>
    getNextModelSequence(Model, idField, { keyPrefix: "cashback" });

const normalizeChannelName = (rawChannel) => {
    const val = String(rawChannel || "").trim().toLowerCase();
    if (!val) return "";
    if (val === "web" || val === "website") return "website";
    if (val === "userapp" || val === "user_app" || val === "app") return "user_app";
    if (val === "pos" || val === "owner_pos" || val === "public_pos" || val === "owner" || val === "manager" || val === "admin") {
        return "pos";
    }
    if (val === "employee" || val === "employeeapp" || val === "employee_app" || val === "cashier" || val === "waiter") {
        return "employee_app";
    }
    return val;
};

const normalizeCurrencyCode = (raw) => String(raw || "").trim().toUpperCase();

const walletIndexSyncedModels = new WeakSet();

const ensureWalletAccountCurrencyIndex = async (CustomerWalletAccountModel) => {
    if (!CustomerWalletAccountModel || walletIndexSyncedModels.has(CustomerWalletAccountModel)) {
        return;
    }
    try {
        const indexes = await CustomerWalletAccountModel.collection.indexes().catch(() => []);
        const legacyIdx = indexes.find(
            (idx) =>
                idx?.name === "businessid_1_customerphone_1" ||
                (idx?.key &&
                    idx.key.businessid === 1 &&
                    idx.key.customerphone === 1 &&
                    idx.key.currency === undefined &&
                    Object.keys(idx.key).length === 2)
        );
        if (legacyIdx?.name) {
            await CustomerWalletAccountModel.collection.dropIndex(legacyIdx.name).catch(() => { });
        }
        await CustomerWalletAccountModel.collection
            .createIndex({ businessid: 1, customerphone: 1, currency: 1 }, { unique: true })
            .catch(() => { });
        walletIndexSyncedModels.add(CustomerWalletAccountModel);
    } catch {
        // Non-fatal: avoids blocking checkout if index introspection lacks permission
    }
};

const hasMultipleCashbackCurrencies = (branches = []) => {
    const currencyMap = new Map();
    for (const br of Array.isArray(branches) ? branches : []) {
        const code = normalizeCurrencyCode(br?.currency);
        if (!code) continue;
        if (!currencyMap.has(code)) {
            currencyMap.set(code, {
                currencyid: br?.currencyid ?? null,
                currency: code,
                currencysymbol: br?.currencysymbol || "",
                currencyposition: br?.currencyposition || "left",
                decimal: br?.decimal ?? 2,
                thousandseparator: br?.thousandseparator || ",",
                decimalseparator: br?.decimalseparator || ".",
            });
        }
    }
    const availableCurrencies = Array.from(currencyMap.values());
    return {
        hasMultipleCurrencies: availableCurrencies.length > 1,
        availableCurrencies,
    };
};

const resolveEffectiveCashbackRule = (rule, currency = "") => {
    if (!rule) return rule;
    const normCurr = normalizeCurrencyCode(currency);
    const configs = Array.isArray(rule.currencyConfigs) ? rule.currencyConfigs : [];
    const matched = normCurr
        ? configs.find((c) => normalizeCurrencyCode(c?.currency) === normCurr)
        : null;
    if (!matched) {
        return rule.rewardType === "fixed"
            ? { ...rule, maxCashbackPerOrder: 0 }
            : rule;
    }
    return {
        ...rule,
        ...(rule.rewardType === "fixed"
            ? { rewardValue: Number(matched.rewardValue ?? rule.rewardValue ?? 0) }
            : {}),
        maxCashbackPerOrder: rule.rewardType === "fixed"
            ? 0
            : Number(matched.maxCashbackPerOrder ?? rule.maxCashbackPerOrder ?? 0),
        minOrderAmount: Number(matched.minOrderAmount ?? rule.minOrderAmount ?? 0),
    };
};

/**
 * Mirrors CustomerWalletAccount.availableBalance onto OwnerCustomer.walletBalance
 * so Customer 360, POS guest insight strip, and EmployeeApp stay in sync.
 */
const syncOwnerCustomerWalletBalance = async ({
    ownerDbConnection,
    customerid = null,
    customerphone = "",
    availableBalance = 0,
    session = null,
}) => {
    if (!ownerDbConnection) return null;
    const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
    const safeBalance = Math.max(0, roundMoney(availableBalance));
    const nowIso = new Date().toISOString();

    const numericCustId = Number(customerid);
    if (Number.isFinite(numericCustId) && numericCustId > 0) {
        const updated = await OwnerCustomerModel.findOneAndUpdate(
            { customerid: numericCustId },
            { $set: { walletBalance: safeBalance, updatedAt: nowIso } },
            { new: true, ...(session ? { session } : {}) }
        ).lean();
        if (updated) return updated;
    }

    const phoneQuery = buildPhoneLookupQuery(customerphone, "phone");
    if (!phoneQuery) return null;
    return await OwnerCustomerModel.findOneAndUpdate(
        phoneQuery,
        { $set: { walletBalance: safeBalance, updatedAt: nowIso } },
        { new: true, ...(session ? { session } : {}) }
    ).lean();
};

/**
 * Finds or creates a tenant-scoped CustomerWalletAccount keyed by `(businessid, normalizedPhone)`.
 */
const getOrCreateWalletAccount = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    customerid = null,
    customername = "",
    customerphone = "",
    currency = "",
}) => {
    const bizNum = Number(businessId);
    const ownerNum = Number(ownerId);
    if (!ownerDbConnection || !Number.isFinite(bizNum) || !Number.isFinite(ownerNum)) {
        throw new Error("ownerDbConnection, ownerId, and businessId are required");
    }

    const { CustomerWalletAccountModel } = getCashbackModels(ownerDbConnection);
    await ensureWalletAccountCurrencyIndex(CustomerWalletAccountModel);
    const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
    const normCurr = normalizeCurrencyCode(currency);

    let normalizedPhone = normalizePhoneDigits(customerphone);
    let resolvedCustId = customerid != null && Number.isFinite(Number(customerid)) ? Number(customerid) : null;
    let resolvedName = String(customername || "").trim();

    if (!normalizedPhone && resolvedCustId) {
        const ownerCust = await OwnerCustomerModel.findOne({ customerid: resolvedCustId }).lean();
        if (ownerCust) {
            normalizedPhone = normalizePhoneDigits(ownerCust.phone);
            resolvedName = resolvedName || `${ownerCust.customerfirstname || ""} ${ownerCust.customerlastname || ""}`.trim();
        }
    } else if (normalizedPhone && (!resolvedCustId || !resolvedName)) {
        const phoneQuery = buildPhoneLookupQuery(normalizedPhone, "phone");
        const ownerCust = phoneQuery ? await OwnerCustomerModel.findOne(phoneQuery).lean() : null;
        if (ownerCust) {
            resolvedCustId = resolvedCustId || ownerCust.customerid || null;
            resolvedName = resolvedName || `${ownerCust.customerfirstname || ""} ${ownerCust.customerlastname || ""}`.trim();
        }
    }

    if (!normalizedPhone) {
        return null;
    }

    let existing;
    if (normCurr) {
        existing = await CustomerWalletAccountModel.findOne({
            businessid: bizNum,
            customerphone: normalizedPhone,
            currency: normCurr,
        });
        if (!existing) {
            // Migrate legacy blank-currency single wallet on first multi-currency touch
            existing = await CustomerWalletAccountModel.findOne({
                businessid: bizNum,
                customerphone: normalizedPhone,
                $or: [{ currency: "" }, { currency: null }, { currency: { $exists: false } }],
            });
        }
    } else {
        existing = await CustomerWalletAccountModel.findOne({
            businessid: bizNum,
            customerphone: normalizedPhone,
        }).sort({ availableBalance: -1, updatedAt: -1 });
    }

    const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        businessId: bizNum,
        currency: normCurr,
    });

    if (existing) {
        let dirty = false;
        if (!existing.customerid && resolvedCustId) {
            existing.customerid = resolvedCustId;
            dirty = true;
        }
        if (!existing.customername && resolvedName) {
            existing.customername = resolvedName;
            dirty = true;
        }
        if ((!existing.currency || !hasCompleteCurrencyMeta(existing)) && (existing.currency || currencyMeta.currency)) {
            const targetMeta = existing.currency
                ? await resolveTenantCurrencyMeta(ownerDbConnection, {
                    businessId: bizNum,
                    currency: existing.currency,
                    source: existing,
                })
                : currencyMeta;
            Object.assign(existing, targetMeta);
            dirty = true;
        }
        if (dirty) {
            existing.updatedAt = new Date().toISOString();
            await existing.save();
        }
        return existing.toObject();
    }

    const nowIso = new Date().toISOString();
    const accountId = await getNextCashbackSequence(CustomerWalletAccountModel, "accountId");
    try {
        const created = await CustomerWalletAccountModel.create({
            accountId,
            ownerid: ownerNum,
            businessid: bizNum,
            customerid: resolvedCustId,
            customername: resolvedName,
            customerphone: normalizedPhone,
            ...currencyMeta,
            availableBalance: 0,
            lifetimeCashbackEarned: 0,
            lifetimeRedeemed: 0,
            lifetimeExpired: 0,
            qualifyingOrdersCount: 0,
            lastActivityAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
        });
        return created.toObject();
    } catch (err) {
        if (err && err.code === 11000) {
            return await CustomerWalletAccountModel.findOne({
                businessid: bizNum,
                customerphone: normalizedPhone,
                ...(normCurr ? { currency: normCurr } : {}),
            }).lean();
        }
        throw err;
    }
};

const computeCashbackExpiresAtIso = (cashbackExpiryDays, baseDate = new Date()) => {
    const days = Number(cashbackExpiryDays || 0);
    if (!Number.isFinite(days) || days <= 0) return null;
    const baseMs = baseDate instanceof Date ? baseDate.getTime() : new Date(baseDate).getTime();
    const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
    return new Date(safeMs + Math.round(days) * 24 * 60 * 60 * 1000).toISOString();
};

const isHappyHoursActive = (happyHours, nowDate = new Date(), timeZone = "UTC") => {
    if (!happyHours || !happyHours.enabled) return true;
    const m = moment(nowDate).tz(timeZone || "UTC");
    const dayOfWeek = m.day(); // 0-6
    const allowedDays = Array.isArray(happyHours.days) ? happyHours.days.map(Number) : [];
    if (allowedDays.length > 0 && !allowedDays.includes(dayOfWeek)) {
        return false;
    }
    const hhmm = m.format("HH:mm");
    const start = String(happyHours.startTime || "00:00").trim();
    const end = String(happyHours.endTime || "23:59").trim();
    if (start <= end) {
        return hhmm >= start && hhmm <= end;
    }
    // Handles overnight window (e.g. 22:00 to 02:00)
    return hhmm >= start || hhmm <= end;
};

const isRuleActiveInSchedule = (rule, nowDate = new Date(), timeZone = "UTC") => {
    if (!rule) return false;
    const tz = timeZone || "UTC";
    const nowMs = nowDate instanceof Date ? nowDate.getTime() : new Date(nowDate).getTime();

    if (rule.validFromUtc) {
        const rawFrom = String(rule.validFromUtc).trim();
        const fromMs = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom)
            ? moment.tz(rawFrom, "YYYY-MM-DD", tz).startOf("day").valueOf()
            : new Date(rawFrom).getTime();
        if (Number.isFinite(fromMs) && nowMs < fromMs) return false;
    }

    if (rule.validUntilUtc) {
        const rawUntil = String(rule.validUntilUtc).trim();
        const untilMs = /^\d{4}-\d{2}-\d{2}$/.test(rawUntil)
            ? moment.tz(rawUntil, "YYYY-MM-DD", tz).endOf("day").valueOf()
            : new Date(rawUntil).getTime();
        if (Number.isFinite(untilMs) && nowMs > untilMs) return false;
    }

    return isHappyHoursActive(rule.happyHours, nowDate, tz);
};

/**
 * Evaluates all active CashbackRules for a business sorted by descending `priority`,
 * returning the highest-priority rule matching branch, schedule,
 * minimum spend, and usage caps.
 */
const findMatchingCashbackRule = async ({
    ownerDbConnection,
    ownerId = null,
    businessId,
    branchId = null,
    currency = "",
    orderAmount = 0,
    qualifyingOrdersCount = 0,
    customerphone = "",
    nowDate = new Date(),
    timeZone = "UTC",
}) => {
    const bizNum = Number(businessId);
    if (!ownerDbConnection || !Number.isFinite(bizNum)) return null;

    const { CashbackRuleModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const query = { businessid: bizNum, status: true };
    if (ownerId != null && Number.isFinite(Number(ownerId))) {
        query.ownerid = Number(ownerId);
    }

    const rules = await CashbackRuleModel.find(query).sort({ priority: -1, ruleId: 1 }).lean();
    if (!rules || rules.length === 0) return null;

    const normPhone = normalizePhoneDigits(customerphone);
    const safeCashOnline = Math.max(0, Number(orderAmount || 0));

    for (const rule of rules) {
        if (branchId != null && Number.isFinite(Number(branchId)) && rule.level === "branch") {
            const allowedBranches = Array.isArray(rule.branchids) ? rule.branchids.map(Number) : [];
            if (!allowedBranches.includes(Number(branchId))) continue;
        }

        if (!isRuleActiveInSchedule(rule, nowDate, timeZone)) continue;

        const effectiveRule = resolveEffectiveCashbackRule(rule, currency);

        if (safeCashOnline < Number(effectiveRule.minOrderAmount || 0)) continue;

        if (rule.firstOrderOnly && Number(qualifyingOrdersCount || 0) > 0) continue;

        const maxUses = Math.max(0, Math.round(Number(rule.maxUsesPerCustomer || 0)));
        if (maxUses > 0 && normPhone) {
            const usedCount = await WalletLedgerModel.countDocuments({
                businessid: bizNum,
                customerphone: normPhone,
                ruleId: rule.ruleId,
                type: "cashback_earn",
            });
            if (usedCount >= maxUses) continue;
        }

        return effectiveRule;
    }

    return null;
};

const computeCashbackAmountForRule = (rule, eligibleAmount = 0) => {
    if (!rule) return 0;
    const base = Math.max(0, Number(eligibleAmount || 0));
    const val = Math.max(0, Number(rule.rewardValue || 0));
    if (base <= 0 || val <= 0) return 0;

    let rawCashback = rule.rewardType === "fixed" ? val : (base * val) / 100;
    const cap = Math.max(0, Number(rule.maxCashbackPerOrder || 0));
    if (rule.rewardType !== "fixed" && cap > 0) {
        rawCashback = Math.min(rawCashback, cap);
    }
    return Math.max(0, roundMoney(rawCashback));
};

/**
 * Drains oldest unexpired FIFO cashback/credit wallet batches matching `amountToDrain`.
 */
const drainWalletBatchesFIFO = async ({
    WalletLedgerModel,
    businessId,
    accountId = null,
    customerphone = "",
    currency = "",
    amountToDrain = 0,
    session = null,
}) => {
    let remaining = roundMoney(amountToDrain);
    const hasAccountId = accountId != null && Number.isFinite(Number(accountId));
    if (!WalletLedgerModel || remaining <= 0 || (!hasAccountId && !customerphone)) return 0;

    const normCurr = normalizeCurrencyCode(currency);
    const query = hasAccountId
        ? {
            businessid: Number(businessId),
            accountId: Number(accountId),
            remainingBatchAmount: { $gt: 0 },
        }
        : {
            businessid: Number(businessId),
            customerphone: normalizePhoneDigits(customerphone),
            ...(normCurr ? { $or: [{ currency: normCurr }, { currency: "" }] } : {}),
            remainingBatchAmount: { $gt: 0 },
        };

    let batchCursor = WalletLedgerModel.find(query).sort({ createdAt: 1, ledgerId: 1 });
    if (session) {
        batchCursor = batchCursor.session(session);
    }
    const batches = await batchCursor;

    let totalDrained = 0;
    let hasNonExpiringBatch = false;
    let latestFiniteExpiresAtMs = null;

    for (const batch of batches) {
        if (remaining <= 0) break;
        const batchAvail = roundMoney(batch.remainingBatchAmount || 0);
        if (batchAvail <= 0) continue;
        const take = Math.min(batchAvail, remaining);
        batch.remainingBatchAmount = Math.max(0, roundMoney(batchAvail - take));
        await batch.save(session ? { session } : undefined);
        totalDrained = roundMoney(totalDrained + take);
        remaining = roundMoney(remaining - take);

        if (!batch.expiresAt) {
            hasNonExpiringBatch = true;
        } else {
            const expMs = new Date(batch.expiresAt).getTime();
            if (Number.isFinite(expMs) && (latestFiniteExpiresAtMs == null || expMs > latestFiniteExpiresAtMs)) {
                latestFiniteExpiresAtMs = expMs;
            }
        }
    }

    const latestExpiresAt = hasNonExpiringBatch
        ? null
        : (latestFiniteExpiresAtMs != null ? new Date(latestFiniteExpiresAtMs).toISOString() : null);

    return {
        totalDrained,
        latestExpiresAt,
    };
};

/**
 * Self-heals CustomerWalletAccount.lifetimeRedeemed for accounts with refund/release
 * ledger entries so lifetimeRedeemed matches net redemptions (redeem - refund_credit - release).
 */
const reconcileRefundedWalletAccounts = async (ownerDbConnection, scopeFilter = {}) => {
    if (!ownerDbConnection) return;
    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const reversedRows = await WalletLedgerModel.find({
        ...scopeFilter,
        type: { $in: ["refund_credit", "release"] },
    })
        .select("accountId businessid")
        .lean();
    if (!reversedRows || reversedRows.length === 0) return;

    const acctKeys = new Map();
    for (const r of reversedRows) {
        const acctId = Number(r?.accountId);
        const bizId = Number(r?.businessid);
        if (!Number.isFinite(acctId) || !Number.isFinite(bizId)) continue;
        acctKeys.set(`${bizId}::${acctId}`, { accountId: acctId, businessid: bizId });
    }
    if (acctKeys.size === 0) return;

    const keyList = Array.from(acctKeys.values());
    const uniqueAccountIds = [...new Set(keyList.map((k) => k.accountId))];

    const [accounts, sums] = await Promise.all([
        CustomerWalletAccountModel.find({
            $or: keyList,
        })
            .select("_id accountId businessid lifetimeRedeemed")
            .lean(),
        WalletLedgerModel.aggregate([
            {
                $match: {
                    accountId: { $in: uniqueAccountIds },
                    type: { $in: ["redeem", "refund_credit", "release"] },
                },
            },
            {
                $group: {
                    _id: { accountId: "$accountId", businessid: "$businessid", type: "$type" },
                    absTotal: { $sum: { $abs: { $ifNull: ["$amountDelta", 0] } } },
                },
            },
        ]),
    ]);

    const netMap = new Map();
    for (const row of sums) {
        const acctId = Number(row?._id?.accountId);
        const bizId = Number(row?._id?.businessid);
        const key = `${bizId}::${acctId}`;
        const cur = netMap.get(key) || { redeem: 0, reversed: 0 };
        if (row?._id?.type === "redeem") {
            cur.redeem += Number(row.absTotal || 0);
        } else {
            cur.reversed += Number(row.absTotal || 0);
        }
        netMap.set(key, cur);
    }

    const ops = [];
    for (const acct of accounts) {
        const key = `${Number(acct.businessid)}::${Number(acct.accountId)}`;
        const entry = netMap.get(key);
        if (!entry) continue;
        const expectedNetRedeemed = Math.max(0, roundMoney(entry.redeem - entry.reversed));
        const stored = roundMoney(acct.lifetimeRedeemed || 0);
        if (Math.abs(stored - expectedNetRedeemed) > 0.0001) {
            ops.push({
                updateOne: {
                    filter: { _id: acct._id },
                    update: { $set: { lifetimeRedeemed: expectedNetRedeemed } },
                },
            });
        }
    }

    if (ops.length > 0) {
        await CustomerWalletAccountModel.bulkWrite(ops);
    }
};

module.exports = {
    roundMoney,
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getCashbackModels,
    getOwnerCustomerModel,
    getNextCashbackSequence,
    normalizeChannelName,
    normalizeCurrencyCode,
    ensureWalletAccountCurrencyIndex,
    hasMultipleCashbackCurrencies,
    resolveEffectiveCashbackRule,
    syncOwnerCustomerWalletBalance,
    getOrCreateWalletAccount,
    computeCashbackExpiresAtIso,
    isRuleActiveInSchedule,
    findMatchingCashbackRule,
    computeCashbackAmountForRule,
    drainWalletBatchesFIFO,
    reconcileRefundedWalletAccounts,
};
