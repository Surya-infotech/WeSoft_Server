"use strict";

const OrderSchema = require("../models/Owner/Home/Order-model");
const MembershipPlanSchema = require("../models/Owner/Marketing/membership-plan-model");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { notifyCustomerOnLoyaltyEvent } = require("./fcmNotificationService");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getRewardModels,
    normalizeChannelName,
    computeExpiresAtIso,
    resolveRewardProgramForScope,
    syncOwnerCustomerPointsBalance,
    getOrCreateRewardAccount,
    appendRewardLedgerEntry,
    consumeFifoPointsBatches,
    computePointsToEarn,
} = require("./rewardHelpers");

/**
 * Validates customer reward eligibility, redemption limits, stacking constraints,
 * channel restrictions, and calculates pre-tax loyalty discount.
 */
const validateAndComputeRewardRedemption = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    businessId,
    branchId = null,
    channel = "pos",
    subtotalBeforeLoyalty = 0,
    fullSubtotal = null,
    customerId = null,
    customerPhone = "",
    pointsToRedeem = 0,
    rewardId = "",
    hasCoupon = false,
    hasMembership = false,
    decimalPlaces = 2,
}) => {
    const cleanRewardId = String(rewardId || "").trim();
    const requestedPoints = Math.max(0, Math.round(Number(pointsToRedeem || 0)));

    if (!cleanRewardId && requestedPoints <= 0) {
        return { valid: true, eligible: false, pointsToRedeem: 0, discountAmount: 0 };
    }

    const normChannel = normalizeChannelName(channel);
    if (normChannel === "pos" || normChannel === "employee_app") {
        return {
            valid: false,
            eligible: false,
            statusCode: 403,
            message: "Loyalty points can only be redeemed on the Customer App or Ordering Website.",
        };
    }

    const dec = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    const isEnabled = await isOwnerModuleEnabled(adminDb, ownerId, "rewards");
    if (!isEnabled) {
        return {
            valid: false,
            eligible: false,
            statusCode: 403,
            message: "Loyalty rewards module is not enabled on your active subscription plan.",
        };
    }

    const scopeRes = await resolveRewardProgramForScope({
        ownerDbConnection,
        ownerId,
        businessId,
        branchId,
    });
    if (!scopeRes.eligible || !scopeRes.program) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Loyalty rewards program is not active for this business.",
        };
    }

    const program = scopeRes.program;
    if (hasCoupon && program.allowStackWithCoupon === false) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Loyalty rewards cannot be stacked with a promo coupon.",
        };
    }
    if (hasMembership && program.allowStackWithMembership === false) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Loyalty rewards cannot be stacked with a membership discount.",
        };
    }

    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const normalizedPhone = normalizePhoneDigits(customerPhone);
    const accountQuery = normalizedPhone
        ? { businessid: Number(businessId), customerphone: normalizedPhone }
        : (customerId != null && Number.isFinite(Number(customerId))
            ? { businessid: Number(businessId), customerid: Number(customerId) }
            : null);

    if (!accountQuery) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Customer phone number is required to redeem loyalty rewards.",
        };
    }

    let account = await CustomerRewardAccountModel.findOne(accountQuery).lean();
    if (!account && normalizedPhone) {
        const altQuery = buildPhoneLookupQuery(customerPhone, "customerphone");
        if (altQuery) {
            account = await CustomerRewardAccountModel.findOne({ businessid: Number(businessId), ...altQuery }).lean();
        }
    }

    const availablePoints = Math.max(0, Math.round(Number(account?.availablePoints || 0)));
    if (!account || availablePoints <= 0) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Customer does not have enough loyalty points.",
        };
    }

    const remainingSub = Math.max(0, Number(subtotalBeforeLoyalty || 0));
    const baseSubForCap = fullSubtotal != null ? Math.max(0, Number(fullSubtotal)) : remainingSub;
    if (remainingSub <= 0) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Order subtotal is already covered before applying loyalty rewards.",
        };
    }

    const maxPercentCap = Math.min(100, Math.max(0, Number(program.maxDiscountPercentOfSubtotal ?? 100)));
    const maxCapByPercent = parseFloat(((baseSubForCap * maxPercentCap) / 100).toFixed(dec));
    const maxAllowedDiscount = parseFloat(Math.min(remainingSub, maxCapByPercent > 0 || maxPercentCap === 0 ? maxCapByPercent : remainingSub).toFixed(dec));
    const maxPointsCap = Math.max(0, Math.round(Number(program.maxPointsPerOrder || 0)));

    let finalPointsToRedeem;
    let rawDiscount;
    const minPts = Math.max(0, Math.round(Number(program.minPointsToRedeem || 0)));
    if (requestedPoints < minPts) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: `Minimum ${minPts} points required to redeem.`,
        };
    }
    if (availablePoints < requestedPoints) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: `Insufficient points balance (available: ${availablePoints}).`,
        };
    }

    let usablePoints = requestedPoints;
    if (maxPointsCap > 0) {
        usablePoints = Math.min(usablePoints, maxPointsCap);
    }

    const unitPts = Math.max(1, Number(program.pointsPerDiscountUnit || 100));
    const unitValue = Math.max(0, Number(program.discountValuePerUnit || 0));
    if (unitValue <= 0) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Points conversion discount value is configured as 0.",
        };
    }

    rawDiscount = (usablePoints / unitPts) * unitValue;
    // Clamp points down cleanly if discount hits maxAllowedDiscount cap so points aren't wasted
    if (rawDiscount > maxAllowedDiscount && maxAllowedDiscount >= 0) {
        rawDiscount = maxAllowedDiscount;
        usablePoints = Math.min(usablePoints, Math.ceil((maxAllowedDiscount / unitValue) * unitPts));
    }
    if (usablePoints < minPts || usablePoints <= 0) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Order subtotal cap prevents redeeming the minimum required points.",
        };
    }
    finalPointsToRedeem = usablePoints;

    const discountAmount = parseFloat(Math.min(maxAllowedDiscount, Math.max(0, rawDiscount)).toFixed(dec));
    if (discountAmount <= 0) {
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: "Loyalty discount amount resolved to 0 for this order.",
        };
    }

    const loyaltySnapshot = {
        accountId: account.accountId,
        pointsRedeemed: finalPointsToRedeem,
        discountAmount,
        pointsEarned: 0,
        earnedPosted: false,
        earnedAt: "",
    };

    return {
        valid: true,
        eligible: true,
        program,
        account,
        pointsToRedeem: finalPointsToRedeem,
        discountAmount,
        allowStackWithCoupon: Boolean(program.allowStackWithCoupon),
        allowStackWithMembership: Boolean(program.allowStackWithMembership),
        loyaltySnapshot,
    };
};

