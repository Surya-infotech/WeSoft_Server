"use strict";

const moment = require("moment-timezone");
const Owner = require("../models/UserType/owner-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const MiscSettingSchema = require("../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { getCustomerDBConnection } = require("../src/customerDB");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    normalizePhoneDigits,
    getRewardModels,
    getOwnerCustomerModel,
    computeExpiresAtIso,
    syncOwnerCustomerPointsBalance,
    getOrCreateRewardAccount,
    appendRewardLedgerEntry,
} = require("./rewardHelpers");
const { notifyCustomerOnLoyaltyEvent } = require("./fcmNotificationService");
const { sendLoyaltyEventEmail } = require("./rewardEmailService");
const { withCronLeaseLock } = require("./cronLeaseLock");

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;

/**
 * Extracts `MM-DD` from common birthday formats (`YYYY-MM-DD`, `YYYY/MM/DD`, `MM-DD`, `MM/DD`, ISO timestamps)
 * and compares against `targetMmDd` in owner local timezone.
 */
const doesBirthdayMatchMmDd = (rawBirthday, targetMmDd) => {
    const clean = String(rawBirthday || "").trim();
    if (!clean || !targetMmDd) return false;

    const datePart = clean.split("T")[0].split(" ")[0];
    // YYYY-MM-DD or YYYY/MM/DD
    let match = datePart.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (match) {
        const mm = String(Number(match[2])).padStart(2, "0");
        const dd = String(Number(match[3])).padStart(2, "0");
        return `${mm}-${dd}` === targetMmDd;
    }

    // MM-DD or MM/DD
    match = datePart.match(/^(\d{1,2})[-/](\d{1,2})$/);
    if (match) {
        const mm = String(Number(match[1])).padStart(2, "0");
        const dd = String(Number(match[2])).padStart(2, "0");
        return `${mm}-${dd}` === targetMmDd;
    }

    return false;
};

/**
 * Resolves customer email for reward notifications using account, OwnerCustomer, and CustomerDB fallbacks.
 */
const resolveCustomerEmail = async ({ account, ownerCustomer = null, customerDb = null }) => {
    const fromAccount = String(account?.customeremail || "").trim();
    if (fromAccount && fromAccount.includes("@")) return fromAccount;

    const fromOwnerCust = String(ownerCustomer?.email || "").trim();
    if (fromOwnerCust && fromOwnerCust.includes("@")) return fromOwnerCust;

    if (customerDb && account?.customerid != null) {
        try {
            const CustomerModel = require("../models/UserType/customer-model")(customerDb);
            const doc = await CustomerModel.findOne({ customerid: Number(account.customerid) })
                .select("email")
                .lean();
            if (doc?.email && String(doc.email).includes("@")) {
                return String(doc.email).trim();
            }
        } catch {
            // ignore email lookup failures
        }
    }
    return "";
};

/**
 * 1) Expires overdue `per_earn_batch` ledger batches or inactive loyalty accounts,
 *    atomically debits `availablePoints`, increments `lifetimeExpired`, logs `"expire"`
 *    in RewardLedger, and mirrors updated balance to OwnerCustomer.
 */
