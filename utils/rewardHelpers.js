"use strict";

const RewardProgramSchema = require("../models/Owner/Marketing/reward-program-model");
const CustomerRewardAccountSchema = require("../models/Owner/Marketing/customer-reward-account-model");
const RewardLedgerSchema = require("../models/Owner/Marketing/reward-ledger-model");
const OwnerCustomerSchema = require("../models/Owner/Main/customer-model");
const { getNextModelSequence } = require("./atomicCounterHelper");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const CentralCustomer = require("../models/UserType/customer-model");

const VALID_CHANNELS = new Set(["website", "user_app", "pos", "employee_app"]);

const normalizePhoneDigits = (rawPhone) => String(rawPhone || "").replace(/\D/g, "");

const roundMoney = (num) => Math.round((Number(num || 0) + Number.EPSILON) * 100) / 100;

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

const getRewardModels = (ownerDbConnection) => {
    if (!ownerDbConnection || typeof ownerDbConnection.model !== "function") {
        throw new Error("Valid ownerDbConnection is required for reward models");
    }
    const RewardProgramModel =
        ownerDbConnection.models.RewardProgram ||
        ownerDbConnection.model("RewardProgram", RewardProgramSchema);
    const CustomerRewardAccountModel =
        ownerDbConnection.models.CustomerRewardAccount ||
        ownerDbConnection.model("CustomerRewardAccount", CustomerRewardAccountSchema);
    const RewardLedgerModel =
        ownerDbConnection.models.RewardLedger ||
        ownerDbConnection.model("RewardLedger", RewardLedgerSchema);
    return {
        RewardProgramModel,
        CustomerRewardAccountModel,
        RewardLedgerModel,
    };
};

const getOwnerCustomerModel = (ownerDbConnection) =>
    ownerDbConnection.models.OwnerCustomer ||
    ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

const getNextRewardSequence = async (Model, idField) =>
    getNextModelSequence(Model, idField, { keyPrefix: "reward" });

const normalizeChannelName = (rawChannel) => {
    const val = String(rawChannel || "").trim().toLowerCase();
    if (!val) return "";
    if (val === "web" || val === "website") return "website";
    if (val === "userapp" || val === "user_app" || val === "app") return "user_app";
    if (val === "pos" || val === "owner_pos" || val === "public_pos") return "pos";
    if (val === "employee" || val === "employeeapp" || val === "employee_app" || val === "cashier" || val === "waiter") {
        return "employee_app";
    }
    return VALID_CHANNELS.has(val) ? val : val;
};

const computeExpiresAtIso = (program, baseDate = new Date()) => {
    if (!program?.expiryEnabled) return null;
    const days = Math.max(1, Math.round(Number(program.expiryDaysFromEarnOrActivity || 365)));
    const baseMs = baseDate instanceof Date ? baseDate.getTime() : new Date(baseDate).getTime();
    const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
    return new Date(safeMs + days * 24 * 60 * 60 * 1000).toISOString();
};

/**
 * Resolves effective earn/redeem rates for a specific `branchId`, merging enabled
 * per-branch currency overrides cleanly over business-wide defaults.
 */
const resolveEffectiveRewardProgramRates = (program, branchId = null) => {
    if (!program) return program;
    const numericBranchId = Number(branchId);
    if (!Number.isFinite(numericBranchId) || !Array.isArray(program.branchRateOverrides) || program.branchRateOverrides.length === 0) {
        return program;
    }

    const match = program.branchRateOverrides.find(
        (ov) => Number(ov?.branchid) === numericBranchId && ov?.enabled !== false
    );
    if (!match) {
        return program;
    }

    const resolved = { ...program };
    if (match.pointsPerCurrencyUnit != null && Number.isFinite(Number(match.pointsPerCurrencyUnit))) {
        resolved.pointsPerCurrencyUnit = Math.max(0, Number(match.pointsPerCurrencyUnit));
    }
    if (match.currencyUnitAmount != null && Number.isFinite(Number(match.currencyUnitAmount)) && Number(match.currencyUnitAmount) >= 0.01) {
        resolved.currencyUnitAmount = Number(match.currencyUnitAmount);
    }
    if (match.minOrderAmountToEarn != null && Number.isFinite(Number(match.minOrderAmountToEarn))) {
        resolved.minOrderAmountToEarn = Math.max(0, Number(match.minOrderAmountToEarn));
    }
    if (match.pointsPerDiscountUnit != null && Number.isFinite(Number(match.pointsPerDiscountUnit)) && Number(match.pointsPerDiscountUnit) >= 1) {
        resolved.pointsPerDiscountUnit = Math.max(1, Math.round(Number(match.pointsPerDiscountUnit)));
    }
    if (match.discountValuePerUnit != null && Number.isFinite(Number(match.discountValuePerUnit))) {
        resolved.discountValuePerUnit = Math.max(0, Number(match.discountValuePerUnit));
    }
    resolved.appliedBranchRateOverride = {
        branchid: numericBranchId,
        enabled: true,
    };
    return resolved;
};

