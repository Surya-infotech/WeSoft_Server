"use strict";

const Owner = require("../models/UserType/owner-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { getCustomerDBConnection } = require("../src/customerDB");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    getCashbackModels,
    getOwnerCustomerModel,
    getNextCashbackSequence,
    normalizePhoneDigits,
    roundMoney,
    syncOwnerCustomerWalletBalance,
} = require("./cashbackHelpers");
const {
    sendCashbackEventEmail,
    formatMoneyLabel,
} = require("./cashbackEmailService");
const { notifyCustomerOnCashbackWalletEvent } = require("./fcmNotificationService");
const { withCronLeaseLock } = require("./cronLeaseLock");
const { resolveTenantCurrencyMeta } = require("./currencyMetaHelper");

const ONE_HOUR_MS = 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;

/**
 * Resolves customer email for cashback notifications using OwnerCustomer and CustomerDB fallbacks.
 */
const resolveCustomerEmailForWallet = async ({
    ownerDbConnection,
    customerDb = null,
    account,
}) => {
    try {
        if (ownerDbConnection) {
            const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
            const digits = normalizePhoneDigits(account?.customerphone || "");
            const orClauses = [];
            if (account?.customerid != null) orClauses.push({ customerid: Number(account.customerid) });
            if (digits.length >= 6) orClauses.push({ phone: { $regex: `${digits.slice(-10)}$` } });
            if (orClauses.length > 0) {
                const oc = await OwnerCustomerModel.findOne(orClauses.length === 1 ? orClauses[0] : { $or: orClauses })
                    .select("email")
                    .lean();
                if (oc?.email && String(oc.email).includes("@")) {
                    return String(oc.email).trim();
                }
            }
        }

        if (customerDb && account?.customerid != null) {
            const CustomerModel = require("../models/UserType/customer-model")(customerDb);
            const doc = await CustomerModel.findOne({ customerid: Number(account.customerid) })
                .select("email")
                .lean();
            if (doc?.email && String(doc.email).includes("@")) {
                return String(doc.email).trim();
            }
        }
    } catch {
        // non-blocking fallback
    }
    return "";
};

/**
 * Expires overdue Cashback FIFO wallet batches (`remainingBatchAmount > 0 && expiresAt <= nowDate`),
 * atomically debits `availableBalance`, increments `lifetimeExpired`, logs `type: "expire"` in WalletLedger,
 * and syncs `OwnerCustomer.walletBalance`.
 */