const expireOverduePointsForProgram = async ({
    ownerDbConnection,
    program,
    nowDate = new Date(),
}) => {
    if (!ownerDbConnection || !program?.expiryEnabled) {
        return { expiredAccounts: 0, expiredPoints: 0 };
    }

    const { CustomerRewardAccountModel, RewardLedgerModel } = getRewardModels(ownerDbConnection);
    const bizId = Number(program.businessid);
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const mode = String(program.expiryMode || "per_earn_batch");
    const days = Math.max(1, Math.round(Number(program.expiryDaysFromEarnOrActivity || 365)));

    let expiredAccounts = 0;
    let expiredPoints = 0;

    if (mode === "inactivity") {
        const cutoffIso = new Date(nowMs - days * ONE_DAY_MS).toISOString();
        const inactivityClauses = [
            { lastActivityAt: { $ne: "", $lte: cutoffIso } },
            { lastActivityAt: { $in: ["", null] }, createdAt: { $lte: cutoffIso } },
        ];

        const candidateAccounts = await CustomerRewardAccountModel.find({
            businessid: bizId,
            availablePoints: { $gt: 0 },
            $or: inactivityClauses,
        }).lean();

        for (const acc of candidateAccounts) {
            const currentAvail = Math.max(0, Math.round(Number(acc.availablePoints || 0)));
            if (currentAvail <= 0) continue;

            const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
                {
                    businessid: bizId,
                    customerphone: acc.customerphone,
                    availablePoints: currentAvail,
                    $or: inactivityClauses,
                },
                {
                    $inc: {
                        availablePoints: -currentAvail,
                        lifetimeExpired: currentAvail,
                    },
                    $set: {
                        updatedAt: nowIso,
                    },
                },
                { new: true }
            ).lean();

            if (!updatedAccount) continue;

            await RewardLedgerModel.updateMany(
                {
                    businessid: bizId,
                    customerphone: updatedAccount.customerphone,
                    remainingBatchPoints: { $gt: 0 },
                },
                { $set: { remainingBatchPoints: 0 } }
            );

            await appendRewardLedgerEntry({
                ownerDbConnection,
                account: updatedAccount,
                type: "expire",
                pointsDelta: -currentAvail,
                balanceAfter: updatedAccount.availablePoints,
                remainingBatchPoints: 0,
                expiresAt: null,
                reason: `Expired after ${days} days of inactivity`,
            });

            await syncOwnerCustomerPointsBalance({
                ownerDbConnection,
                customerid: updatedAccount.customerid,
                customerphone: updatedAccount.customerphone,
                availablePoints: updatedAccount.availablePoints,
            }).catch(() => { });

            expiredAccounts += 1;
            expiredPoints += currentAvail;
        }

        return { expiredAccounts, expiredPoints };
    }

    // Default: per_earn_batch
    const overdueBatches = await RewardLedgerModel.find({
        businessid: bizId,
        remainingBatchPoints: { $gt: 0 },
        expiresAt: { $ne: null, $nin: ["", null], $lte: nowIso },
    })
        .sort({ createdAt: 1, ledgerId: 1 })
        .select("_id customerphone remainingBatchPoints")
        .lean();

    const expiredByPhone = new Map();
    for (const batch of overdueBatches) {
        const claimed = await RewardLedgerModel.findOneAndUpdate(
            { _id: batch._id, remainingBatchPoints: { $gt: 0 } },
            { $set: { remainingBatchPoints: 0 } },
            { new: false }
        ).lean();
        if (!claimed) continue;

        const pts = Math.max(0, Math.round(Number(claimed.remainingBatchPoints || 0)));
        if (pts <= 0) continue;

        const phoneKey = normalizePhoneDigits(claimed.customerphone);
        if (!phoneKey) continue;
        expiredByPhone.set(phoneKey, (expiredByPhone.get(phoneKey) || 0) + pts);
    }

    for (const [phoneKey, batchSum] of expiredByPhone.entries()) {
        if (batchSum <= 0) continue;
        const acc = await CustomerRewardAccountModel.findOne({
            businessid: bizId,
            customerphone: phoneKey,
        }).lean();
        if (!acc || Math.max(0, Number(acc.availablePoints || 0)) <= 0) continue;

        let toExpire = Math.min(batchSum, Math.max(0, Math.round(Number(acc.availablePoints || 0))));
        let updatedAccount = null;

        if (toExpire > 0) {
            updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
                {
                    businessid: bizId,
                    customerphone: phoneKey,
                    availablePoints: { $gte: toExpire },
                },
                {
                    $inc: {
                        availablePoints: -toExpire,
                        lifetimeExpired: toExpire,
                    },
                    $set: { updatedAt: nowIso },
                },
                { new: true }
            ).lean();

            // Retry once with refreshed balance if a concurrent redemption occurred
            if (!updatedAccount) {
                const latest = await CustomerRewardAccountModel.findOne({
                    businessid: bizId,
                    customerphone: phoneKey,
                }).lean();
                const latestAvail = Math.max(0, Math.round(Number(latest?.availablePoints || 0)));
                toExpire = Math.min(batchSum, latestAvail);
                if (toExpire > 0) {
                    updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
                        {
                            businessid: bizId,
                            customerphone: phoneKey,
                            availablePoints: { $gte: toExpire },
                        },
                        {
                            $inc: {
                                availablePoints: -toExpire,
                                lifetimeExpired: toExpire,
                            },
                            $set: { updatedAt: nowIso },
                        },
                        { new: true }
                    ).lean();
                }
            }
        }

        if (!updatedAccount || toExpire <= 0) continue;

        await appendRewardLedgerEntry({
            ownerDbConnection,
            account: updatedAccount,
            type: "expire",
            pointsDelta: -toExpire,
            balanceAfter: updatedAccount.availablePoints,
            remainingBatchPoints: 0,
            expiresAt: null,
            reason: "Points batch expired",
        });

        await syncOwnerCustomerPointsBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid,
            customerphone: updatedAccount.customerphone,
            availablePoints: updatedAccount.availablePoints,
        }).catch(() => { });

        expiredAccounts += 1;
        expiredPoints += toExpire;
    }

    return { expiredAccounts, expiredPoints };
};