/**
 * Atomically reserves/debits points using MongoDB conditional `$gte` guard,
 * consumes FIFO credit batches, writes immutable "redeem" ledger entry, and
 * mirrors balance to `OwnerCustomer.loyaltyPointsBalance`.
 */
const redeemPointsAtomic = async ({
    ownerDbConnection,
    account,
    businessId,
    pointsToRedeem,
    orderId = "",
    orderno = null,
    branchId = null,
    channel = "",
    rewardId = "",
    rewardTitle = "",
    employeeId = null,
    employeeName = "",
}) => {
    const pts = Math.max(0, Math.round(Number(pointsToRedeem || 0)));
    if (!ownerDbConnection || !account || pts <= 0) {
        return { success: false, message: "Invalid redemption parameters." };
    }

    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const nowIso = new Date().toISOString();

    const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
        {
            businessid: Number(businessId),
            customerphone: account.customerphone,
            availablePoints: { $gte: pts },
        },
        {
            $inc: {
                availablePoints: -pts,
                lifetimeRedeemed: pts,
            },
            $set: {
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true }
    ).lean();

    if (!updatedAccount) {
        return {
            success: false,
            message: "Insufficient loyalty points balance (concurrent redemption conflict).",
        };
    }

    await consumeFifoPointsBatches({
        ownerDbConnection,
        businessId,
        customerphone: updatedAccount.customerphone,
        customerid: updatedAccount.customerid,
        pointsToConsume: pts,
    });

    const ledgerDoc = await appendRewardLedgerEntry({
        ownerDbConnection,
        account: updatedAccount,
        branchid: branchId,
        type: "redeem",
        pointsDelta: -pts,
        balanceAfter: updatedAccount.availablePoints,
        remainingBatchPoints: 0,
        expiresAt: null,
        orderId,
        orderno,
        channel,
        rewardId,
        rewardTitle,
        reason: rewardTitle ? `Redeemed reward: ${rewardTitle}` : `Redeemed ${pts} points at checkout`,
        performedByEmployeeId: employeeId,
        performedByEmployeeName: employeeName,
    });

    await syncOwnerCustomerPointsBalance({
        ownerDbConnection,
        customerid: updatedAccount.customerid,
        customerphone: updatedAccount.customerphone,
        availablePoints: updatedAccount.availablePoints,
    }).catch(() => { });

    if (process.env.DISABLE_LOYALTY_PUSH !== "true") {
        void notifyCustomerOnLoyaltyEvent({
            account: updatedAccount,
            eventType: "reward_redeemed",
            points: pts,
            availablePoints: updatedAccount.availablePoints,
            orderno,
            rewardTitle,
            ownerDbConnection,
        }).catch(() => { });
    }

    return {
        success: true,
        account: updatedAccount,
        ledgerId: ledgerDoc.ledgerId,
        pointsRedeemed: pts,
        redeemedAt: nowIso,
    };
};

