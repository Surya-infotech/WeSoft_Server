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
} = require("./membershipValidator");
const MembershipPlanSchema = require("../models/Owner/Marketing/membership-plan-model");
const { recalculateOrderBilling } = require("./orderBillingRecalculator");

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

    if (shouldRemove) {
        const previousCoupon = extractPlainCoupon(order.coupon);
        recalculateOrderBilling(order, branchSetting, branchData, { removeCoupon: true }, decimalPlaces, catalogItems, {
            coupon: null,
        });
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
        const MembershipPlanModel =
            ownerDbConnection.models.MembershipPlan ||
            ownerDbConnection.model("MembershipPlan", MembershipPlanSchema);
        const memberPlan = await MembershipPlanModel.findOne({ planid: Number(existingMembership.planid) }).lean();
        const allowStacking = Boolean(memberPlan?.benefits?.allowCouponStacking);
        if (!allowStacking) {
            const memberSavings = Number(existingMembership.discountamount || 0)
                + Number(existingMembership.allowanceSavings || 0)
                + Number(existingMembership.freeDeliverySaved || 0);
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
}) => {
    const emptyCoupon = { applied: false, couponSnapshot: null, discountAmount: 0, redeemedAt: "" };
    const emptyMembership = { applied: false, membershipSnapshot: null, membership: null, redeemedAt: "" };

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

    return { couponPrep, membershipPrep };
};

/**
 * Links reserved coupon + membership slots to the saved order, or rolls back both if persistence fails.
 */
const finalizeOrRollbackOrderDiscounts = async ({
    ownerDbConnection,
    couponPrep = null,
    membershipPrep = null,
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
    if (tasks.length > 0) {
        await Promise.all(tasks);
    }
};

module.exports = {
    prepareAndRedeemOrderDiscounts,
    finalizeOrRollbackOrderDiscounts,
    syncBillingFieldsToCustomerOrder,
    applyOrRemoveCouponOnOrder,
};
