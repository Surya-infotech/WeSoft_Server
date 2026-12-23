"use strict";

const Owner = require("../models/UserType/owner-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { withTransientMongoRetry } = require("../src/mongoConfig");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    getGiftCardModels,
    getNextGiftCardSequence,
    roundMoney,
} = require("./giftCardHelpers");
const { withCronLeaseLock } = require("./cronLeaseLock");
const { resolveTenantCurrencyMeta } = require("./currencyMetaHelper");

const ONE_HOUR_MS = 60 * 60 * 1000;

let isCronRunning = false;
let intervalHandle = null;

/**
 * Expires overdue active gift cards (`expiresAt <= nowDate`), clearing remaining balance,
 * marking `status: "expired"`, and appending an `"expire"` entry to GiftCardLedger.
 */
const expireOverdueGiftCardsForOwner = async ({
    owner,
    ownerDbConnection,
    nowDate = new Date(),
}) => {
    if (!ownerDbConnection) return { expiredCards: 0, expiredAmount: 0 };

    const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
    const nowIso = nowDate.toISOString();

    const overdueCards = await GiftCardModel.find({
        ownerid: Number(owner.ownerid),
        status: "active",
        expiresAt: { $ne: null, $nin: ["", null], $lte: nowIso },
    }).lean();

    let expiredCards = 0;
    let expiredAmount = 0;

    for (const card of overdueCards) {
        const balanceBefore = roundMoney(Math.max(0, Number(card.currentBalance || 0)));
        const claimed = await GiftCardModel.findOneAndUpdate(
            {
                _id: card._id,
                status: "active",
            },
            {
                $set: {
                    status: "expired",
                    currentBalance: 0,
                    updatedAt: nowIso,
                },
            },
            { new: false }
        ).lean();

        if (!claimed) continue;

        if (balanceBefore > 0) {
            const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
                branchId: claimed.issuedBranchId,
                businessId: claimed.businessid,
                currency: claimed.currency,
                source: claimed,
            });
            const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");
            await GiftCardLedgerModel.create({
                ledgerId,
                giftCardId: claimed.giftCardId,
                ownerid: claimed.ownerid,
                businessid: claimed.businessid,
                branchid: claimed.issuedBranchId ?? null,
                ...currencyMeta,
                transactionType: "expire",
                amount: balanceBefore,
                balanceBefore,
                balanceAfter: 0,
                channel: "cron",
                reason: "Gift card validity expired",
                createdAt: nowIso,
            });
            expiredAmount = roundMoney(expiredAmount + balanceBefore);
        }

        expiredCards += 1;
    }

    return { expiredCards, expiredAmount };
};

/**
 * Hourly background sweep across all active owner tenants with `modules.giftcards`.
 */
const runGiftCardCron = async (mainDB, { nowDate = new Date() } = {}) => {
    if (!mainDB || isCronRunning) return { skipped: true };
    isCronRunning = true;

    const summary = {
        ownersChecked: 0,
        expiredGiftCards: 0,
        expiredGiftCardAmount: 0,
    };

    try {
        const owners = await withTransientMongoRetry(() =>
            Owner(mainDB)
                .find({ dbName: { $exists: true, $nin: [null, ""] } })
                .select("ownerid dbName subdomain")
                .lean()
        );

        for (const owner of owners) {
            try {
                const giftCardsEnabled = await withTransientMongoRetry(() =>
                    isOwnerModuleEnabled(mainDB, owner.ownerid, "giftcards")
                );
                if (!giftCardsEnabled) continue;

                summary.ownersChecked += 1;
                const ownerDbConnection = await withTransientMongoRetry(() => getDatabaseConnection(owner.dbName));
                const gcExpRes = await expireOverdueGiftCardsForOwner({
                    owner,
                    ownerDbConnection,
                    nowDate,
                });

                summary.expiredGiftCards += gcExpRes.expiredCards;
                summary.expiredGiftCardAmount = roundMoney(summary.expiredGiftCardAmount + gcExpRes.expiredAmount);
            } catch (ownerErr) {
                console.error(`[GiftCardCron] Error processing owner #${owner?.ownerid}:`, ownerErr.message || ownerErr);
            }
        }
    } catch (err) {
        console.error("[GiftCardCron] Fatal sweep error:", err.message || err);
    } finally {
        isCronRunning = false;
    }

    return summary;
};

/**
 * Registers the periodic background sweep for gift card expiry.
 */
const startGiftCardCron = (mainDB) => {
    if (!mainDB || intervalHandle || process.env.DISABLE_GIFT_CARD_CRON === "true") return;

    const runLocked = () =>
        withCronLeaseLock(mainDB, "cron:giftcard_hourly", 30 * 60 * 1000, () =>
            runGiftCardCron(mainDB)
        ).catch(() => {});

    const initialTimer = setTimeout(runLocked, 30000);
    if (typeof initialTimer.unref === "function") initialTimer.unref();

    intervalHandle = setInterval(runLocked, ONE_HOUR_MS);
    if (typeof intervalHandle.unref === "function") intervalHandle.unref();
};

module.exports = {
    startGiftCardCron,
};