/**
 * Returns true when a business has active branches using more than one distinct currency.
 */
const hasMultipleBranchCurrencies = (branches = []) => {
    const codes = new Set(
        (branches || [])
            .map((b) => String(b?.currency || "").trim().toUpperCase())
            .filter(Boolean)
    );
    return codes.size > 1;
};

/**
 * Resolves an active RewardProgram for a business and applies branch rate overrides.
 */
const resolveRewardProgramForScope = async ({
    ownerDbConnection,
    ownerId = null,
    businessId,
    branchId = null,
}) => {
    const bizNum = Number(businessId);
    if (!ownerDbConnection || !Number.isFinite(bizNum)) {
        return { eligible: false, program: null, reason: "invalid_scope" };
    }

    const { RewardProgramModel } = getRewardModels(ownerDbConnection);
    const query = {
        businessid: bizNum,
        status: true,
    };
    if (ownerId != null && Number.isFinite(Number(ownerId))) {
        query.ownerid = Number(ownerId);
    }

    const program = await RewardProgramModel.findOne(query).lean();
    if (!program) {
        return { eligible: false, program: null, reason: "program_not_configured" };
    }

    const effectiveProgram = resolveEffectiveRewardProgramRates(program, branchId);
    return { eligible: true, program: effectiveProgram, reason: "" };
};

/**
 * Mirrors CustomerRewardAccount.availablePoints onto OwnerCustomer.loyaltyPointsBalance
 * so Customer 360 and POS quick guest strip stay synchronized.
 */
const syncOwnerCustomerPointsBalance = async ({
    ownerDbConnection,
    customerid = null,
    customerphone = "",
    availablePoints = 0,
}) => {
    if (!ownerDbConnection) return null;
    const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
    const safeBalance = Math.max(0, Math.round(Number(availablePoints || 0)));

    const numericCustId = Number(customerid);
    if (Number.isFinite(numericCustId) && numericCustId > 0) {
        const updated = await OwnerCustomerModel.findOneAndUpdate(
            { customerid: numericCustId },
            { $set: { loyaltyPointsBalance: safeBalance, updatedAt: new Date().toISOString() } },
            { new: true }
        ).lean();
        if (updated) return updated;
    }

    const phoneQuery = buildPhoneLookupQuery(customerphone, "phone");
    if (!phoneQuery) return null;
    return await OwnerCustomerModel.findOneAndUpdate(
        phoneQuery,
        { $set: { loyaltyPointsBalance: safeBalance, updatedAt: new Date().toISOString() } },
        { new: true }
    ).lean();
};

/**
 * Finds or creates a tenant-scoped CustomerRewardAccount keyed by `(businessid, normalizedPhone)`.
 */
