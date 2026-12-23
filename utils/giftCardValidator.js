"use strict";

const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { encryptSecret, decryptSecret } = require("./cryptoSecretHelper");
const {
    roundMoney,
    getGiftCardModels,
    getNextGiftCardSequence,
    normalizeGiftCardCode,
    formatMaskedGiftCardCode,
    hashGiftCardCode,
    generateUniqueGiftCardCode,
    createSignedGiftCardQrPayload,
    parseAndVerifyGiftCardQrPayload,
    computeGiftCardExpiresAtIso,
} = require("./giftCardHelpers");
const { resolveTenantCurrencyMeta } = require("./currencyMetaHelper");

/**
 * Normalizes single-card or multi-card request inputs into a uniform array.
 * Supports `giftCards`, `giftCardPayments`, or top-level `giftCardCode` / `giftCardQrToken` / `giftCardId`.
 */
const normalizeGiftCardInputs = (reqBody = {}, explicitCards = null) => {
    const rawList = Array.isArray(explicitCards)
        ? explicitCards
        : Array.isArray(reqBody?.giftCards)
            ? reqBody.giftCards
            : Array.isArray(reqBody?.giftCardPayments)
                ? reqBody.giftCardPayments
                : [];

    const normalized = [];
    for (const entry of rawList) {
        if (!entry || typeof entry !== "object") continue;
        const code = String(entry.code || entry.cardCode || entry.giftCardCode || "").trim();
        const qrToken = String(entry.qrToken || entry.giftCardQrToken || "").trim();
        const giftCardId = entry.giftCardId != null && Number.isFinite(Number(entry.giftCardId))
            ? Number(entry.giftCardId)
            : null;
        const amount = entry.amount != null
            ? roundMoney(entry.amount)
            : entry.amountApplied != null
                ? roundMoney(entry.amountApplied)
                : null;
        if (!code && !qrToken && giftCardId == null) continue;
        normalized.push({ code, qrToken, giftCardId, amount });
    }

    if (normalized.length === 0 && reqBody && typeof reqBody === "object") {
        const singleCode = String(reqBody.giftCardCode || reqBody.giftcardCode || "").trim();
        const singleQr = String(reqBody.giftCardQrToken || reqBody.giftcardQrToken || "").trim();
        const singleId = reqBody.giftCardId != null && Number.isFinite(Number(reqBody.giftCardId))
            ? Number(reqBody.giftCardId)
            : null;
        if (singleCode || singleQr || singleId != null) {
            normalized.push({
                code: singleCode,
                qrToken: singleQr,
                giftCardId: singleId,
                amount: reqBody.giftCardAmount != null ? roundMoney(reqBody.giftCardAmount) : null,
            });
        }
    }

    return normalized;
};

/**
 * Resolves a GiftCard document by giftCardId, signed QR payload, or plaintext code hash.
 */
const findGiftCardForRedemption = async (GiftCardModel, businessId, input = {}) => {
    const bizNum = Number(businessId);
    if (!Number.isFinite(bizNum)) return null;

    if (input.giftCardId != null && Number.isFinite(Number(input.giftCardId))) {
        return GiftCardModel.findOne({
            businessid: bizNum,
            giftCardId: Number(input.giftCardId),
        });
    }

    if (input.qrToken) {
        const parsed = parseAndVerifyGiftCardQrPayload(input.qrToken);
        if (parsed && Number(parsed.businessid) === bizNum) {
            return GiftCardModel.findOne({
                businessid: bizNum,
                giftCardId: Number(parsed.giftCardId),
            });
        }
        return GiftCardModel.findOne({
            businessid: bizNum,
            qrToken: String(input.qrToken).trim(),
        });
    }

    if (input.code) {
        const codeHash = hashGiftCardCode(input.code);
        if (!codeHash) return null;
        return GiftCardModel.findOne({
            businessid: bizNum,
            cardCodeHash: codeHash,
        });
    }

    return null;
};

const GIFT_CARD_STATUS_REASON_MAP = {
    pending_payment: "Gift card payment is still pending confirmation.",
    frozen: "This gift card is currently frozen.",
    depleted: "Gift card has zero remaining balance.",
    expired: "Gift card has expired.",
    cancelled: "This gift card has been cancelled.",
};

