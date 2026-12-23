const {
    normalizeCouponCode,
    validateAndComputeCoupon,
    redeemCouponAtomic,
    linkCouponRedemptionToOrder,
    releaseCouponAtomic,
} = require("./couponValidator");
const {
    validateAndComputeMembershipBenefits,
    redeemMembershipAtomic,
    linkMembershipRedemptionToOrder,
    releaseMembershipAtomic,
    resolveMembershipAllowCouponStacking,
} = require("./membershipValidator");
const {
    validateAndComputeRewardRedemption,
    redeemPointsAtomic,
    linkRewardRedemptionToOrder,
    releasePointsAtomic,
} = require("./rewardValidator");
const {
    normalizeGiftCardInputs,
    validateGiftCardRedemption,
    redeemGiftCardsBatchAtomic,
    linkGiftCardRedemptionToOrder,
    releaseGiftCardAtomic,
} = require("./giftCardValidator");
const {
    parseRequestedWalletAmount,
    validateCashbackWalletRedemption,
    redeemWalletAtomic,
    linkWalletRedemptionToOrder,
    releaseWalletAtomic,
} = require("./cashbackValidator");
const { recalculateOrderBilling } = require("./orderBillingRecalculator");
const { computeOrderTotalDiscount } = require("./orderAttributionHelper");
const { withMongoTransactionIfReplicaSet } = require("./mongoTransactionHelper");

const extractPlainCoupon = (couponObj) => {
    if (!couponObj) return null;
    if (typeof couponObj.toObject === "function") return couponObj.toObject();
    if (couponObj._doc && typeof couponObj._doc === "object") return { ...couponObj._doc };
    return { ...couponObj };
};

/**
 * Links an already-redeemed coupon slot to the saved order, or rolls back if order creation failed.
 * @param {object} params
 */
const finalizeOrRollbackOrderCoupon = async ({
    ownerDbConnection,
    couponPrep,
    orderDoc = null,
    rollbackOnly = false,
}) => {
    if (!couponPrep?.applied || !couponPrep?.couponSnapshot) return;

    if (rollbackOnly || !orderDoc) {
        await releaseCouponAtomic(
            ownerDbConnection,
            couponPrep.couponSnapshot,
            { redeemedAt: couponPrep.redeemedAt },
            { restoreIfAutoDeactivated: Boolean(couponPrep.autoDeactivated) }
        );
        return;
    }

    await linkCouponRedemptionToOrder(
        ownerDbConnection,
        couponPrep.couponSnapshot.couponid,
        couponPrep.redeemedAt,
        {
            orderId: String(orderDoc._id || ""),
            orderno: orderDoc.orderno ?? null,
            ordertotal: orderDoc.totalprice || 0,
            discountamount: orderDoc.discountAmount || couponPrep.discountAmount || 0,
        }
    );
};

/**
 * Copies recalculated billing + coupon fields from Owner Order to CustomerOrder document.
 * @param {object} ownerOrder
 * @param {object} customerOrder
 */
const syncBillingFieldsToCustomerOrder = (ownerOrder, customerOrder) => {
    if (!ownerOrder || !customerOrder) return;
    customerOrder.subtotalprice = parseFloat(ownerOrder.subtotalprice) || 0;
    customerOrder.discountAmount = parseFloat(ownerOrder.discountAmount) || 0;
    customerOrder.coupon = ownerOrder.coupon
        ? (typeof ownerOrder.coupon.toObject === "function" ? ownerOrder.coupon.toObject() : { ...ownerOrder.coupon })
        : null;
    customerOrder.membershipDiscountAmount = parseFloat(ownerOrder.membershipDiscountAmount) || 0;
    customerOrder.membership = ownerOrder.membership
        ? extractPlainCoupon(ownerOrder.membership)
        : null;
    customerOrder.loyaltyPointsDiscount = parseFloat(ownerOrder.loyaltyPointsDiscount) || 0;
    customerOrder.loyalty = ownerOrder.loyalty
        ? extractPlainCoupon(ownerOrder.loyalty)
        : null;
    customerOrder.taxes = ownerOrder.taxes || [];
    customerOrder.branchTaxes = ownerOrder.branchTaxes || [];
    customerOrder.orderTypeTaxes = ownerOrder.orderTypeTaxes || [];
    customerOrder.itemTaxes = ownerOrder.itemTaxes || [];
    customerOrder.totaltax = parseFloat(ownerOrder.totaltax) || 0;
    customerOrder.additionalCharges = ownerOrder.additionalCharges || [];
    customerOrder.specialDayCharges = ownerOrder.specialDayCharges || [];
    customerOrder.roundoff = ownerOrder.roundoff || { status: false, roundtype: null, roundedAmount: 0 };
    customerOrder.roundoffAmount = parseFloat(ownerOrder.roundoffAmount) || 0;
    customerOrder.totalprice = parseFloat(ownerOrder.totalprice) || 0;
    customerOrder.linkedReservationId = ownerOrder.linkedReservationId ?? null;
    customerOrder.reservationDepositApplied = parseFloat(ownerOrder.reservationDepositApplied) || 0;
    customerOrder.balanceDue = ownerOrder.balanceDue != null ? parseFloat(ownerOrder.balanceDue) : null;
    customerOrder.giftCardPaidAmount = parseFloat(ownerOrder.giftCardPaidAmount) || 0;
    customerOrder.giftCardPayments = Array.isArray(ownerOrder.giftCardPayments) ? ownerOrder.giftCardPayments : [];
    customerOrder.walletPaidAmount = parseFloat(ownerOrder.walletPaidAmount) || 0;
    customerOrder.remainingPaidAmount = parseFloat(ownerOrder.remainingPaidAmount) || 0;
    if (ownerOrder.remainingPaymentMethod !== undefined) {
        customerOrder.remainingPaymentMethod = ownerOrder.remainingPaymentMethod || "";
    }
    if (ownerOrder.paymentmethod) {
        customerOrder.paymentmethod = ownerOrder.paymentmethod;
    }
    if (ownerOrder.cashback) {
        customerOrder.cashback = ownerOrder.cashback;
    }
    customerOrder.inclusiveTaxIncreasesPrice = ownerOrder.inclusiveTaxIncreasesPrice;
    customerOrder.taxApplicationMode = ownerOrder.taxApplicationMode;
    customerOrder.itemTaxOverridesBranch = ownerOrder.itemTaxOverridesBranch;
    customerOrder.itemTaxOverridesOrderType = ownerOrder.itemTaxOverridesOrderType;
    customerOrder.orderTypeTaxOverridesBranch = ownerOrder.orderTypeTaxOverridesBranch;
};