const getOrCreateRewardAccount = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    branchId = null,
    customerid = null,
    customername = "",
    customerphone = "",
    customeremail = "",
}) => {
    const bizNum = Number(businessId);
    const ownerNum = Number(ownerId);
    if (!ownerDbConnection || !Number.isFinite(bizNum) || !Number.isFinite(ownerNum)) {
        throw new Error("ownerDbConnection, ownerId, and businessId are required");
    }

    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);

    let normalizedPhone = normalizePhoneDigits(customerphone);
    let resolvedCustId = customerid != null && Number.isFinite(Number(customerid)) ? Number(customerid) : null;
    let resolvedName = String(customername || "").trim();
    let resolvedEmail = String(customeremail || "").trim();

    // Resolve missing phone/id from OwnerCustomer (or central CustomerDB) if available
    if (!normalizedPhone && resolvedCustId) {
        let matchedCust = await OwnerCustomerModel.findOne({ customerid: resolvedCustId }).lean();
        if (!matchedCust?.phone) {
            try {
                let custDb = getCustomerDBConnection();
                if (!custDb) {
                    await connectCustomerDB();
                    custDb = getCustomerDBConnection();
                }
                if (custDb) {
                    matchedCust = await CentralCustomer(custDb)
                        .findOne({ customerid: resolvedCustId })
                        .select("customerid customerfirstname customerlastname email phone")
                        .lean();
                }
            } catch {
                // Non-blocking fallback
            }
        }
        if (matchedCust) {
            normalizedPhone = normalizePhoneDigits(matchedCust.phone);
            resolvedName = resolvedName || `${matchedCust.customerfirstname || ""} ${matchedCust.customerlastname || ""}`.trim();
            resolvedEmail = resolvedEmail || matchedCust.email || "";
        }
    } else if (normalizedPhone && (!resolvedCustId || !resolvedName)) {
        const phoneQuery = buildPhoneLookupQuery(normalizedPhone, "phone");
        const ownerCust = phoneQuery ? await OwnerCustomerModel.findOne(phoneQuery).lean() : null;
        if (ownerCust) {
            resolvedCustId = resolvedCustId || ownerCust.customerid || null;
            resolvedName = resolvedName || `${ownerCust.customerfirstname || ""} ${ownerCust.customerlastname || ""}`.trim();
            resolvedEmail = resolvedEmail || ownerCust.email || "";
        }
    }

    if (!normalizedPhone) {
        return null;
    }

    const existing = await CustomerRewardAccountModel.findOne({
        businessid: bizNum,
        customerphone: normalizedPhone,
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
        if (!existing.customeremail && resolvedEmail) {
            existing.customeremail = resolvedEmail;
            dirty = true;
        }
        if (dirty) {
            existing.updatedAt = new Date().toISOString();
            await existing.save();
        }
        return existing.toObject();
    }

    const nowIso = new Date().toISOString();
    const accountId = await getNextRewardSequence(CustomerRewardAccountModel, "accountId");
    let accountDoc;
    try {
        const created = await CustomerRewardAccountModel.create({
            accountId,
            ownerid: ownerNum,
            businessid: bizNum,
            customerid: resolvedCustId,
            customername: resolvedName,
            customerphone: normalizedPhone,
            customeremail: resolvedEmail,
            availablePoints: 0,
            pendingPoints: 0,
            lifetimeEarned: 0,
            lifetimeRedeemed: 0,
            lifetimeExpired: 0,
            qualifyingOrdersCount: 0,
            signupBonusAwarded: false,
            lastActivityAt: nowIso,
            lastBirthdayBonusYear: null,
            createdAt: nowIso,
            updatedAt: nowIso,
        });
        accountDoc = created.toObject();
    } catch (err) {
        if (err && err.code === 11000) {
            accountDoc = await CustomerRewardAccountModel.findOne({
                businessid: bizNum,
                customerphone: normalizedPhone,
            }).lean();
        } else {
            throw err;
        }
    }

    if (accountDoc && !accountDoc.signupBonusAwarded) {
        accountDoc = await creditSignupBonusIfEligible({
            ownerDbConnection,
            ownerId: ownerNum,
            businessId: bizNum,
            account: accountDoc,
            branchId,
        });
    }

    return accountDoc;
};

/**
 * Credits one-time `signupBonusPoints` when a new CustomerRewardAccount is created
 * under an active RewardProgram that configures a signup bonus.
 */