/**
 * 2) Sends 7-day expiring-soon FCM push + email reminders with per-batch / per-window deduplication.
 */
const sendExpiringSoonRemindersForProgram = async ({
    owner,
    ownerDbConnection,
    customerDb = null,
    program,
    businessName = "Restaurant",
    nowDate = new Date(),
    notifyFn = notifyCustomerOnLoyaltyEvent,
    emailFn = sendLoyaltyEventEmail,
}) => {
    if (!ownerDbConnection || !program?.expiryEnabled) {
        return { remindersSent: 0 };
    }

    const { CustomerRewardAccountModel, RewardLedgerModel } = getRewardModels(ownerDbConnection);
    const bizId = Number(program.businessid);
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const plus7dIso = new Date(nowMs + SEVEN_DAYS_MS).toISOString();
    const mode = String(program.expiryMode || "per_earn_batch");
    const days = Math.max(1, Math.round(Number(program.expiryDaysFromEarnOrActivity || 365)));

    let remindersSent = 0;

    if (mode === "inactivity") {
        // Activity window between `days` and `days - 7` ago => will expire within next 7 days
        const warnUpperCutoffIso = new Date(nowMs - Math.max(0, days - 7) * ONE_DAY_MS).toISOString();
        const warnLowerCutoffIso = new Date(nowMs - days * ONE_DAY_MS).toISOString();
        const alreadyWarnedThresholdIso = new Date(nowMs - 7 * ONE_DAY_MS).toISOString();

        const candidates = await CustomerRewardAccountModel.find({
            businessid: bizId,
            availablePoints: { $gt: 0 },
            lastActivityAt: { $gt: warnLowerCutoffIso, $lte: warnUpperCutoffIso },
            $or: [
                { lastInactivityWarningAt: { $in: ["", null] } },
                { lastInactivityWarningAt: { $lt: alreadyWarnedThresholdIso } },
            ],
        }).lean();

        for (const acc of candidates) {
            const marked = await CustomerRewardAccountModel.findOneAndUpdate(
                {
                    _id: acc._id,
                    availablePoints: { $gt: 0 },
                    $or: [
                        { lastInactivityWarningAt: { $in: ["", null] } },
                        { lastInactivityWarningAt: { $lt: alreadyWarnedThresholdIso } },
                    ],
                },
                { $set: { lastInactivityWarningAt: nowIso } },
                { new: true }
            ).lean();
            if (!marked) continue;

            const lastActMs = new Date(marked.lastActivityAt).getTime();
            const expiryLabel = Number.isFinite(lastActMs)
                ? new Date(lastActMs + days * ONE_DAY_MS).toISOString().slice(0, 10)
                : "";

            const email = await resolveCustomerEmail({ account: marked, customerDb });
            await Promise.allSettled([
                notifyFn({
                    account: marked,
                    eventType: "expiring_soon",
                    points: marked.availablePoints,
                    availablePoints: marked.availablePoints,
                    businessName,
                    expiryLabel,
                    owner,
                    ownerDbConnection,
                    customerDb,
                }),
                email
                    ? emailFn({
                        to: email,
                        customerName: marked.customername || "Guest",
                        businessName,
                        points: marked.availablePoints,
                        availablePoints: marked.availablePoints,
                        expiryLabel,
                        eventType: "expiring_soon",
                    })
                    : Promise.resolve(),
            ]);

            remindersSent += 1;
        }

        return { remindersSent };
    }

    // Default: per_earn_batch
    const expiringBatches = await RewardLedgerModel.find({
        businessid: bizId,
        remainingBatchPoints: { $gt: 0 },
        expiryWarningSent: { $ne: true },
        expiresAt: { $gt: nowIso, $lte: plus7dIso },
    })
        .sort({ expiresAt: 1, ledgerId: 1 })
        .select("_id customerphone remainingBatchPoints expiresAt")
        .lean();

    const byPhone = new Map();
    for (const batch of expiringBatches) {
        const phoneKey = normalizePhoneDigits(batch.customerphone);
        if (!phoneKey) continue;
        if (!byPhone.has(phoneKey)) {
            byPhone.set(phoneKey, { batchIds: [], points: 0, earliestExpiry: batch.expiresAt });
        }
        const entry = byPhone.get(phoneKey);
        entry.batchIds.push(batch._id);
        entry.points += Math.max(0, Math.round(Number(batch.remainingBatchPoints || 0)));
        if (batch.expiresAt && (!entry.earliestExpiry || batch.expiresAt < entry.earliestExpiry)) {
            entry.earliestExpiry = batch.expiresAt;
        }
    }

    for (const [phoneKey, info] of byPhone.entries()) {
        if (info.points <= 0 || info.batchIds.length === 0) continue;

        const updateRes = await RewardLedgerModel.updateMany(
            { _id: { $in: info.batchIds }, expiryWarningSent: { $ne: true } },
            { $set: { expiryWarningSent: true } }
        );
        const modifiedCount = updateRes?.modifiedCount ?? updateRes?.nModified ?? 0;
        if (modifiedCount <= 0) continue;

        const acc = await CustomerRewardAccountModel.findOne({
            businessid: bizId,
            customerphone: phoneKey,
        }).lean();
        if (!acc || Math.max(0, Number(acc.availablePoints || 0)) <= 0) continue;

        const notifyPoints = Math.min(info.points, Math.max(0, Math.round(Number(acc.availablePoints || 0))));
        if (notifyPoints <= 0) continue;

        const expiryLabel = info.earliestExpiry ? String(info.earliestExpiry).slice(0, 10) : "";
        const email = await resolveCustomerEmail({ account: acc, customerDb });

        await Promise.allSettled([
            notifyFn({
                account: acc,
                eventType: "expiring_soon",
                points: notifyPoints,
                availablePoints: acc.availablePoints,
                businessName,
                expiryLabel,
                owner,
                ownerDbConnection,
                customerDb,
            }),
            email
                ? emailFn({
                    to: email,
                    customerName: acc.customername || "Guest",
                    businessName,
                    points: notifyPoints,
                    availablePoints: acc.availablePoints,
                    expiryLabel,
                    eventType: "expiring_soon",
                })
                : Promise.resolve(),
        ]);

        remindersSent += 1;
    }

    return { remindersSent };
};