/**
 * Applies or removes a coupon on an existing unpaid, non-cancelled order and recalculates billing.
 * Atomically releases any replaced/removed coupon and claims any newly added coupon.
 */
const applyOrRemoveCouponOnOrder = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    order,
    branchSetting,
    branchData,
    catalogItems,
    couponCode = "",
    removeCoupon = false,
    channel = "pos",
    timeZone = "UTC",
    decimalPlaces = 2,
}) => {
    if (!order) {
        return { errorStatus: 404, errorMessage: "Order not found." };
    }
    if (String(order.orderstatus || "").toLowerCase() === "cancelled") {
        return { errorStatus: 400, errorMessage: "Cannot apply or remove coupon on a cancelled order." };
    }
    if (String(order.paymentstatus || "").toLowerCase() === "paid" || String(order.paymentstatus || "").toLowerCase() === "refunded") {
        return { errorStatus: 400, errorMessage: "Cannot modify coupon after payment has been completed." };
    }

    const cleanNewCode = normalizeCouponCode(couponCode);
    const shouldRemove = Boolean(removeCoupon) || !cleanNewCode;
    const existingCode = normalizeCouponCode(order.coupon?.couponcode);
    const existingMembership = extractPlainCoupon(order.membership);
    const hasActiveLoyalty = Boolean(
        Number(order.loyaltyPointsDiscount || 0) > 0 ||
        Number(order.loyalty?.pointsRedeemed || 0) > 0
    );

    if (!shouldRemove && hasActiveLoyalty) {
        const RewardProgramSchema = require("../models/Owner/Marketing/reward-program-model");
        const RewardProgramModel =
            ownerDbConnection.models.RewardProgram ||
            ownerDbConnection.model("RewardProgram", RewardProgramSchema);
        const activeProg = await RewardProgramModel.findOne({
            ownerid: Number(ownerId),
            businessid: Number(order.businessid),
            status: true,
        }).lean();
        if (activeProg && activeProg.allowStackWithCoupon === false) {
            return {
                errorStatus: 400,
                errorMessage: "Promo coupons cannot be stacked with loyalty rewards on this order.",
            };
        }
    }

    if (shouldRemove) {
        const previousCoupon = extractPlainCoupon(order.coupon);
        recalculateOrderBilling(order, branchSetting, branchData, { removeCoupon: true }, decimalPlaces, catalogItems, {
            coupon: null,
        });
        const { recomputeLinkedReservationDepositOnOrder } = require("./reservationDepositHelper");
        await recomputeLinkedReservationDepositOnOrder({
            ownerDbConnection,
            orderDoc: order,
            branchSettingDoc: branchSetting,
        }).catch(() => { });
        order.totalDiscountAmount = computeOrderTotalDiscount(order, decimalPlaces);
        order.updatedAt = new Date().toISOString();
        await order.save();

        if (previousCoupon?.couponcode) {
            await releaseCouponAtomic(ownerDbConnection, previousCoupon, {
                orderId: String(order._id),
                orderno: order.orderno,
                branchid: order.branchid,
            });
        }

        return { success: true, order, message: "Coupon removed successfully." };
    }

    // Re-compute current subtotal without coupon before validating against minorderamount
    const baseCalc = recalculateOrderBilling(order, branchSetting, branchData, { removeCoupon: true }, decimalPlaces, catalogItems, {
        coupon: null,
    });

    const validation = await validateAndComputeCoupon({
        ownerDbConnection,
        adminDb,
        ownerId,
        couponCode: cleanNewCode,
        businessId: order.businessid,
        branchId: order.branchid,
        branchCurrency: branchData?.currency || "",
        branchCurrencySymbol: branchData?.currencysymbol || "",
        currencyConfig: branchData || null,
        orderType: order.ordertype || "",
        channel,
        subtotalprice: baseCalc.subtotalprice,
        customerId: order.customerid ?? null,
        customerPhone: order.phone || "",
        timeZone,
        decimalPlaces,
        excludeOrderId: order._id,
    });

    if (!validation.valid) {
        // Restore prior coupon state on in-memory mongoose doc before returning
        if (existingCode && order.coupon) {
            recalculateOrderBilling(order, branchSetting, branchData, {}, decimalPlaces, catalogItems);
        }
        return { errorStatus: validation.statusCode || 400, errorMessage: validation.message };
    }

    let replaceExistingMembership = false;
    if (existingMembership?.membershipid) {
        const allowStacking = await resolveMembershipAllowCouponStacking({
            ownerDbConnection,
            membership: existingMembership,
            ownerId: order.ownerid ?? null,
        });
        if (!allowStacking) {
            const memberSavings = Number(existingMembership.discountamount || 0)
                + Number(existingMembership.allowanceSavings || 0);
            if (validation.discountAmount <= memberSavings) {
                if (existingCode && order.coupon) {
                    recalculateOrderBilling(order, branchSetting, branchData, {}, decimalPlaces, catalogItems);
                }
                return {
                    errorStatus: 400,
                    errorMessage: "Current membership plan cannot be used with promo coupons and already gives equal or higher savings.",
                };
            }
            replaceExistingMembership = true;
        }
    }

    const isSameCoupon = existingCode && existingCode === cleanNewCode;
    let newRedeemTimestamp = "";
    let redemptionAutoDeactivated = false;

    if (!isSameCoupon) {
        const redemption = await redeemCouponAtomic(ownerDbConnection, validation.coupon, {
            orderId: String(order._id),
            orderno: order.orderno,
            branchid: order.branchid,
            customerid: order.customerid ?? null,
            customername: order.customername || "",
            customerphone: order.phone || "",
            channel,
            discountamount: validation.discountAmount,
            ordersubtotal: baseCalc.subtotalprice,
            ordertotal: 0,
        });
        if (!redemption.success) {
            return { errorStatus: 400, errorMessage: redemption.message || "Failed to apply coupon." };
        }
        redemptionAutoDeactivated = Boolean(redemption.autoDeactivated);
        const logs = redemption.coupon?.redemptionLogs || [];
        newRedeemTimestamp = logs[logs.length - 1]?.redeemedAt || "";
    }

    const oldCouponToRelease = !isSameCoupon && existingCode ? extractPlainCoupon(order.coupon) : null;

    const finalBilling = recalculateOrderBilling(
        order,
        branchSetting,
        branchData,
        replaceExistingMembership ? { removeMembership: true } : {},
        decimalPlaces,
        catalogItems,
        {
            coupon: validation.couponSnapshot,
            ...(replaceExistingMembership ? { membership: null } : {}),
        }
    );
    const { recomputeLinkedReservationDepositOnOrder } = require("./reservationDepositHelper");
    await recomputeLinkedReservationDepositOnOrder({
        ownerDbConnection,
        orderDoc: order,
        branchSettingDoc: branchSetting,
    }).catch(() => { });
    order.totalDiscountAmount = computeOrderTotalDiscount(order, decimalPlaces);
    order.updatedAt = new Date().toISOString();

    try {
        await order.save();
    } catch (saveErr) {
        if (!isSameCoupon) {
            await releaseCouponAtomic(
                ownerDbConnection,
                validation.couponSnapshot,
                {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                },
                { restoreIfAutoDeactivated: redemptionAutoDeactivated }
            );
        }
        throw saveErr;
    }

    if (replaceExistingMembership && existingMembership) {
        await releaseMembershipAtomic(ownerDbConnection, existingMembership, {
            orderId: String(order._id),
            orderno: order.orderno,
            branchid: order.branchid,
        }).catch(() => { });
    }

    if (!isSameCoupon && newRedeemTimestamp) {
        await linkCouponRedemptionToOrder(
            ownerDbConnection,
            validation.couponSnapshot.couponid,
            newRedeemTimestamp,
            {
                orderId: String(order._id),
                orderno: order.orderno,
                ordertotal: finalBilling.totalprice,
                discountamount: finalBilling.discountAmount,
            }
        );
    }

    if (oldCouponToRelease) {
        await releaseCouponAtomic(ownerDbConnection, oldCouponToRelease, {
            orderId: String(order._id),
            orderno: order.orderno,
            branchid: order.branchid,
        });
    }

    return {
        success: true,
        order,
        discountAmount: finalBilling.discountAmount,
        coupon: finalBilling.coupon,
        message: "Coupon applied successfully.",
    };
};