/**
 * Checks if a gift card is expired, non-active (cancelled/frozen/pending), or has zero balance.
 */
const resolveGiftCardInactiveReason = (card) => {
    if (!card) return { status: "not_found", message: "Gift card not found." };
    if (card.expiresAt) {
        const expMs = new Date(card.expiresAt).getTime();
        if (Number.isFinite(expMs) && expMs <= Date.now()) {
            return { status: "expired", message: GIFT_CARD_STATUS_REASON_MAP.expired };
        }
    }
    if (card.status !== "active") {
        return {
            status: card.status || "inactive",
            message: GIFT_CARD_STATUS_REASON_MAP[card.status] || "Gift card is not active.",
        };
    }
    if (roundMoney(card.currentBalance) <= 0) {
        return { status: "depleted", message: GIFT_CARD_STATUS_REASON_MAP.depleted };
    }
    return null;
};

/**
 * Validates one or more Gift Cards against subscription, setting, branch, currency,
 * expiry, status, PIN, and available balance, computing exact amounts to apply.
 */
const validateGiftCardRedemption = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    businessId,
    currency = "",
    reqBody = {},
    cardsInput = null,
    orderTotalBeforeGiftCard = 0,
    channel = "",
}) => {
    const normalizedInputs = normalizeGiftCardInputs(reqBody, cardsInput);
    if (normalizedInputs.length === 0) {
        return { valid: true, applied: false, totalApplied: 0, cards: [] };
    }

    const isCustomerOnlineChannel = ["website", "user_website", "user_app"].includes(
        String(channel || "").trim().toLowerCase()
    );
    if (isCustomerOnlineChannel && normalizedInputs.length > 1) {
        return {
            valid: false,
            statusCode: 400,
            message: "Only one gift card can be applied per order.",
        };
    }

    if (!ownerDbConnection || !Number.isFinite(Number(businessId))) {
        return { valid: false, statusCode: 400, message: "Invalid business context for gift card validation." };
    }

    if (adminDb && ownerId != null) {
        const moduleActive = await isOwnerModuleEnabled(adminDb, ownerId, "giftcards");
        if (!moduleActive) {
            return {
                valid: false,
                statusCode: 403,
                message: "Gift Cards module is not active in your subscription plan.",
            };
        }
    }

    const { GiftCardSettingModel, GiftCardModel } = getGiftCardModels(ownerDbConnection);
    const bizNum = Number(businessId);

    const setting = await GiftCardSettingModel.findOne({ businessid: bizNum }).lean();
    if (setting && setting.status === false) {
        return {
            valid: false,
            statusCode: 400,
            message: "Gift Cards are currently disabled for this business.",
        };
    }

    const targetCurrency = String(currency || "").trim().toUpperCase();
    let remainingPayable = Math.max(0, roundMoney(orderTotalBeforeGiftCard));

    if (remainingPayable <= 0) {
        return {
            valid: false,
            statusCode: 400,
            message: "Payable order total is already zero; gift card cannot be applied.",
        };
    }

    const requireQrOnly = ["pos", "public_pos", "employee_app", "kiosk"].includes(
        String(channel || "").trim().toLowerCase()
    );
    const seenCardIds = new Set();
    const resolvedCards = [];
    let totalApplied = 0;

    for (const input of normalizedInputs) {
        if (input.amount != null && (!Number.isFinite(input.amount) || input.amount < 0)) {
            return { valid: false, statusCode: 400, message: "Invalid gift card amount specified." };
        }

        let effectiveInput = input;
        if (requireQrOnly) {
            const parsedQr = input.qrToken ? parseAndVerifyGiftCardQrPayload(input.qrToken) : null;
            if (!parsedQr || Number(parsedQr.businessid) !== bizNum) {
                return {
                    valid: false,
                    statusCode: 400,
                    message: "Please scan the gift card QR code to apply it.",
                };
            }
            effectiveInput = { ...input, qrToken: parsedQr.qrToken, code: "", giftCardId: null };
        }

        const card = await findGiftCardForRedemption(GiftCardModel, bizNum, effectiveInput);
        if (!card) {
            return { valid: false, statusCode: 404, message: "Gift card not found." };
        }

        if (seenCardIds.has(card.giftCardId)) {
            return {
                valid: false,
                statusCode: 400,
                message: `Duplicate gift card (${card.maskedCode}) in payment request.`,
            };
        }
        seenCardIds.add(card.giftCardId);

        if (card.expiresAt) {
            const expMs = new Date(card.expiresAt).getTime();
            if (Number.isFinite(expMs) && expMs <= Date.now()) {
                if (card.status === "active") {
                    await GiftCardModel.updateOne(
                        { _id: card._id },
                        { $set: { status: "expired", updatedAt: new Date().toISOString() } }
                    ).catch(() => { });
                }
                return { valid: false, statusCode: 400, message: "Gift card has expired." };
            }
        }

        if (card.status !== "active") {
            return {
                valid: false,
                statusCode: 400,
                message: GIFT_CARD_STATUS_REASON_MAP[card.status] || "Gift card is not active.",
            };
        }

        const cardCurrency = String(card.currency || "").trim().toUpperCase();
        if (targetCurrency && cardCurrency && cardCurrency !== targetCurrency) {
            return {
                valid: false,
                statusCode: 400,
                message: `Gift card currency (${cardCurrency}) does not match order currency (${targetCurrency}).`,
            };
        }

        const available = Math.max(0, roundMoney(card.currentBalance));
        if (available <= 0) {
            return { valid: false, statusCode: 400, message: "Gift card has insufficient balance." };
        }

        if (input.amount != null && input.amount > available + 0.001) {
            return {
                valid: false,
                statusCode: 400,
                message: `Requested amount exceeds gift card balance (${available.toFixed(2)}).`,
            };
        }

        if (remainingPayable <= 0) {
            return {
                valid: false,
                statusCode: 400,
                message: "Order balance is already covered before applying this gift card.",
            };
        }

        const desiredAmount = input.amount != null && input.amount > 0
            ? Math.min(input.amount, available, remainingPayable)
            : Math.min(available, remainingPayable);
        const appliedAmount = roundMoney(desiredAmount);

        if (appliedAmount <= 0) continue;

        remainingPayable = roundMoney(Math.max(0, remainingPayable - appliedAmount));
        totalApplied = roundMoney(totalApplied + appliedAmount);
        resolvedCards.push({
            card: card.toObject ? card.toObject() : card,
            giftCardId: card.giftCardId,
            cardNumberLast4: card.cardNumberLast4 || "",
            maskedCode: card.maskedCode || formatMaskedGiftCardCode(card.cardNumberLast4),
            amountApplied: appliedAmount,
        });
    }

    return {
        valid: true,
        applied: totalApplied > 0 && resolvedCards.length > 0,
        totalApplied,
        cards: resolvedCards,
    };
};