/**
 * 3) Credits `birthdayBonusPoints` once per calendar year (`lastBirthdayBonusYear !== currentYear`)
 *    when OwnerCustomer's birthday matches today's `MM-DD` in the owner's timezone.
 */
const creditBirthdayBonusesForProgram = async ({
    owner,
    ownerDbConnection,
    customerDb = null,
    program,
    businessName = "Restaurant",
    timeZone = "UTC",
    nowDate = new Date(),
    notifyFn = notifyCustomerOnLoyaltyEvent,
    emailFn = sendLoyaltyEventEmail,
}) => {
    const bonusPts = Math.max(0, Math.round(Number(program?.birthdayBonusPoints || 0)));
    if (!ownerDbConnection || !program || bonusPts <= 0) {
        return { birthdayBonusesCredited: 0, pointsGranted: 0 };
    }

    const localNow = moment.tz(nowDate.getTime(), timeZone || "UTC");
    const todayMmDd = localNow.format("MM-DD");
    const currentYear = localNow.year();
    const nowIso = nowDate.toISOString();

    const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);

    const [ownerCustomers, businessAccounts, centralCandidatesRaw] = await Promise.all([
        OwnerCustomerModel.find({}).select("customerid customerfirstname customerlastname email phone birthday").lean(),
        CustomerRewardAccountModel.find({ businessid: Number(program.businessid) })
            .select("customerid customername customeremail customerphone")
            .lean(),
        customerDb
            ? require("../models/UserType/customer-model")(customerDb)
                .find({ birthday: { $exists: true, $nin: ["", null] } })
                .select("customerid customerfirstname customerlastname email phone birthday")
                .lean()
                .catch(() => [])
            : Promise.resolve([]),
    ]);

    const ownerCustById = new Map();
    const ownerCustByPhone = new Map();
    const candidatesByPhone = new Map();

    for (const oc of ownerCustomers || []) {
        const digits = normalizePhoneDigits(oc.phone);
        if (oc.customerid != null) ownerCustById.set(Number(oc.customerid), oc);
        if (digits) ownerCustByPhone.set(digits, oc);
        if (oc.birthday && doesBirthdayMatchMmDd(oc.birthday, todayMmDd) && digits) {
            candidatesByPhone.set(digits, {
                customerid: oc.customerid ?? null,
                customerfirstname: oc.customerfirstname || "",
                customerlastname: oc.customerlastname || "",
                email: oc.email || "",
                phone: digits,
                ownerCustomer: oc,
            });
        }
    }

    const accountById = new Map();
    const accountByPhone = new Map();
    for (const acc of businessAccounts || []) {
        const digits = normalizePhoneDigits(acc.customerphone);
        if (acc.customerid != null) accountById.set(Number(acc.customerid), acc);
        if (digits) accountByPhone.set(digits, acc);
    }

    // Check Central Customer birthday only when customer already has a relationship with this business
    // and OwnerCustomer CRM hasn't explicitly overridden `birthday`.
    for (const cc of centralCandidatesRaw || []) {
        if (!doesBirthdayMatchMmDd(cc.birthday, todayMmDd)) continue;
        const digits = normalizePhoneDigits(cc.phone);
        const cid = cc.customerid != null ? Number(cc.customerid) : null;
        if (!digits && cid == null) continue;

        const existingOc = (cid != null ? ownerCustById.get(cid) : null) || (digits ? ownerCustByPhone.get(digits) : null);
        if (existingOc?.birthday && String(existingOc.birthday).trim() !== "") {
            continue;
        }
        const existingAcc = (cid != null ? accountById.get(cid) : null) || (digits ? accountByPhone.get(digits) : null);
        if (!existingOc && !existingAcc) {
            continue;
        }

        const resolvedPhone = normalizePhoneDigits(existingAcc?.customerphone || existingOc?.phone || digits);
        if (!resolvedPhone || candidatesByPhone.has(resolvedPhone)) continue;
        candidatesByPhone.set(resolvedPhone, {
            customerid: cid ?? existingAcc?.customerid ?? existingOc?.customerid ?? null,
            customerfirstname: cc.customerfirstname || existingOc?.customerfirstname || "",
            customerlastname: cc.customerlastname || existingOc?.customerlastname || "",
            email: cc.email || existingOc?.email || existingAcc?.customeremail || "",
            phone: resolvedPhone,
            ownerCustomer: existingOc || null,
        });
    }

    const minCooldownIso = new Date(nowDate.getTime() - 330 * ONE_DAY_MS).toISOString();
    let birthdayBonusesCredited = 0;
    let pointsGranted = 0;

    for (const cust of candidatesByPhone.values()) {
        const phoneDigits = normalizePhoneDigits(cust.phone);
        if (!phoneDigits) continue;

        const fullName = [cust.customerfirstname, cust.customerlastname].filter(Boolean).join(" ").trim();
        const account = await getOrCreateRewardAccount({
            ownerDbConnection,
            ownerId: Number(program.ownerid),
            businessId: Number(program.businessid),
            customerid: cust.customerid ?? null,
            customername: fullName,
            customerphone: phoneDigits,
            customeremail: cust.email || "",
        });
        if (!account) continue;

        const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
            {
                businessid: Number(program.businessid),
                customerphone: account.customerphone,
                lastBirthdayBonusYear: { $ne: currentYear },
                $or: [
                    { lastBirthdayBonusAt: { $exists: false } },
                    { lastBirthdayBonusAt: "" },
                    { lastBirthdayBonusAt: null },
                    { lastBirthdayBonusAt: { $lte: minCooldownIso } },
                ],
            },
            {
                $inc: {
                    availablePoints: bonusPts,
                    lifetimeEarned: bonusPts,
                },
                $set: {
                    lastBirthdayBonusYear: currentYear,
                    lastBirthdayBonusAt: nowIso,
                    lastActivityAt: nowIso,
                    updatedAt: nowIso,
                },
            },
            { new: true }
        ).lean();

        if (!updatedAccount) continue;

        const expiresAt = computeExpiresAtIso(program, nowDate);
        await appendRewardLedgerEntry({
            ownerDbConnection,
            account: updatedAccount,
            type: "birthday_bonus",
            pointsDelta: bonusPts,
            balanceAfter: updatedAccount.availablePoints,
            remainingBatchPoints: bonusPts,
            expiresAt,
            reason: `Birthday bonus points (${currentYear})`,
        });

        await syncOwnerCustomerPointsBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid ?? cust.customerid,
            customerphone: updatedAccount.customerphone,
            availablePoints: updatedAccount.availablePoints,
        }).catch(() => { });

        const email = await resolveCustomerEmail({ account: updatedAccount, ownerCustomer: cust.ownerCustomer, customerDb });
        await Promise.allSettled([
            notifyFn({
                account: updatedAccount,
                eventType: "birthday_bonus",
                points: bonusPts,
                availablePoints: updatedAccount.availablePoints,
                businessName,
                owner,
                ownerDbConnection,
                customerDb,
            }),
            email
                ? emailFn({
                    to: email,
                    customerName: updatedAccount.customername || fullName || "Guest",
                    businessName,
                    points: bonusPts,
                    availablePoints: updatedAccount.availablePoints,
                    eventType: "birthday_bonus",
                })
                : Promise.resolve(),
        ]);

        birthdayBonusesCredited += 1;
        pointsGranted += bonusPts;
    }

    return { birthdayBonusesCredited, pointsGranted };
};