/**
 * Validates and coordinates both Membership benefits and Coupon discounts for a new order,
 * enforcing non-stackable Best-Discount selection or stacked discounting cleanly.
 */
const prepareAndRedeemOrderDiscounts = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    couponCode = "",
    memberCode = "",
    membershipId = null,
    removeMembership = false,
    businessId,
    branchId,
    branchCurrency = "",
    branchCurrencySymbol = "",
    currencyConfig = null,
    orderType = "",
    channel = "",
    subtotalprice = 0,
    items = [],
    branchSetting = {},
    reqBody = {},
    customerId = null,
    customerName = "",
    customerPhone = "",
    timeZone = "UTC",
    decimalPlaces = 2,
    redeemCoupon = true,
    redeemMembership = true,
    redeemLoyalty = undefined,
    pointsToRedeem = 0,
    rewardId = "",
    removeLoyalty = false,
    employeeId = null,
    employeeName = "",
}) => {
    const emptyCoupon = { applied: false, couponSnapshot: null, discountAmount: 0, redeemedAt: "" };
    const emptyMembership = { applied: false, membershipSnapshot: null, membership: null, redeemedAt: "" };
    const emptyLoyalty = { applied: false, loyaltySnapshot: null, discountAmount: 0, pointsRedeemed: 0, ledgerId: null };
    const shouldRedeemLoyalty = redeemLoyalty !== undefined ? Boolean(redeemLoyalty) : Boolean(redeemCoupon);

    let memberRes = { valid: false, eligible: false };
    if (!removeMembership && reqBody?.removeMembership !== true) {
        memberRes = await validateAndComputeMembershipBenefits({
            ownerDbConnection,
            adminDb,
            ownerId,
            businessId,
            branchId,
            orderType,
            channel,
            subtotalprice,
            items,
            branchSetting,
            reqBody,
            customerId,
            customerPhone,
            memberCode: memberCode || reqBody?.memberCode || reqBody?.membercode || "",
            membershipId: membershipId ?? reqBody?.membershipId ?? reqBody?.membershipid ?? null,
            timeZone,
            decimalPlaces,
        });
        const explicitRequested = Boolean(
            String(memberCode || reqBody?.memberCode || reqBody?.membercode || "").trim() ||
            (membershipId ?? reqBody?.membershipId ?? reqBody?.membershipid) != null
        );
        if (explicitRequested && !memberRes.valid) {
            return {
                errorStatus: memberRes.statusCode || 400,
                errorMessage: memberRes.message || "Membership cannot be applied to this order.",
            };
        }
    }

    const cleanCode = normalizeCouponCode(couponCode);
    let couponValidation = null;
    if (cleanCode) {
        couponValidation = await validateAndComputeCoupon({
            ownerDbConnection,
            adminDb,
            ownerId,
            couponCode: cleanCode,
            businessId,
            branchId,
            branchCurrency,
            branchCurrencySymbol,
            currencyConfig,
            orderType,
            channel,
            subtotalprice,
            customerId,
            customerPhone,
            timeZone,
            decimalPlaces,
        });
        if (!couponValidation.valid) {
            return {
                errorStatus: couponValidation.statusCode || 400,
                errorMessage: couponValidation.message,
            };
        }
    }

    let applyMembership = Boolean(memberRes.eligible);
    let applyCoupon = Boolean(couponValidation?.valid);

    if (applyMembership && applyCoupon && !memberRes.allowCouponStacking) {
        if (Number(couponValidation.discountAmount || 0) > Number(memberRes.totalSavings || 0)) {
            applyMembership = false;
        } else {
            applyCoupon = false;
        }
    }

    const remainingAfterMemberForCoupon = applyMembership
        ? parseFloat(
            Math.max(0, Number(subtotalprice || 0) - Number(memberRes.totalDiscountAmount || 0)).toFixed(decimalPlaces)
        )
        : parseFloat(Math.max(0, Number(subtotalprice || 0)).toFixed(decimalPlaces));

    if (applyCoupon && (remainingAfterMemberForCoupon <= 0 || Number(couponValidation?.discountAmount || 0) <= 0)) {
        applyCoupon = false;
    }

    let membershipPrep = emptyMembership;
    if (applyMembership) {
        if (redeemMembership) {
            const mRedeem = await redeemMembershipAtomic(ownerDbConnection, memberRes.membership, memberRes, {
                branchid: branchId,
                channel,
                ordertotal: 0,
            });
            if (!mRedeem.success) {
                return {
                    errorStatus: 400,
                    errorMessage: mRedeem.message || "Failed to reserve membership benefits.",
                };
            }
            membershipPrep = {
                applied: true,
                membershipSnapshot: memberRes.membershipSnapshot,
                membership: mRedeem.membership,
                redeemedAt: mRedeem.redeemedAt,
            };
        } else {
            membershipPrep = {
                applied: true,
                membershipSnapshot: memberRes.membershipSnapshot,
                membership: memberRes.membership,
                redeemedAt: "",
            };
        }
    }

    let couponPrep = emptyCoupon;
    if (applyCoupon) {
        if (redeemCoupon) {
            const loggedCouponDiscount = applyMembership
                ? Math.min(
                    Math.max(0, Number(subtotalprice || 0) - Number(memberRes.totalDiscountAmount || 0)),
                    Number(couponValidation.discountAmount || 0)
                )
                : Number(couponValidation.discountAmount || 0);

            const redemption = await redeemCouponAtomic(ownerDbConnection, couponValidation.coupon, {
                branchid: branchId,
                customerid: customerId ?? null,
                customername: customerName || "",
                customerphone: customerPhone || "",
                channel,
                discountamount: loggedCouponDiscount,
                ordersubtotal: subtotalprice,
                ordertotal: 0,
            });
            if (!redemption.success) {
                if (membershipPrep.applied && redeemMembership) {
                    await releaseMembershipAtomic(ownerDbConnection, membershipPrep.membershipSnapshot, {
                        redeemedAt: membershipPrep.redeemedAt,
                    }).catch(() => { });
                }
                return {
                    errorStatus: 400,
                    errorMessage: redemption.message || "Failed to redeem coupon.",
                };
            }
            const logs = redemption.coupon?.redemptionLogs || [];
            const lastLog = logs[logs.length - 1];
            couponPrep = {
                applied: true,
                couponSnapshot: couponValidation.couponSnapshot,
                discountAmount: loggedCouponDiscount,
                redeemedAt: lastLog?.redeemedAt || "",
                autoDeactivated: Boolean(redemption.autoDeactivated),
            };
        } else {
            couponPrep = {
                applied: true,
                couponSnapshot: couponValidation.couponSnapshot,
                discountAmount: couponValidation.discountAmount,
                redeemedAt: "",
            };
        }
    }

    const requestedLoyaltyPoints = Number(pointsToRedeem || reqBody?.pointsToRedeem || reqBody?.loyaltyPointsToRedeem || 0);
    const requestedRewardId = String(rewardId || reqBody?.rewardId || reqBody?.loyaltyRewardId || "").trim();
    const shouldSkipLoyalty = Boolean(removeLoyalty || reqBody?.removeLoyalty === true);

    let loyaltyValidation = null;
    if (!shouldSkipLoyalty && (requestedLoyaltyPoints > 0 || requestedRewardId)) {
        const appliedMemberSavings = applyMembership ? Number(memberRes.totalDiscountAmount || 0) : 0;
        const appliedCouponSavings = applyCoupon ? Number(couponPrep?.discountAmount || couponValidation?.discountAmount || 0) : 0;
        const remainingForLoyalty = parseFloat(
            Math.max(0, Number(subtotalprice || 0) - appliedMemberSavings - appliedCouponSavings).toFixed(decimalPlaces)
        );

        loyaltyValidation = await validateAndComputeRewardRedemption({
            ownerDbConnection,
            adminDb,
            ownerId,
            businessId,
            branchId,
            orderType,
            channel,
            subtotalBeforeLoyalty: remainingForLoyalty,
            fullSubtotal: subtotalprice,
            items,
            customerId,
            customerPhone,
            pointsToRedeem: requestedLoyaltyPoints,
            rewardId: requestedRewardId,
            hasCoupon: applyCoupon,
            hasMembership: applyMembership,
            decimalPlaces,
        });

        if (!loyaltyValidation.valid) {
            if (couponPrep.applied && redeemCoupon) {
                await releaseCouponAtomic(ownerDbConnection, couponPrep.couponSnapshot, {
                    redeemedAt: couponPrep.redeemedAt,
                }, { restoreIfAutoDeactivated: Boolean(couponPrep.autoDeactivated) }).catch(() => { });
            }
            if (membershipPrep.applied && redeemMembership) {
                await releaseMembershipAtomic(ownerDbConnection, membershipPrep.membershipSnapshot, {
                    redeemedAt: membershipPrep.redeemedAt,
                }).catch(() => { });
            }
            return {
                errorStatus: loyaltyValidation.statusCode || 400,
                errorMessage: loyaltyValidation.message || "Unable to apply loyalty rewards.",
            };
        }
    }

    let loyaltyPrep = emptyLoyalty;
    if (loyaltyValidation?.eligible) {
        if (shouldRedeemLoyalty) {
            const rewardRedeem = await redeemPointsAtomic({
                ownerDbConnection,
                account: loyaltyValidation.account,
                businessId,
                pointsToRedeem: loyaltyValidation.pointsToRedeem,
                branchId,
                channel,
                employeeId,
                employeeName,
            });
            if (!rewardRedeem.success) {
                if (couponPrep.applied && redeemCoupon) {
                    await releaseCouponAtomic(ownerDbConnection, couponPrep.couponSnapshot, {
                        redeemedAt: couponPrep.redeemedAt,
                    }, { restoreIfAutoDeactivated: Boolean(couponPrep.autoDeactivated) }).catch(() => { });
                }
                if (membershipPrep.applied && redeemMembership) {
                    await releaseMembershipAtomic(ownerDbConnection, membershipPrep.membershipSnapshot, {
                        redeemedAt: membershipPrep.redeemedAt,
                    }).catch(() => { });
                }
                return {
                    errorStatus: 400,
                    errorMessage: rewardRedeem.message || "Failed to redeem loyalty points.",
                };
            }
            loyaltyPrep = {
                applied: true,
                loyaltySnapshot: loyaltyValidation.loyaltySnapshot,
                discountAmount: loyaltyValidation.discountAmount,
                pointsRedeemed: loyaltyValidation.pointsToRedeem,
                ledgerId: rewardRedeem.ledgerId,
                ownerId,
                businessId,
                branchId,
                channel,
                customerId: rewardRedeem.account?.customerid ?? customerId ?? null,
                customerPhone: rewardRedeem.account?.customerphone || customerPhone || "",
            };
        } else {
            loyaltyPrep = {
                applied: true,
                loyaltySnapshot: loyaltyValidation.loyaltySnapshot,
                discountAmount: loyaltyValidation.discountAmount,
                pointsRedeemed: loyaltyValidation.pointsToRedeem,
                ledgerId: null,
            };
        }
    }

    return { couponPrep, membershipPrep, loyaltyPrep };
};