const linkRewardRedemptionToOrder = async (ownerDbConnection, ledgerId, { orderId = "", orderno = null, branchid = null } = {}) => {
    if (!ownerDbConnection || !ledgerId) return null;
    const { RewardLedgerModel } = getRewardModels(ownerDbConnection);
    return await RewardLedgerModel.findOneAndUpdate(
        { ledgerId: Number(ledgerId) },
        {
            $set: {
                ...(orderId ? { orderId: String(orderId) } : {}),
                ...(orderno != null ? { orderno: Number(orderno) } : {}),
                ...(branchid != null ? { branchid: Number(branchid) } : {}),
            },
        },
        { new: true }
    ).lean();
};

/**
 * Atomically releases previously redeemed points back to CustomerRewardAccount
 * on order failure, cancellation, or rollback. Idempotent per `orderId`.
 */
const releasePointsAtomic = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    branchId = null,
    customerid = null,
    customerphone = "",
    orderId = "",
    orderno = null,
    pointsToRelease = 0,
    channel = "",
    reason = "Order cancelled / payment rollback",
    employeeId = null,
    employeeName = "",
}) => {
    const pts = Math.max(0, Math.round(Number(pointsToRelease || 0)));
    if (!ownerDbConnection || pts <= 0) {
        return { released: false, pointsReleased: 0 };
    }

    const { CustomerRewardAccountModel, RewardLedgerModel } = getRewardModels(ownerDbConnection);
    if (orderId) {
        const alreadyReleased = await RewardLedgerModel.findOne({
            orderId: String(orderId),
            type: "release",
        }).lean();
        if (alreadyReleased) {
            return { released: false, alreadyReleased: true, pointsReleased: 0 };
        }
    }

    const account = await getOrCreateRewardAccount({
        ownerDbConnection,
        ownerId,
        businessId,
        branchId,
        customerid,
        customerphone,
    });
    if (!account) {
        return { released: false, pointsReleased: 0 };
    }

    const nowIso = new Date().toISOString();
    const decrementRedeemed = Math.min(Math.max(0, Number(account.lifetimeRedeemed || 0)), pts);
    const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
        { businessid: Number(businessId), customerphone: account.customerphone },
        {
            $inc: {
                availablePoints: pts,
                lifetimeRedeemed: -decrementRedeemed,
            },
            $set: {
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true }
    ).lean();

    if (!updatedAccount) {
        return { released: false, pointsReleased: 0 };
    }

    const scopeRes = await resolveRewardProgramForScope({
        ownerDbConnection,
        ownerId,
        businessId,
        branchId,
    }).catch(() => ({ program: null }));
    const expiresAt = computeExpiresAtIso(scopeRes?.program);

    await appendRewardLedgerEntry({
        ownerDbConnection,
        account: updatedAccount,
        branchid: branchId,
        type: "release",
        pointsDelta: pts,
        balanceAfter: updatedAccount.availablePoints,
        remainingBatchPoints: pts,
        expiresAt,
        orderId,
        orderno,
        channel,
        reason,
        performedByEmployeeId: employeeId,
        performedByEmployeeName: employeeName,
    });

    await syncOwnerCustomerPointsBalance({
        ownerDbConnection,
        customerid: updatedAccount.customerid,
        customerphone: updatedAccount.customerphone,
        availablePoints: updatedAccount.availablePoints,
    }).catch(() => { });

    return {
        released: true,
        pointsReleased: pts,
        account: updatedAccount,
    };
};