/**
 * Processes expiry, 7-day expiring reminders, and birthday bonuses across all active RewardPrograms for one owner DB.
 */
const processOwnerRewardsCron = async ({
    owner,
    ownerDbConnection,
    customerDb = null,
    nowDate = new Date(),
}) => {
    const { RewardProgramModel } = getRewardModels(ownerDbConnection);
    const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", BusinessSchema);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    const [programs, businesses, miscSetting] = await Promise.all([
        RewardProgramModel.find({ ownerid: Number(owner.ownerid), status: true }).lean(),
        BusinessModel.find({ ownerid: Number(owner.ownerid) }).select("businessid businessname").lean(),
        MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).select("timeZone").lean(),
    ]);

    const timeZone = miscSetting?.timeZone || "UTC";
    const bizNameMap = new Map(businesses.map((b) => [Number(b.businessid), b.businessname || "Restaurant"]));

    const ownerSummary = {
        programsProcessed: 0,
        expiredAccounts: 0,
        expiredPoints: 0,
        remindersSent: 0,
        birthdayBonusesCredited: 0,
        birthdayPointsGranted: 0,
    };

    for (const program of programs) {
        const businessName = program.businessname || bizNameMap.get(Number(program.businessid)) || "Restaurant";
        ownerSummary.programsProcessed += 1;

        const expRes = await expireOverduePointsForProgram({ ownerDbConnection, program, nowDate });
        ownerSummary.expiredAccounts += expRes.expiredAccounts;
        ownerSummary.expiredPoints += expRes.expiredPoints;

        const remRes = await sendExpiringSoonRemindersForProgram({
            owner,
            ownerDbConnection,
            customerDb,
            program,
            businessName,
            nowDate,
        });
        ownerSummary.remindersSent += remRes.remindersSent;

        const bdayRes = await creditBirthdayBonusesForProgram({
            owner,
            ownerDbConnection,
            customerDb,
            program,
            businessName,
            timeZone,
            nowDate,
        });
        ownerSummary.birthdayBonusesCredited += bdayRes.birthdayBonusesCredited;
        ownerSummary.birthdayPointsGranted += bdayRes.pointsGranted;
    }

    return ownerSummary;
};