const hasOrderDiscountOrTenderContext = (reqBody = {}, customer = null, phone = "") => {
    const requestedCouponCode = reqBody?.couponcode ?? reqBody?.couponCode ?? "";
    const hasGiftCard = normalizeGiftCardInputs(reqBody).length > 0;
    const { numAmt: walAmt, useFlag: walFlag } = parseRequestedWalletAmount(reqBody);
    const hasWallet = (walAmt != null && walAmt > 0) || walFlag;
    return Boolean(
        String(requestedCouponCode).trim() ||
        customer ||
        String(phone || "").trim() ||
        reqBody?.memberCode ||
        reqBody?.membercode ||
        reqBody?.membershipId != null ||
        reqBody?.membershipid != null ||
        Number(reqBody?.pointsToRedeem || reqBody?.loyaltyPointsToRedeem || 0) > 0 ||
        String(reqBody?.rewardId || reqBody?.loyaltyRewardId || "").trim() ||
        hasGiftCard ||
        hasWallet
    );
};

const roundMoney2 = (val) => Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

/**
 * Resolves `paymentmethod`, `remainingPaymentMethod`, `remainingPaidAmount`, and `balanceDue`
 * across Cash, Online, GiftCard, Wallet, and Split tenders cleanly.
 */
const resolveOrderPaymentSummaryFields = ({
    requestedPaymentMethod = "Cash",
    totalprice = 0,
    reservationDepositApplied = 0,
    giftCardPaidAmount = 0,
    walletPaidAmount = 0,
    giftCardPayments = [],
}) => {
    const reqPmLower = String(requestedPaymentMethod || "Cash").trim().toLowerCase();
    const baseMethod = reqPmLower === "online" ? "Online" : "Cash";
    const postDepositTotal = roundMoney2(Math.max(0, Number(totalprice || 0) - Number(reservationDepositApplied || 0)));
    const gcPaid = roundMoney2(Math.min(postDepositTotal, Math.max(0, Number(giftCardPaidAmount || 0))));
    const afterGc = roundMoney2(Math.max(0, postDepositTotal - gcPaid));
    const walPaid = roundMoney2(Math.min(afterGc, Math.max(0, Number(walletPaidAmount || 0))));
    const remPaid = roundMoney2(Math.max(0, afterGc - walPaid));

    let paymentmethod = baseMethod;
    let remainingPaymentMethod = remPaid > 0 ? baseMethod : "";

    if (gcPaid > 0 || walPaid > 0) {
        if (gcPaid > 0 && walPaid <= 0 && remPaid <= 0) {
            paymentmethod = "GiftCard";
            remainingPaymentMethod = "";
        } else if (walPaid > 0 && gcPaid <= 0 && remPaid <= 0) {
            paymentmethod = "Wallet";
            remainingPaymentMethod = "";
        } else {
            paymentmethod = "Split";
            remainingPaymentMethod = remPaid > 0 ? baseMethod : "";
        }
    }

    const hasSplitOrDeposit = gcPaid > 0 || walPaid > 0 || Number(reservationDepositApplied || 0) > 0;

    return {
        paymentmethod,
        remainingPaymentMethod,
        giftCardPaidAmount: gcPaid,
        giftCardPayments: Array.isArray(giftCardPayments) ? giftCardPayments : [],
        walletPaidAmount: walPaid,
        remainingPaidAmount: remPaid,
        balanceDue: hasSplitOrDeposit ? remPaid : null,
        coveredInFullBySplitTender: (gcPaid > 0 || walPaid > 0) && remPaid <= 0,
    };
};