/**
 * Atomically deducts `amountToRedeem` from one GiftCard using conditional `$gte`,
 * transitions `currentBalance === 0` -> `"depleted"`, and writes an immutable `"redeem"` ledger row.
 */
const redeemGiftCardAtomic = async ({
    ownerDbConnection,
    card,
    amountToRedeem,
    orderId = "",
    orderno = null,
    branchId = null,
    channel = "",
    employeeId = null,
    employeeName = "",
    reason = "",
    session = null,
}) => {
    const amt = roundMoney(amountToRedeem);
    if (!ownerDbConnection || !card || amt <= 0) {
        return { success: false, message: "Invalid gift card redemption parameters." };
    }

    const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
    const nowIso = new Date().toISOString();

    const updatedCard = await GiftCardModel.findOneAndUpdate(
        {
            giftCardId: Number(card.giftCardId),
            businessid: Number(card.businessid),
            status: "active",
            currentBalance: { $gte: amt },
        },
        {
            $inc: {
                currentBalance: -amt,
                totalRedeemed: amt,
            },
            $set: {
                updatedAt: nowIso,
            },
        },
        { new: true, ...(session ? { session } : {}) }
    );

    if (!updatedCard) {
        return {
            success: false,
            message: "Gift card balance changed or is no longer active (concurrent redemption conflict).",
        };
    }

    const cleanedBalance = Math.max(0, roundMoney(updatedCard.currentBalance));
    if (cleanedBalance !== Number(updatedCard.currentBalance) || cleanedBalance <= 0.0001) {
        const targetStatus = cleanedBalance <= 0.0001 ? "depleted" : updatedCard.status;
        await GiftCardModel.updateOne(
            { _id: updatedCard._id },
            {
                $set: {
                    currentBalance: cleanedBalance <= 0.0001 ? 0 : cleanedBalance,
                    status: targetStatus,
                    updatedAt: nowIso,
                },
            },
            session ? { session } : undefined
        );
        updatedCard.currentBalance = cleanedBalance <= 0.0001 ? 0 : cleanedBalance;
        updatedCard.status = targetStatus;
    }

    const balanceAfter = roundMoney(updatedCard.currentBalance);
    const balanceBefore = roundMoney(balanceAfter + amt);
    const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");

    const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId: branchId ?? updatedCard.issuedBranchId,
        businessId: updatedCard.businessid,
        currency: updatedCard.currency,
        source: updatedCard,
    });

    const ledgerDoc = {
        ledgerId,
        giftCardId: updatedCard.giftCardId,
        ownerid: updatedCard.ownerid,
        businessid: updatedCard.businessid,
        branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        ...currencyMeta,
        transactionType: "redeem",
        amount: amt,
        balanceBefore,
        balanceAfter,
        orderId: orderId ? String(orderId) : "",
        orderno: orderno != null ? Number(orderno) : null,
        channel: String(channel || "").trim(),
        employeeId: employeeId != null ? Number(employeeId) : null,
        employeeName: String(employeeName || "").trim(),
        reason: reason || (orderno != null ? `Redeemed on Order #${orderno}` : "Redeemed at checkout"),
        createdAt: nowIso,
    };
    if (session) {
        await GiftCardLedgerModel.create([ledgerDoc], { session });
    } else {
        await GiftCardLedgerModel.create(ledgerDoc);
    }

    return {
        success: true,
        card: updatedCard.toObject ? updatedCard.toObject() : updatedCard,
        ledgerId,
        amountApplied: amt,
    };
};