/**
 * Idempotently credits loyalty points on settled orders using an atomic
 * `earnedPosted: { $ne: true }` lock on `Order` so simultaneous payment/completion
 * callbacks never double-award points.
 */
const creditLoyaltyPointsIfEligible = async ({
    ownerDbConnection,
    adminDb = null,
    owner = null,
    order,
    customerDb = null,
}) => {
    if (!ownerDbConnection || !order?._id) {
        return { credited: false, pointsEarned: 0, reason: "invalid_context" };
    }

    const ownerStatusLower = String(order.orderstatus || "").trim().toLowerCase();
    const paymentStatusLower = String(order.paymentstatus || "").trim().toLowerCase();
    const isCompleted = ownerStatusLower === "completed" || ownerStatusLower === "complete" || ownerStatusLower === "delivered";
    const isPaid = paymentStatusLower === "paid";

    if (!isCompleted || !isPaid || order.loyalty?.earnedPosted) {
        return { credited: false, pointsEarned: 0, reason: "not_eligible_or_already_posted" };
    }

    const effectiveOwnerId = Number(owner?.ownerid ?? order.ownerid);
    const effectiveBusinessId = Number(order.businessid);
    if (!Number.isFinite(effectiveOwnerId) || !Number.isFinite(effectiveBusinessId)) {
        return { credited: false, pointsEarned: 0, reason: "invalid_ids" };
    }

    const isEnabled = await isOwnerModuleEnabled(adminDb, effectiveOwnerId, "rewards");
    if (!isEnabled) {
        return { credited: false, pointsEarned: 0, reason: "module_disabled" };
    }

    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
    const nowIso = new Date().toISOString();

    // Acquire idempotent atomic earn lock on the order before mutating points.
    // Initialize `loyalty` if null so nested `loyalty.*` updates do not fail with MongoDB PathNotViable.
    await OrderModel.updateOne(
        { _id: order._id, loyalty: null },
        { $set: { loyalty: {} } }
    );
    const lockedOrder = await OrderModel.findOneAndUpdate(
        {
            _id: order._id,
            "loyalty.earnedPosted": { $ne: true },
        },
        {
            $set: {
                "loyalty.earnedPosted": true,
                "loyalty.earnedAt": nowIso,
            },
        },
        { new: true }
    );

    if (!lockedOrder) {
        return { credited: false, pointsEarned: 0, reason: "already_posted" };
    }

    try {
        const channel = order.createdBy === "Customer" ? "website" : "pos";
        const scopeRes = await resolveRewardProgramForScope({
            ownerDbConnection,
            ownerId: effectiveOwnerId,
            businessId: effectiveBusinessId,
            branchId: order.branchid,
            channel: order.channel || channel,
            orderType: order.ordertype || "",
        });

        if (!scopeRes.eligible || !scopeRes.program) {
            await OrderModel.updateOne(
                { _id: order._id },
                { $set: { "loyalty.earnedPosted": false, "loyalty.earnedAt": "" } }
            );
            return { credited: false, pointsEarned: 0, reason: scopeRes.reason || "program_ineligible" };
        }
        const program = scopeRes.program;

        const account = await getOrCreateRewardAccount({
            ownerDbConnection,
            ownerId: effectiveOwnerId,
            businessId: effectiveBusinessId,
            branchId: order.branchid ?? null,
            customerid: order.customerid ?? null,
            customername: order.customername || "",
            customerphone: order.customerphone || order.phone || "",
        });

        if (!account) {
            await OrderModel.updateOne(
                { _id: order._id },
                { $set: { "loyalty.earnedPosted": false, "loyalty.earnedAt": "" } }
            );
            return { credited: false, pointsEarned: 0, reason: "no_customer_phone" };
        }

        let activeMembershipPlan = null;
        if (order.membership?.planid) {
            const MembershipPlanModel =
                ownerDbConnection.models.MembershipPlan ||
                ownerDbConnection.model("MembershipPlan", MembershipPlanSchema);
            activeMembershipPlan = await MembershipPlanModel.findOne({ planid: Number(order.membership.planid) }).lean();
        }

        const baseRes = computePointsToEarn({
            order,
            program,
            activeMembershipPlan,
        });

        const basePoints = Math.max(0, Number(baseRes.points || 0));
        const isFirstOrder = Math.max(0, Number(account.qualifyingOrdersCount || 0)) === 0;
        const firstOrderBonus = isFirstOrder ? Math.max(0, Math.round(Number(program.firstOrderBonusPoints || 0))) : 0;

        const newOrderCount = Math.max(0, Number(account.qualifyingOrdersCount || 0)) + 1;
        const everyN = Math.max(0, Math.round(Number(program.visitMilestoneEveryNOrders || 0)));
        const milestoneBonus =
            everyN > 0 && newOrderCount % everyN === 0
                ? Math.max(0, Math.round(Number(program.visitMilestoneBonusPoints || 0)))
                : 0;

        const totalGranted = basePoints + firstOrderBonus + milestoneBonus;
        const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
        const expiresAt = computeExpiresAtIso(program);

        const updatedAccount = await CustomerRewardAccountModel.findOneAndUpdate(
            { businessid: effectiveBusinessId, customerphone: account.customerphone },
            {
                $inc: {
                    availablePoints: totalGranted,
                    lifetimeEarned: totalGranted,
                    qualifyingOrdersCount: 1,
                },
                $set: {
                    lastActivityAt: nowIso,
                    updatedAt: nowIso,
                },
            },
            { new: true }
        ).lean();

        let runningBalance = updatedAccount
            ? Math.max(0, Math.round(Number(updatedAccount.availablePoints || 0)) - totalGranted)
            : Math.max(0, Math.round(Number(account.availablePoints || 0)));

        if (basePoints > 0) {
            runningBalance += basePoints;
            await appendRewardLedgerEntry({
                ownerDbConnection,
                account: updatedAccount || account,
                branchid: order.branchid,
                type: "earn",
                pointsDelta: basePoints,
                balanceAfter: runningBalance,
                remainingBatchPoints: basePoints,
                expiresAt,
                orderId: String(order._id),
                orderno: order.orderno ?? null,
                channel: order.createdBy || "",
                reason: `Earned on Order #${order.orderno || ""}`,
            });
        }
        if (firstOrderBonus > 0) {
            runningBalance += firstOrderBonus;
            await appendRewardLedgerEntry({
                ownerDbConnection,
                account: updatedAccount || account,
                branchid: order.branchid,
                type: "first_order_bonus",
                pointsDelta: firstOrderBonus,
                balanceAfter: runningBalance,
                remainingBatchPoints: firstOrderBonus,
                expiresAt,
                orderId: String(order._id),
                orderno: order.orderno ?? null,
                channel: order.createdBy || "",
                reason: `First qualifying order bonus (#${order.orderno || ""})`,
            });
        }
        if (milestoneBonus > 0) {
            runningBalance += milestoneBonus;
            await appendRewardLedgerEntry({
                ownerDbConnection,
                account: updatedAccount || account,
                branchid: order.branchid,
                type: "visit_bonus",
                pointsDelta: milestoneBonus,
                balanceAfter: runningBalance,
                remainingBatchPoints: milestoneBonus,
                expiresAt,
                orderId: String(order._id),
                orderno: order.orderno ?? null,
                channel: order.createdBy || "",
                reason: `Visit milestone #${newOrderCount} bonus`,
            });
        }

        const finalBalance = updatedAccount?.availablePoints ?? runningBalance;
        await OrderModel.updateOne(
            { _id: order._id },
            {
                $set: {
                    "loyalty.accountId": account.accountId,
                    "loyalty.pointsEarned": totalGranted,
                    "loyalty.earnedPosted": true,
                    "loyalty.earnedAt": nowIso,
                    "loyalty.availablePointsAfter": finalBalance,
                },
            }
        );

        if (typeof order.set === "function") {
            const currentLoyalty = order.loyalty && typeof order.loyalty.toObject === "function"
                ? order.loyalty.toObject()
                : (order.loyalty ? { ...order.loyalty } : {});
            order.loyalty = {
                ...currentLoyalty,
                accountId: account.accountId,
                pointsEarned: totalGranted,
                earnedPosted: true,
                earnedAt: nowIso,
                availablePointsAfter: finalBalance,
            };
        }

        if (updatedAccount) {
            await syncOwnerCustomerPointsBalance({
                ownerDbConnection,
                customerid: updatedAccount.customerid,
                customerphone: updatedAccount.customerphone,
                availablePoints: updatedAccount.availablePoints,
            }).catch(() => { });

            if (totalGranted > 0 && process.env.DISABLE_LOYALTY_PUSH !== "true") {
                void notifyCustomerOnLoyaltyEvent({
                    account: updatedAccount,
                    eventType: "points_earned",
                    points: totalGranted,
                    availablePoints: updatedAccount.availablePoints,
                    orderno: order.orderno ?? null,
                    owner,
                    ownerDbConnection,
                    customerDb,
                }).catch(() => { });
            }
        }

        if (customerDb && order.orderno && order.customerid) {
            try {
                const CustomerOrderSchema = require("../models/Customer/Order/order-model");
                const CustomerOrderModel = customerDb.models.CustomerOrder || customerDb.model("CustomerOrder", CustomerOrderSchema);
                const custOrderFilter = {
                    orderno: Number(order.orderno),
                    customerid: Number(order.customerid),
                    branchid: Number(order.branchid),
                    fiscalyearid: Number(order.fiscalyearid),
                };
                await CustomerOrderModel.updateOne(
                    { ...custOrderFilter, loyalty: null },
                    { $set: { loyalty: {} } }
                );
                await CustomerOrderModel.updateOne(
                    custOrderFilter,
                    {
                        $set: {
                            "loyalty.accountId": account.accountId,
                            "loyalty.pointsEarned": totalGranted,
                            "loyalty.earnedPosted": true,
                            "loyalty.earnedAt": nowIso,
                            "loyalty.availablePointsAfter": finalBalance,
                        },
                    }
                );
            } catch (syncErr) {
                console.warn("[RewardEarn] CustomerOrder sync warning:", syncErr?.message || syncErr);
            }
        }

        return {
            credited: true,
            pointsEarned: totalGranted,
            basePoints,
            firstOrderBonus,
            milestoneBonus,
            availablePoints: updatedAccount?.availablePoints ?? runningBalance,
        };
    } catch (err) {
        await OrderModel.updateOne(
            { _id: order._id },
            { $set: { "loyalty.earnedPosted": false, "loyalty.earnedAt": "" } }
        ).catch(() => { });
        throw err;
    }
};

module.exports = {
    validateAndComputeRewardRedemption,
    redeemPointsAtomic,
    linkRewardRedemptionToOrder,
    releasePointsAtomic,
    creditLoyaltyPointsIfEligible,
};