/**
 * Validates and atomically deducts post-tax Gift Card + Cashback Wallet tenders for an order.
 * Rolls back Gift Card deductions immediately if concurrent Wallet debit fails.
 */
const prepareAndRedeemOrderTenders = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    businessId,
    branchId = null,
    currency = "",
    customerId = null,
    customerPhone = "",
    reqBody = {},
    orderTotalBeforeTenders = 0,
    reservationDepositApplied = 0,
    requestedPaymentMethod = "Cash",
    employeeId = null,
    employeeName = "",
    channel = "",
    redeemTenders = true,
}) => {
    const emptyGc = { applied: false, totalApplied: 0, cards: [], ledgerIds: [] };
    const emptyWal = { applied: false, amountApplied: 0, account: null, ledgerId: null };

    const payableBeforeTenders = roundMoney2(Math.max(0, Number(orderTotalBeforeTenders || 0) - Number(reservationDepositApplied || 0)));

    const gcVal = await validateGiftCardRedemption({
        ownerDbConnection,
        adminDb,
        ownerId,
        businessId,
        branchId,
        currency,
        reqBody,
        orderTotalBeforeGiftCard: payableBeforeTenders,
        channel,
    });
    if (!gcVal.valid) {
        return { errorStatus: gcVal.statusCode || 400, errorMessage: gcVal.message };
    }

    const remainingAfterGc = roundMoney2(Math.max(0, payableBeforeTenders - (gcVal.totalApplied || 0)));
    const walVal = await validateCashbackWalletRedemption({
        ownerDbConnection,
        adminDb,
        ownerId,
        businessId,
        branchId,
        branchCurrency: currency,
        channel,
        customerId,
        customerPhone,
        reqBody,
        orderTotalRemaining: remainingAfterGc,
    });
    if (!walVal.valid) {
        return { errorStatus: walVal.statusCode || 400, errorMessage: walVal.message };
    }

    let giftCardPrep = emptyGc;
    let walletPrep = emptyWal;

    if (redeemTenders && (gcVal.applied || (walVal.applied && walVal.account))) {
        const tenderOutcome = await withMongoTransactionIfReplicaSet(
            ownerDbConnection,
            async (session) => {
                let txGiftCardPrep = emptyGc;
                if (gcVal.applied) {
                    const batchRes = await redeemGiftCardsBatchAtomic({
                        ownerDbConnection,
                        cards: gcVal.cards,
                        branchId,
                        channel,
                        employeeId,
                        employeeName,
                        session,
                    });
                    if (!batchRes.success) {
                        return { errorStatus: 400, errorMessage: batchRes.message };
                    }
                    txGiftCardPrep = {
                        applied: true,
                        totalApplied: batchRes.totalApplied,
                        cards: batchRes.redeemed.map((r) => ({
                            giftCardId: r.giftCardId,
                            cardNumberLast4: r.cardNumberLast4,
                            amountApplied: r.amountApplied,
                        })),
                        ledgerIds: batchRes.redeemed.map((r) => r.ledgerId),
                        ownerId,
                        businessId,
                        branchId,
                        channel,
                        employeeId,
                        employeeName,
                    };
                }

                let txWalletPrep = emptyWal;
                if (walVal.applied && walVal.account) {
                    const walRes = await redeemWalletAtomic({
                        ownerDbConnection,
                        account: walVal.account,
                        businessId,
                        amountToRedeem: walVal.amountApplied,
                        branchId,
                        channel,
                        employeeId,
                        employeeName,
                        session,
                    });
                    if (!walRes.success) {
                        if (!session && txGiftCardPrep.applied && txGiftCardPrep.cards.length > 0) {
                            await releaseGiftCardAtomic({
                                ownerDbConnection,
                                giftCardPayments: txGiftCardPrep.cards,
                                branchId,
                                channel,
                                employeeId,
                                employeeName,
                                reason: "Wallet tender validation failure rollback",
                                isRefund: false,
                            }).catch(() => { });
                        }
                        return { errorStatus: 400, errorMessage: walRes.message };
                    }
                    txWalletPrep = {
                        applied: true,
                        amountApplied: walRes.amountApplied,
                        account: walRes.account,
                        ledgerId: walRes.ledgerId,
                        ownerId,
                        businessId,
                        branchId,
                        currency: walRes.account?.currency || currency || "",
                        channel,
                        customerId: walRes.account?.customerid ?? customerId ?? null,
                        customerPhone: walRes.account?.customerphone || customerPhone || "",
                        employeeId,
                        employeeName,
                    };
                }

                return { giftCardPrep: txGiftCardPrep, walletPrep: txWalletPrep };
            },
            { shouldRollback: (res) => Boolean(res?.errorStatus) }
        );

        if (tenderOutcome?.errorStatus) {
            return tenderOutcome;
        }
        giftCardPrep = tenderOutcome.giftCardPrep || emptyGc;
        walletPrep = tenderOutcome.walletPrep || emptyWal;
    } else {
        if (gcVal.applied) {
            giftCardPrep = {
                applied: true,
                totalApplied: gcVal.totalApplied,
                cards: gcVal.cards.map((c) => ({
                    giftCardId: c.giftCardId,
                    cardNumberLast4: c.cardNumberLast4,
                    amountApplied: c.amountApplied,
                })),
                ledgerIds: [],
            };
        }
        if (walVal.applied && walVal.account) {
            walletPrep = {
                applied: true,
                amountApplied: walVal.amountApplied,
                account: walVal.account,
                ledgerId: null,
            };
        }
    }

    const paymentSummary = resolveOrderPaymentSummaryFields({
        requestedPaymentMethod,
        totalprice: orderTotalBeforeTenders,
        reservationDepositApplied,
        giftCardPaidAmount: giftCardPrep.totalApplied,
        walletPaidAmount: walletPrep.amountApplied,
        giftCardPayments: giftCardPrep.cards,
    });

    return {
        giftCardPrep,
        walletPrep,
        paymentSummary,
    };
};