/**
 * Atomically deducts all validated gift cards for an order, rolling back earlier cards
 * in the batch if any subsequent card hits a concurrent balance conflict.
 */
const redeemGiftCardsBatchAtomic = async ({
    ownerDbConnection,
    cards = [],
    orderId = "",
    orderno = null,
    branchId = null,
    channel = "",
    employeeId = null,
    employeeName = "",
    session = null,
}) => {
    const redeemed = [];
    for (const item of cards) {
        const res = await redeemGiftCardAtomic({
            ownerDbConnection,
            card: item.card,
            amountToRedeem: item.amountApplied,
            orderId,
            orderno,
            branchId,
            channel,
            employeeId,
            employeeName,
            session,
        });
        if (!res.success) {
            if (!session && redeemed.length > 0) {
                await releaseGiftCardAtomic({
                    ownerDbConnection,
                    giftCardPayments: redeemed,
                    orderId,
                    orderno,
                    branchId,
                    channel,
                    employeeId,
                    employeeName,
                    reason: "Split gift card batch rollback",
                    isRefund: false,
                }).catch(() => { });
            }
            return { success: false, message: res.message || "Failed to redeem gift card." };
        }
        redeemed.push({
            giftCardId: item.giftCardId,
            cardNumberLast4: item.cardNumberLast4,
            amountApplied: res.amountApplied,
            ledgerId: res.ledgerId,
        });
    }

    return {
        success: true,
        redeemed,
        totalApplied: roundMoney(redeemed.reduce((s, r) => s + Number(r.amountApplied || 0), 0)),
    };
};