const creditSignupBonusIfEligible = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    account,
    branchId = null,
}) => {
    if (!ownerDbConnection || !account?.customerphone || account.signupBonusAwarded) {
        return account;
    }

    const { RewardProgramModel, CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const program = await RewardProgramModel.findOne({
        ownerid: Number(ownerId),
        businessid: Number(businessId),
        status: true,
    }).lean();

    const bonus = Math.max(0, Math.round(Number(program?.signupBonusPoints || 0)));
    if (!program || bonus <= 0) {
        return account;
    }

    const nowIso = new Date().toISOString();
    const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
        {
            businessid: Number(businessId),
            customerphone: account.customerphone,
            signupBonusAwarded: { $ne: true },
        },
        {
            $inc: {
                availablePoints: bonus,
                lifetimeEarned: bonus,
            },
            $set: {
                signupBonusAwarded: true,
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true }
    ).lean();

    if (!updatedAccount) {
        return account;
    }

    await appendRewardLedgerEntry({
        ownerDbConnection,
        account: updatedAccount,
        branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        type: "signup_bonus",
        pointsDelta: bonus,
        balanceAfter: updatedAccount.availablePoints,
        remainingBatchPoints: bonus,
        expiresAt: computeExpiresAtIso(program),
        reason: "Welcome signup bonus points",
    });

    await syncOwnerCustomerPointsBalance({
        ownerDbConnection,
        customerid: updatedAccount.customerid,
        customerphone: updatedAccount.customerphone,
        availablePoints: updatedAccount.availablePoints,
    }).catch(() => { });

    return updatedAccount;
};

/**
 * Writes an immutable ledger entry to `RewardLedger`.
 */
const appendRewardLedgerEntry = async ({
    ownerDbConnection,
    account,
    branchid = null,
    type,
    pointsDelta,
    balanceAfter = null,
    remainingBatchPoints = 0,
    expiresAt = null,
    orderId = "",
    orderno = null,
    channel = "",
    rewardId = "",
    rewardTitle = "",
    reason = "",
    performedByEmployeeId = null,
    performedByEmployeeName = "",
}) => {
    const { RewardLedgerModel } = getRewardModels(ownerDbConnection);
    const ledgerId = await getNextRewardSequence(RewardLedgerModel, "ledgerId");
    const resolvedBalanceAfter = balanceAfter != null
        ? Math.max(0, Math.round(Number(balanceAfter)))
        : Math.max(0, Math.round(Number(account?.availablePoints || 0)));

    const doc = await RewardLedgerModel.create({
        ledgerId,
        accountId: account?.accountId ?? null,
        ownerid: Number(account?.ownerid),
        businessid: Number(account?.businessid),
        branchid: branchid != null && Number.isFinite(Number(branchid)) ? Number(branchid) : null,
        customerid: account?.customerid ?? null,
        customerphone: normalizePhoneDigits(account?.customerphone),
        type,
        pointsDelta: Math.round(Number(pointsDelta || 0)),
        balanceAfter: resolvedBalanceAfter,
        remainingBatchPoints: Math.max(0, Math.round(Number(remainingBatchPoints || 0))),
        expiresAt: expiresAt || null,
        orderId: orderId ? String(orderId) : "",
        orderno: orderno != null && Number.isFinite(Number(orderno)) ? Number(orderno) : null,
        channel: channel ? String(channel) : "",
        rewardId: rewardId ? String(rewardId) : "",
        rewardTitle: rewardTitle ? String(rewardTitle) : "",
        reason: reason ? String(reason).trim() : "",
        performedByEmployeeId: performedByEmployeeId != null && Number.isFinite(Number(performedByEmployeeId))
            ? Number(performedByEmployeeId)
            : null,
        performedByEmployeeName: performedByEmployeeName ? String(performedByEmployeeName).trim() : "",
        createdAt: new Date().toISOString(),
    });
    return doc.toObject();
};

/**
 * Consumes oldest active credit batches FIFO (`remainingBatchPoints > 0`) on redeem/expire/clawback.
 */
const consumeFifoPointsBatches = async ({
    ownerDbConnection,
    businessId,
    customerphone = "",
    customerid = null,
    pointsToConsume = 0,
}) => {
    let remaining = Math.max(0, Math.round(Number(pointsToConsume || 0)));
    if (!ownerDbConnection || remaining <= 0) {
        return { consumed: 0, remainingUnmatched: remaining };
    }

    const { RewardLedgerModel } = getRewardModels(ownerDbConnection);
    const normalizedPhone = normalizePhoneDigits(customerphone);
    const nowIso = new Date().toISOString();

    const identityFilter = [];
    if (normalizedPhone) identityFilter.push({ customerphone: normalizedPhone });
    if (customerid != null && Number.isFinite(Number(customerid))) {
        identityFilter.push({ customerid: Number(customerid) });
    }
    if (identityFilter.length === 0) {
        return { consumed: 0, remainingUnmatched: remaining };
    }

    const activeBatches = await RewardLedgerModel.find({
        businessid: Number(businessId),
        ...(identityFilter.length === 1 ? identityFilter[0] : { $or: identityFilter }),
        remainingBatchPoints: { $gt: 0 },
        $or: [
            { expiresAt: null },
            { expiresAt: "" },
            { expiresAt: { $gt: nowIso } },
        ],
    })
        .sort({ createdAt: 1, ledgerId: 1 })
        .select("_id ledgerId remainingBatchPoints")
        .lean();

    let consumed = 0;
    for (const batch of activeBatches) {
        if (remaining <= 0) break;
        const avail = Math.max(0, Number(batch.remainingBatchPoints || 0));
        if (avail <= 0) continue;
        const take = Math.min(avail, remaining);
        const updated = await RewardLedgerModel.findOneAndUpdate(
            { _id: batch._id, remainingBatchPoints: { $gte: take } },
            { $inc: { remainingBatchPoints: -take } },
            { new: true }
        ).lean();
        if (updated) {
            consumed += take;
            remaining -= take;
        }
    }

    return { consumed, remainingUnmatched: remaining };
};

const applyEarnRounding = (rawPoints, earnRounding = "floor") => {
    const val = Math.max(0, Number(rawPoints || 0));
    if (earnRounding === "ceil") return Math.ceil(val);
    if (earnRounding === "round") return Math.round(val);
    return Math.floor(val);
};

/**
 * Calculates earnable loyalty points for an order, respecting `earnBasis`,
 * excluding taxes, tips, and redeemed loyalty discount, and applying any
 * active Membership tier `pointsMultiplier`.
 */
const computePointsToEarn = ({ order, program, activeMembershipPlan = null }) => {
    const effectiveProgram = resolveEffectiveRewardProgramRates(program, order?.branchid);
    if (!order || !effectiveProgram || effectiveProgram.status === false) {
        return { eligible: false, points: 0, baseAmount: 0, multiplier: 1, reason: "inactive_program" };
    }

    const subtotal = Math.max(0, Number(order.subtotalprice || 0));
    const couponDiscount = Math.max(0, Number(order.discountAmount || 0));
    const membershipDiscount = Math.max(0, Number(order.membershipDiscountAmount || 0));
    const loyaltyDiscount = Math.max(0, Number(order.loyaltyPointsDiscount ?? order.loyalty?.discountAmount ?? 0));
    const totalTax = Math.max(0, Number(order.totaltax ?? order.totaltaxprice ?? 0));
    const tipAmount = Math.max(0, Number(order.tipAmount ?? order.tipamount ?? 0));
    const grandTotal = Math.max(0, Number(order.totalprice || 0));

    let baseAmount;
    const basis = String(effectiveProgram.earnBasis || "subtotal_after_discount").toLowerCase();
    if (basis === "subtotal") {
        // Excludes redeemed loyalty discount even when ignoring coupon/membership deductions
        baseAmount = Math.max(0, roundMoney(subtotal - loyaltyDiscount));
    } else if (basis === "grand_total") {
        // `totalprice` already subtracts discounts; exclude taxes & tips per financial policy
        baseAmount = Math.max(0, roundMoney(grandTotal - totalTax - tipAmount));
    } else {
        // Default: subtotal_after_discount
        baseAmount = Math.max(
            0,
            roundMoney(subtotal - couponDiscount - membershipDiscount - loyaltyDiscount)
        );
    }

    const minOrder = Math.max(0, Number(effectiveProgram.minOrderAmountToEarn || 0));
    if (baseAmount <= 0 || baseAmount < minOrder) {
        return { eligible: false, points: 0, baseAmount, multiplier: 1, reason: "below_min_order_amount" };
    }

    const pointsPerUnit = Math.max(0, Number(effectiveProgram.pointsPerCurrencyUnit || 0));
    const unitAmount = Math.max(0.01, Number(effectiveProgram.currencyUnitAmount || 1));
    if (pointsPerUnit <= 0) {
        return { eligible: false, points: 0, baseAmount, multiplier: 1, reason: "zero_earn_rate" };
    }

    const rawMultiplier = Number(
        activeMembershipPlan?.benefits?.pointsMultiplier ??
        activeMembershipPlan?.pointsMultiplier ??
        1
    );
    const multiplier = Number.isFinite(rawMultiplier) && rawMultiplier > 1 ? rawMultiplier : 1;

    const rawPoints = (baseAmount / unitAmount) * pointsPerUnit * multiplier;
    const points = Math.max(0, applyEarnRounding(rawPoints, effectiveProgram.earnRounding || "floor"));

    return {
        eligible: points > 0,
        points,
        baseAmount,
        multiplier,
        reason: points > 0 ? "" : "rounded_to_zero",
    };
};

module.exports = {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    roundMoney,
    getRewardModels,
    getOwnerCustomerModel,
    getNextRewardSequence,
    normalizeChannelName,
    computeExpiresAtIso,
    hasMultipleBranchCurrencies,
    resolveEffectiveRewardProgramRates,
    resolveRewardProgramForScope,
    syncOwnerCustomerPointsBalance,
    getOrCreateRewardAccount,
    appendRewardLedgerEntry,
    consumeFifoPointsBatches,
    computePointsToEarn,
};