/**
 * Links reserved coupon + membership + loyalty + giftCard + wallet slots to the saved order, or rolls back on failure.
 */
const finalizeOrRollbackOrderDiscounts = async ({
    ownerDbConnection,
    couponPrep = null,
    membershipPrep = null,
    loyaltyPrep = null,
    giftCardPrep = null,
    walletPrep = null,
    orderDoc = null,
    rollbackOnly = false,
}) => {
    const tasks = [];
    if (couponPrep?.applied) {
        tasks.push(
            finalizeOrRollbackOrderCoupon({ ownerDbConnection, couponPrep, orderDoc, rollbackOnly })
        );
    }
    if (membershipPrep?.applied && membershipPrep?.membershipSnapshot && membershipPrep?.redeemedAt) {
        if (rollbackOnly || !orderDoc) {
            tasks.push(
                releaseMembershipAtomic(ownerDbConnection, membershipPrep.membershipSnapshot, {
                    redeemedAt: membershipPrep.redeemedAt,
                })
            );
        } else {
            tasks.push(
                linkMembershipRedemptionToOrder(
                    ownerDbConnection,
                    membershipPrep.membershipSnapshot.membershipid,
                    membershipPrep.redeemedAt,
                    {
                        orderId: String(orderDoc._id || ""),
                        orderno: orderDoc.orderno ?? null,
                        ordertotal: orderDoc.totalprice || 0,
                    }
                )
            );
        }
    }
    if (loyaltyPrep?.applied && loyaltyPrep?.ledgerId) {
        if (rollbackOnly || !orderDoc) {
            tasks.push(
                releasePointsAtomic({
                    ownerDbConnection,
                    ownerId: loyaltyPrep.ownerId,
                    businessId: loyaltyPrep.businessId,
                    branchId: loyaltyPrep.branchId,
                    customerid: loyaltyPrep.customerId ?? null,
                    customerphone: loyaltyPrep.customerPhone || "",
                    pointsToRelease: loyaltyPrep.pointsRedeemed,
                    channel: loyaltyPrep.channel || "",
                    reason: "Order creation rollback",
                })
            );
        } else {
            tasks.push(
                linkRewardRedemptionToOrder(ownerDbConnection, loyaltyPrep.ledgerId, {
                    orderId: String(orderDoc._id || ""),
                    orderno: orderDoc.orderno ?? null,
                    branchid: orderDoc.branchid ?? null,
                })
            );
        }
    }
    if (giftCardPrep?.applied && Array.isArray(giftCardPrep.ledgerIds) && giftCardPrep.ledgerIds.length > 0) {
        if (rollbackOnly || !orderDoc) {
            tasks.push(
                releaseGiftCardAtomic({
                    ownerDbConnection,
                    giftCardPayments: giftCardPrep.cards,
                    branchId: giftCardPrep.branchId,
                    channel: giftCardPrep.channel || "",
                    employeeId: giftCardPrep.employeeId ?? null,
                    employeeName: giftCardPrep.employeeName || "",
                    reason: "Order creation rollback",
                    isRefund: false,
                })
            );
        } else {
            tasks.push(
                linkGiftCardRedemptionToOrder(ownerDbConnection, giftCardPrep.ledgerIds, {
                    orderId: String(orderDoc._id || ""),
                    orderno: orderDoc.orderno ?? null,
                    branchid: orderDoc.branchid ?? null,
                })
            );
        }
    }
    if (walletPrep?.applied && walletPrep?.ledgerId) {
        if (rollbackOnly || !orderDoc) {
            tasks.push(
                releaseWalletAtomic({
                    ownerDbConnection,
                    ownerId: walletPrep.ownerId,
                    businessId: walletPrep.businessId,
                    branchId: walletPrep.branchId,
                    currency: walletPrep.currency || walletPrep.account?.currency || "",
                    customerid: walletPrep.customerId ?? null,
                    customerphone: walletPrep.customerPhone || "",
                    amountToRelease: walletPrep.amountApplied,
                    channel: walletPrep.channel || "",
                    reason: "Order creation rollback",
                    employeeId: walletPrep.employeeId ?? null,
                    employeeName: walletPrep.employeeName || "",
                    isRefund: false,
                })
            );
        } else {
            tasks.push(
                linkWalletRedemptionToOrder(ownerDbConnection, walletPrep.ledgerId, {
                    orderId: String(orderDoc._id || ""),
                    orderno: orderDoc.orderno ?? null,
                    branchid: orderDoc.branchid ?? null,
                })
            );
        }
    }
    if (tasks.length > 0) {
        await Promise.all(tasks);
    }
};

module.exports = {
    hasOrderDiscountOrTenderContext,
    resolveOrderPaymentSummaryFields,
    prepareAndRedeemOrderDiscounts,
    prepareAndRedeemOrderTenders,
    finalizeOrRollbackOrderDiscounts,
    syncBillingFieldsToCustomerOrder,
    applyOrRemoveCouponOnOrder,
};