const linkGiftCardRedemptionToOrder = async (
    ownerDbConnection,
    ledgerIds = [],
    { orderId = "", orderno = null, branchid = null } = {}
) => {
    if (!ownerDbConnection || !Array.isArray(ledgerIds) || ledgerIds.length === 0) return null;
    const { GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
    const cleanIds = ledgerIds.map(Number).filter(Number.isFinite);
    if (cleanIds.length === 0) return null;

    return GiftCardLedgerModel.updateMany(
        { ledgerId: { $in: cleanIds } },
        {
            $set: {
                ...(orderId ? { orderId: String(orderId) } : {}),
                ...(orderno != null ? { orderno: Number(orderno) } : {}),
                ...(branchid != null ? { branchid: Number(branchid) } : {}),
            },
        }
    );
};

/**
 * Restores gift card balances on order-save rollback OR order/KOT cancellation refund.
 * When `orderId` is supplied on a refund, inspects prior `"refund_credit"` ledger entries
 * to enforce strict idempotency so a gift card is never over-refunded.
 */
const releaseGiftCardAtomic = async ({
    ownerDbConnection,
    giftCardPayments = [],
    orderId = "",
    orderno = null,
    branchId = null,
    channel = "",
    employeeId = null,
    employeeName = "",
    reason = "Order refund/rollback",
    isRefund = false,
    maxRefundAmount = null,
    decimalPlaces = 2,
}) => {
    if (!ownerDbConnection || !Array.isArray(giftCardPayments) || giftCardPayments.length === 0) {
        return { releasedTotal: 0, restoredCards: [] };
    }

    const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);
    const nowIso = new Date().toISOString();
    const orderIdStr = orderId ? String(orderId) : "";

    let alreadyRefundedByCard = new Map();
    if (isRefund && orderIdStr) {
        const priorCredits = await GiftCardLedgerModel.find({
            orderId: orderIdStr,
            transactionType: "refund_credit",
        })
            .select("giftCardId amount")
            .lean();
        for (const entry of priorCredits) {
            const gId = Number(entry.giftCardId);
            const entryAmt = Math.max(0, Number(entry.amount) || 0);
            alreadyRefundedByCard.set(gId, roundMoney((alreadyRefundedByCard.get(gId) || 0) + entryAmt, decimalPlaces));
        }
    }

    let remainingCap = maxRefundAmount != null ? Math.max(0, roundMoney(maxRefundAmount, decimalPlaces)) : Infinity;
    let releasedTotal = 0;
    const restoredCards = [];

    for (const payment of giftCardPayments) {
        if (remainingCap <= 0) break;
        const gId = Number(payment?.giftCardId);
        const origApplied = Math.max(0, roundMoney(payment?.amountApplied || 0, decimalPlaces));
        if (!Number.isFinite(gId) || origApplied <= 0) continue;

        const alreadyDone = alreadyRefundedByCard.get(gId) || 0;
        const refundableForCard = roundMoney(Math.max(0, origApplied - alreadyDone), decimalPlaces);
        if (refundableForCard <= 0) continue;

        const creditAmt = roundMoney(Math.min(refundableForCard, remainingCap), decimalPlaces);
        if (creditAmt <= 0) continue;

        const existingCard = await GiftCardModel.findOne({ giftCardId: gId });
        if (!existingCard) continue;

        const nextStatus = existingCard.status === "depleted" ? "active" : existingCard.status;
        const incFields = {
            currentBalance: creditAmt,
        };
        if (!isRefund) {
            incFields.totalRedeemed = -Math.min(creditAmt, Math.max(0, roundMoney(existingCard.totalRedeemed || 0)));
        }

        const updatedCard = await GiftCardModel.findOneAndUpdate(
            { giftCardId: gId },
            {
                $inc: incFields,
                $set: {
                    status: nextStatus,
                    updatedAt: nowIso,
                },
            },
            { new: true }
        );
        if (!updatedCard) continue;

        const balanceAfter = roundMoney(updatedCard.currentBalance, decimalPlaces);
        const balanceBefore = roundMoney(Math.max(0, balanceAfter - creditAmt), decimalPlaces);
        const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");

        const currencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: branchId ?? updatedCard.issuedBranchId,
            businessId: updatedCard.businessid,
            currency: updatedCard.currency,
            source: updatedCard,
        });

        await GiftCardLedgerModel.create({
            ledgerId,
            giftCardId: updatedCard.giftCardId,
            ownerid: updatedCard.ownerid,
            businessid: updatedCard.businessid,
            branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : updatedCard.issuedBranchId ?? null,
            ...currencyMeta,
            transactionType: isRefund ? "refund_credit" : "release",
            amount: creditAmt,
            balanceBefore,
            balanceAfter,
            orderId: orderIdStr,
            orderno: orderno != null ? Number(orderno) : null,
            channel: String(channel || "").trim(),
            employeeId: employeeId != null ? Number(employeeId) : null,
            employeeName: String(employeeName || "").trim(),
            reason: String(reason || (isRefund ? "Gift card refund credit" : "Order rollback gift card release")).trim(),
            createdAt: nowIso,
        });

        releasedTotal = roundMoney(releasedTotal + creditAmt, decimalPlaces);
        remainingCap = remainingCap === Infinity ? Infinity : roundMoney(Math.max(0, remainingCap - creditAmt), decimalPlaces);
        restoredCards.push({
            giftCardId: gId,
            cardNumberLast4: existingCard.cardNumberLast4 || "",
            amountCredited: creditAmt,
            balanceAfter,
            ledgerId,
        });
    }

    return { releasedTotal, restoredCards };
};