const expireOverdueCashbackForOwner = async ({
    owner,
    ownerDbConnection,
    nowDate = new Date(),
}) => {
    if (!ownerDbConnection) return { expiredAccounts: 0, expiredAmount: 0 };

    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const nowIso = nowDate.toISOString();

    const overdueBatches = await WalletLedgerModel.find({
        ownerid: Number(owner.ownerid),
        remainingBatchAmount: { $gt: 0 },
        expiresAt: { $ne: null, $nin: ["", null], $lte: nowIso },
    })
        .sort({ createdAt: 1, ledgerId: 1 })
        .select("_id accountId businessid customerphone currency remainingBatchAmount")
        .lean();

    const expiredByAccountKey = new Map();
    for (const batch of overdueBatches) {
        const claimed = await WalletLedgerModel.findOneAndUpdate(
            { _id: batch._id, remainingBatchAmount: { $gt: 0 } },
            { $set: { remainingBatchAmount: 0 } },
            { new: false }
        ).lean();
        if (!claimed) continue;

        const amt = roundMoney(Math.max(0, Number(claimed.remainingBatchAmount || 0)));
        const phoneKey = normalizePhoneDigits(claimed.customerphone);
        if (amt <= 0 || (!claimed.accountId && !phoneKey)) continue;

        const mapKey = claimed.accountId != null
            ? `acc::${claimed.accountId}`
            : `${claimed.businessid}::${phoneKey}::${String(claimed.currency || "").trim().toUpperCase()}`;
        if (!expiredByAccountKey.has(mapKey)) {
            expiredByAccountKey.set(mapKey, {
                accountId: claimed.accountId ?? null,
                businessid: Number(claimed.businessid),
                phoneKey,
                currency: String(claimed.currency || "").trim().toUpperCase(),
                batchSum: 0,
            });
        }
        const agg = expiredByAccountKey.get(mapKey);
        agg.batchSum = roundMoney(agg.batchSum + amt);
    }

    let expiredAccounts = 0;
    let expiredAmount = 0;

    for (const info of expiredByAccountKey.values()) {
        if (info.batchSum <= 0) continue;

        const acc = info.accountId != null
            ? await CustomerWalletAccountModel.findOne({
                accountId: Number(info.accountId),
                businessid: info.businessid,
            }).lean()
            : await CustomerWalletAccountModel.findOne({
                businessid: info.businessid,
                customerphone: info.phoneKey,
                ...(info.currency ? { currency: info.currency } : {}),
            }).lean();

        const currentAvail = roundMoney(Math.max(0, Number(acc?.availableBalance || 0)));
        if (!acc || currentAvail <= 0) continue;

        let toExpire = roundMoney(Math.min(info.batchSum, currentAvail));
        let updatedAccount = null;

        if (toExpire > 0) {
            updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
                {
                    accountId: acc.accountId,
                    businessid: info.businessid,
                    availableBalance: { $gte: toExpire },
                },
                {
                    $inc: {
                        availableBalance: -toExpire,
                        lifetimeExpired: toExpire,
                    },
                    $set: { updatedAt: nowIso },
                },
                { new: true }
            ).lean();

            // Retry once if a concurrent redemption changed availableBalance
            if (!updatedAccount) {
                const latest = await CustomerWalletAccountModel.findOne({
                    accountId: acc.accountId,
                    businessid: info.businessid,
                }).lean();
                const latestAvail = roundMoney(Math.max(0, Number(latest?.availableBalance || 0)));
                toExpire = roundMoney(Math.min(info.batchSum, latestAvail));
                if (toExpire > 0) {
                    updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
                        {
                            accountId: acc.accountId,
                            businessid: info.businessid,
                            availableBalance: { $gte: toExpire },
                        },
                        {
                            $inc: {
                                availableBalance: -toExpire,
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

        const balanceAfter = roundMoney(updatedAccount.availableBalance);
        const balanceBefore = roundMoney(balanceAfter + toExpire);
        const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");

        const expireCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            businessId: updatedAccount.businessid,
            currency: updatedAccount.currency,
            source: updatedAccount,
        });

        await WalletLedgerModel.create({
            ledgerId,
            accountId: updatedAccount.accountId,
            ownerid: updatedAccount.ownerid,
            businessid: updatedAccount.businessid,
            ...expireCurrencyMeta,
            customerid: updatedAccount.customerid ?? null,
            customerphone: updatedAccount.customerphone,
            type: "expire",
            amountDelta: -toExpire,
            balanceBefore,
            balanceAfter,
            remainingBatchAmount: 0,
            expiresAt: null,
            channel: "cron",
            reason: "Cashback batch expired",
            createdAt: nowIso,
        });

        await syncOwnerCustomerWalletBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid,
            customerphone: updatedAccount.customerphone,
            availableBalance: updatedAccount.availableBalance,
        }).catch(() => { });

        expiredAccounts += 1;
        expiredAmount = roundMoney(expiredAmount + toExpire);
    }

    return { expiredAccounts, expiredAmount };
};

/**
 * Sends 7-day Expiring-Soon Cashback alerts (Email + FCM Push) using `expiryWarningSent` deduplication.
 */