/**
 * Daily background sweep across all active owner tenants with `modules.rewards === true`.
 */
const runRewardDailyCron = async (mainDB, { nowDate = new Date() } = {}) => {
    if (!mainDB || isCronRunning) return { skipped: true };
    isCronRunning = true;

    const summary = {
        ownersChecked: 0,
        programsProcessed: 0,
        expiredAccounts: 0,
        expiredPoints: 0,
        remindersSent: 0,
        birthdayBonusesCredited: 0,
        birthdayPointsGranted: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName")
                .lean()
        );
        const customerDb = getCustomerDBConnection();

        for (const owner of owners) {
            try {
                const enabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "rewards")
                );
                if (!enabled) continue;

                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const ownerRes = await processOwnerRewardsCron({
                    owner,
                    ownerDbConnection,
                    customerDb,
                    nowDate,
                });

                summary.programsProcessed += ownerRes.programsProcessed;
                summary.expiredAccounts += ownerRes.expiredAccounts;
                summary.expiredPoints += ownerRes.expiredPoints;
                summary.remindersSent += ownerRes.remindersSent;
                summary.birthdayBonusesCredited += ownerRes.birthdayBonusesCredited;
                summary.birthdayPointsGranted += ownerRes.birthdayPointsGranted;
            } catch (ownerErr) {
                console.error(`[RewardCron] Error processing owner #${owner?.ownerid}:`, ownerErr.message || ownerErr);
            }
        }
    } catch (err) {
        console.error("[RewardCron] Fatal sweep error:", err.message || err);
    } finally {
        isCronRunning = false;
    }

    return summary;
};

/**
 * Registers the periodic background sweep for loyalty expiry, expiring-soon reminders, and birthday bonuses.
 */
const startRewardCron = (mainDB) => {
    if (!mainDB || intervalHandle || process.env.DISABLE_REWARD_CRON === "true") return;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:reward_daily", 30 * 60 * 1000, () =>
            runRewardDailyCron(mainDB)
        ).catch(() => {});

    const initialTimer = setTimeout(runLocked, 25000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, SIX_HOURS_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();
};

module.exports = {
    startRewardCron,
};