/**
 * Dispatches immediate gift delivery notification after purchase finalization.
 * Fails gracefully if Phase 6 email template service is not yet created or mail fails.
 */
const dispatchGiftCardDeliveryIfDue = async ({
    ownerDbConnection,
    owner,
    cardDoc,
    plainCode = "",
}) => {
    if (!cardDoc) return { dispatched: false };

    let resolvedPlain = String(plainCode || "").trim();
    if (!resolvedPlain && cardDoc.encryptedCardCode) {
        try {
            resolvedPlain = decryptSecret(cardDoc.encryptedCardCode);
        } catch {
            resolvedPlain = "";
        }
    }

    let dispatched = false;
    try {
        const emailSvc = require("./giftCardEmailService");
        if (typeof emailSvc?.sendGiftCardVoucherEmail === "function") {
            await emailSvc.sendGiftCardVoucherEmail({
                ownerDbConnection,
                owner,
                giftCard: cardDoc,
                plainCode: resolvedPlain,
            });
            dispatched = true;
        }
    } catch {
        // Non-blocking notification failure.
    }

    const { GiftCardModel } = getGiftCardModels(ownerDbConnection);
    await GiftCardModel.updateOne(
        { _id: cardDoc._id, deliveryStatus: "pending" },
        { $set: { deliveryStatus: "sent", encryptedCardCode: "", updatedAt: new Date().toISOString() } }
    ).catch(() => { });

    return { dispatched };
};

/**
 * Finalizes `purpose === "gift_card_purchase"` idempotently inside `finalizeTransactionByPurpose`.
 * Supports activating an existing `pending_payment` GiftCard OR creating one from `pendingPayload`.
 */