const sendCashbackExpiringSoonRemindersForOwner = async ({
    owner,
    ownerDbConnection,
    customerDb = null,
    bizMetaMap = new Map(),
    currencyMetaMap = new Map(),
    nowDate = new Date(),
    emailFn = sendCashbackEventEmail,
    notifyFn = notifyCustomerOnCashbackWalletEvent,
}) => {
    if (!ownerDbConnection) return { remindersSent: 0 };

    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const nowIso = nowDate.toISOString();
    const plus7dIso = new Date(nowDate.getTime() + SEVEN_DAYS_MS).toISOString();

    const expiringBatches = await WalletLedgerModel.find({
        ownerid: Number(owner.ownerid),
        remainingBatchAmount: { $gt: 0 },
        expiryWarningSent: { $ne: true },
        expiresAt: { $gt: nowIso, $lte: plus7dIso },
    })
        .sort({ expiresAt: 1, ledgerId: 1 })
        .select("_id accountId businessid customerphone currency remainingBatchAmount expiresAt")
        .lean();

    const grouped = new Map();
    for (const batch of expiringBatches) {
        const phoneKey = normalizePhoneDigits(batch.customerphone);
        if (!batch.accountId && !phoneKey) continue;
        const batchCurr = String(batch.currency || "").trim().toUpperCase();
        const mapKey = batch.accountId != null
            ? `acc::${batch.accountId}`
            : `${batch.businessid}::${phoneKey}::${batchCurr}`;
        if (!grouped.has(mapKey)) {
            grouped.set(mapKey, {
                accountId: batch.accountId ?? null,
                businessid: Number(batch.businessid),
                phoneKey,
                currency: batchCurr,
                batchIds: [],
                amount: 0,
                earliestExpiry: batch.expiresAt,
            });
        }
        const entry = grouped.get(mapKey);
        entry.batchIds.push(batch._id);
        entry.amount = roundMoney(entry.amount + Math.max(0, Number(batch.remainingBatchAmount || 0)));
        if (batch.expiresAt && (!entry.earliestExpiry || batch.expiresAt < entry.earliestExpiry)) {
            entry.earliestExpiry = batch.expiresAt;
        }
    }

    let remindersSent = 0;

    for (const info of grouped.values()) {
        if (info.amount <= 0 || info.batchIds.length === 0) continue;

        const updateRes = await WalletLedgerModel.updateMany(
            { _id: { $in: info.batchIds }, expiryWarningSent: { $ne: true } },
            { $set: { expiryWarningSent: true } }
        );
        const modifiedCount = updateRes?.modifiedCount ?? updateRes?.nModified ?? 0;
        if (modifiedCount <= 0) continue;

        const acc = info.accountId != null
            ? await CustomerWalletAccountModel.findOne({
                accountId: Number(info.accountId),
                businessid: info.businessid,
            }).lean()
            : await CustomerWalletAccountModel.findOne({
                businessid: info.businessid,
                customerphone: info.phoneKey,
                ...(info.currency ? { currency: info.currency } : {}),
            }).lean();
        if (!acc || roundMoney(acc.availableBalance || 0) <= 0) continue;

        const expiringAmt = roundMoney(Math.min(info.amount, Number(acc.availableBalance || 0)));
        if (expiringAmt <= 0) continue;

        const accCurrency = String(acc.currency || info.currency || "").trim().toUpperCase();
        const bizMeta = bizMetaMap.get(info.businessid) || {
            businessName: "Restaurant",
            currencySymbol: "$",
            decimal: 2,
        };
        const currMeta = accCurrency ? currencyMetaMap.get(`${info.businessid}::${accCurrency}`) || currencyMetaMap.get(accCurrency) : null;
        const meta = {
            businessName: bizMeta.businessName || "Restaurant",
            currencySymbol: currMeta?.currencySymbol || bizMeta.currencySymbol || "$",
            decimal: currMeta?.decimal ?? bizMeta.decimal ?? 2,
        };
        const expiryLabel = info.earliestExpiry ? String(info.earliestExpiry).slice(0, 10) : "";
        const email = await resolveCustomerEmailForWallet({
            ownerDbConnection,
            customerDb,
            account: acc,
        });

        await Promise.allSettled([
            notifyFn({
                account: acc,
                eventType: "wallet_expiring_soon",
                amountLabel: formatMoneyLabel(expiringAmt, meta.currencySymbol, meta.decimal),
                balanceLabel: formatMoneyLabel(acc.availableBalance, meta.currencySymbol, meta.decimal),
                businessName: meta.businessName,
                expiryLabel,
                owner,
                ownerDbConnection,
                customerDb,
            }),
            email
                ? emailFn({
                    to: email,
                    customerName: acc.customername || "Guest",
                    businessName: meta.businessName,
                    amount: expiringAmt,
                    availableBalance: acc.availableBalance,
                    currencySymbol: meta.currencySymbol,
                    decimal: meta.decimal,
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
 * Orchestrates all Cashback Cron tasks for one Owner DB when `modules.cashback` is active.
 */
const processOwnerCashbackCron = async ({
    owner,
    ownerDbConnection,
    customerDb = null,
    nowDate = new Date(),
}) => {
    const summary = {
        expiredCashbackAccounts: 0,
        expiredCashbackAmount: 0,
        cashbackRemindersSent: 0,
    };

    if (!ownerDbConnection) return summary;

    const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", BusinessSchema);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);

    const [businesses, branches] = await Promise.all([
        BusinessModel.find({ ownerid: Number(owner.ownerid) }).select("businessid businessname").lean(),
        BranchModel.find({ ownerid: Number(owner.ownerid) }).select("businessid currency currencysymbol decimal").lean(),
    ]);

    const bizMetaMap = new Map();
    const currencyMetaMap = new Map();
    for (const br of branches) {
        const code = String(br?.currency || "").trim().toUpperCase();
        if (!code) continue;
        const metaObj = {
            currencySymbol: br.currencysymbol || "$",
            decimal: br.decimal ?? 2,
        };
        if (!currencyMetaMap.has(`${br.businessid}::${code}`)) {
            currencyMetaMap.set(`${br.businessid}::${code}`, metaObj);
        }
        if (!currencyMetaMap.has(code)) {
            currencyMetaMap.set(code, metaObj);
        }
    }
    for (const biz of businesses) {
        const br = branches.find((b) => Number(b.businessid) === Number(biz.businessid)) || branches[0];
        bizMetaMap.set(Number(biz.businessid), {
            businessName: biz.businessname || "Restaurant",
            currencySymbol: br?.currencysymbol || "$",
            decimal: br?.decimal ?? 2,
        });
    }

    const cbExpRes = await expireOverdueCashbackForOwner({
        owner,
        ownerDbConnection,
        nowDate,
    });
    summary.expiredCashbackAccounts += cbExpRes.expiredAccounts;
    summary.expiredCashbackAmount = roundMoney(summary.expiredCashbackAmount + cbExpRes.expiredAmount);

    const remRes = await sendCashbackExpiringSoonRemindersForOwner({
        owner,
        ownerDbConnection,
        customerDb,
        bizMetaMap,
        currencyMetaMap,
        nowDate,
    });
    summary.cashbackRemindersSent += remRes.remindersSent;

    return summary;
};

/**
 * Hourly background sweep across all active owner tenants with `modules.cashback`.
 */
const runCashbackCron = async (mainDB, { nowDate = new Date() } = {}) => {
    if (!mainDB || isCronRunning) return { skipped: true };
    isCronRunning = true;

    const summary = {
        ownersChecked: 0,
        expiredCashbackAccounts: 0,
        expiredCashbackAmount: 0,
        cashbackRemindersSent: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName subdomain")
                .lean()
        );
        const customerDb = getCustomerDBConnection();

        for (const owner of owners) {
            try {
                const cashbackEnabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "cashback")
                );
                if (!cashbackEnabled) continue;

                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const ownerRes = await processOwnerCashbackCron({
                    owner,
                    ownerDbConnection,
                    customerDb,
                    nowDate,
                });

                summary.expiredCashbackAccounts += ownerRes.expiredCashbackAccounts;
                summary.expiredCashbackAmount = roundMoney(summary.expiredCashbackAmount + ownerRes.expiredCashbackAmount);
                summary.cashbackRemindersSent += ownerRes.cashbackRemindersSent;
            } catch (ownerErr) {
                console.error(`[CashbackCron] Error processing owner #${owner?.ownerid}:`, ownerErr.message || ownerErr);
            }
        }
    } catch (err) {
        console.error("[CashbackCron] Fatal sweep error:", err.message || err);
    } finally {
        isCronRunning = false;
    }

    return summary;
};

/**
 * Registers the periodic background sweep for rolling FIFO cashback expiry
 * and 7-day expiring-soon alerts.
 */
const startCashbackCron = (mainDB) => {
    if (!mainDB || intervalHandle || process.env.DISABLE_CASHBACK_CRON === "true") return;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:cashback_hourly", 30 * 60 * 1000, () =>
            runCashbackCron(mainDB)
        ).catch(() => {});

    const initialTimer = setTimeout(runLocked, 35000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, ONE_HOUR_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();
};

module.exports = {
    startCashbackCron,
};