const finalizeGiftCardPurchaseTransaction = async ({
    owner,
    ownerDbConnection,
    txn,
    verificationResult = {},
}) => {
    const { GiftCardModel, GiftCardSettingModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);

    if (txn.status === "paid" && txn.targetEntityId) {
        const existingCard = await GiftCardModel.findOne({
            giftCardId: Number(txn.targetEntityId),
            businessid: Number(txn.businessid),
        });
        return {
            alreadyProcessed: true,
            giftCard: existingCard,
            transaction: txn,
        };
    }

    const nowIso = new Date().toISOString();
    const pending = txn.pendingPayload || {};
    const targetCardId = pending.giftCardId != null
        ? Number(pending.giftCardId)
        : (txn.targetEntityId && Number.isFinite(Number(txn.targetEntityId)) ? Number(txn.targetEntityId) : null);

    let cardDoc = targetCardId != null
        ? await GiftCardModel.findOne({ giftCardId: targetCardId, businessid: Number(txn.businessid) })
        : null;

    let generatedPlainCode = String(pending.plainCode || "").trim();

    if (cardDoc) {
        if (cardDoc.status === "pending_payment") {
            cardDoc.status = "active";
            cardDoc.paymentTransactionId = txn.transactionRef;
            cardDoc.deliveryStatus = cardDoc.deliveryStatus === "claimed" ? "claimed" : "pending";
            cardDoc.updatedAt = nowIso;
            await cardDoc.save();
        }
    } else {
        const setting = await GiftCardSettingModel.findOne({ businessid: Number(txn.businessid) }).lean();
        const { plainCode, cardNumberLast4, cardCodeHash, maskedCode } = await generateUniqueGiftCardCode(GiftCardModel);
        generatedPlainCode = plainCode;

        const giftCardId = await getNextGiftCardSequence(GiftCardModel, "giftCardId");
        const initialAmount = roundMoney(pending.amount ?? pending.initialAmount ?? txn.amount);
        const qrToken = createSignedGiftCardQrPayload({
            ownerid: txn.ownerid,
            businessid: txn.businessid,
            giftCardId,
        });
        const expiryDays = pending.expiryDays != null ? Number(pending.expiryDays) : Number(setting?.expiryDays || 0);

        let encryptedCardCode = "";
        if (plainCode) {
            try {
                encryptedCardCode = encryptSecret(plainCode);
            } catch {
                encryptedCardCode = "";
            }
        }

        const cardCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: txn.branchid,
            businessId: txn.businessid,
            currency: txn.currency || pending.currency || "USD",
            source: txn,
        });

        cardDoc = await GiftCardModel.create({
            giftCardId,
            ownerid: Number(txn.ownerid),
            businessid: Number(txn.businessid),
            issuedBranchId: txn.branchid != null ? Number(txn.branchid) : null,
            cardNumberLast4,
            cardCodeHash,
            maskedCode,
            qrToken,
            encryptedCardCode,
            ...cardCurrencyMeta,
            initialAmount,
            currentBalance: initialAmount,
            totalRedeemed: 0,
            purchaserCustomerId: txn.customerid ?? pending.purchaserCustomerId ?? null,
            purchaserName: txn.customername || pending.purchaserName || "",
            purchaserEmail: pending.purchaserEmail || "",
            purchaserPhone: txn.customerphone || pending.purchaserPhone || "",
            deliveryStatus: "pending",
            claimedByCustomerId: txn.customerid ?? pending.purchaserCustomerId ?? null,
            status: "active",
            paymentMethod: "Online",
            paymentTransactionId: txn.transactionRef,
            expiresAt: computeGiftCardExpiresAtIso(expiryDays),
            createdAt: nowIso,
            updatedAt: nowIso,
        });
    }

    const existingIssueLedger = await GiftCardLedgerModel.findOne({
        giftCardId: cardDoc.giftCardId,
        transactionType: "issue",
        paymentTransactionId: txn.transactionRef,
    }).lean();

    if (!existingIssueLedger) {
        const issueLedgerCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: cardDoc.issuedBranchId ?? txn.branchid,
            businessId: cardDoc.businessid,
            currency: cardDoc.currency || txn.currency || pending.currency,
            source: cardDoc,
        });
        const ledgerId = await getNextGiftCardSequence(GiftCardLedgerModel, "ledgerId");
        await GiftCardLedgerModel.create({
            ledgerId,
            giftCardId: cardDoc.giftCardId,
            ownerid: cardDoc.ownerid,
            businessid: cardDoc.businessid,
            branchid: cardDoc.issuedBranchId ?? (txn.branchid != null ? Number(txn.branchid) : null),
            ...issueLedgerCurrencyMeta,
            transactionType: "issue",
            amount: roundMoney(cardDoc.initialAmount),
            balanceBefore: 0,
            balanceAfter: roundMoney(cardDoc.currentBalance),
            channel: txn.channel || "website",
            paymentTransactionId: txn.transactionRef,
            reason: `Online gift card purchase (${txn.provider})`,
            createdAt: nowIso,
        });
    }

    await dispatchGiftCardDeliveryIfDue({
        ownerDbConnection,
        owner,
        cardDoc,
        plainCode: generatedPlainCode || normalizeGiftCardCode(pending.plainCode || ""),
    });

    txn.status = "paid";
    txn.providerOrderId = verificationResult.providerOrderId || txn.providerOrderId;
    txn.providerSessionId = verificationResult.providerSessionId || txn.providerSessionId;
    txn.providerPaymentId = verificationResult.providerPaymentId || txn.providerPaymentId;
    txn.targetEntityId = String(cardDoc.giftCardId);
    txn.failureReason = "";
    txn.updatedAt = nowIso;
    await txn.save();

    return {
        alreadyProcessed: false,
        giftCard: cardDoc,
        ...(generatedPlainCode ? { plainCode: generatedPlainCode } : {}),
        transaction: txn,
        owner,
    };
};

module.exports = {
    normalizeGiftCardInputs,
    findGiftCardForRedemption,
    resolveGiftCardInactiveReason,
    validateGiftCardRedemption,
    redeemGiftCardsBatchAtomic,
    linkGiftCardRedemptionToOrder,
    releaseGiftCardAtomic,
    dispatchGiftCardDeliveryIfDue,
    finalizeGiftCardPurchaseTransaction,
};
