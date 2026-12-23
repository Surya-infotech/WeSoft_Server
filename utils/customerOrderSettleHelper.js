"use strict";

const Branch = require("../models/Owner/Main/branch-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const BranchHours = require("../models/Owner/Main/branchours-model");
const MiscSetting = require("../models/Owner/System/Setting/miscsetting-model");
const Item = require("../models/Owner/Menu/item-model");
const Table = require("../models/Owner/ManageTable/table-model");
const RewardProgramSchema = require("../models/Owner/Marketing/reward-program-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const CustomerOrderSchema = require("../models/Customer/Order/order-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { resolveAdminConnection, getOwnerActiveModules } = require("./subscriptionModuleHelper");
const { isGiftCardProgramActive } = require("./giftCardHelpers");
const { calculateOrderBilling, recalculateOrderBilling } = require("./orderBillingRecalculator");
const { computeOrderTotalDiscount, buildSettlementAttributionFields } = require("./orderAttributionHelper");
const {
    normalizeCouponCode,
    validateAndComputeCoupon,
    redeemCouponAtomic,
    releaseCouponAtomic,
} = require("./couponValidator");
const {
    validateAndComputeMembershipBenefits,
    redeemMembershipAtomic,
    releaseMembershipAtomic,
    resolveMembershipAllowCouponStacking,
} = require("./membershipValidator");
const {
    validateAndComputeRewardRedemption,
    redeemPointsAtomic,
    releasePointsAtomic,
    creditLoyaltyPointsIfEligible,
} = require("./rewardValidator");
const { creditCashbackIfEligible } = require("./cashbackValidator");
const {
    prepareAndRedeemOrderTenders,
    finalizeOrRollbackOrderDiscounts,
    syncBillingFieldsToCustomerOrder,
} = require("./orderCouponHelper");
const {
    recomputeLinkedReservationDepositOnOrder,
    settleReservationDepositOnOrderPaid,
} = require("./reservationDepositHelper");

const roundMoney2 = (val) => Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

const extractPlain = (obj) => {
    if (!obj) return null;
    if (typeof obj.toObject === "function") return obj.toObject();
    if (obj._doc && typeof obj._doc === "object") return { ...obj._doc };
    return { ...obj };
};

/**
 * Flattens all active (non-cancelled) items from kotDetails, falling back to order.items.
 * Returns shallow-cloned plain objects so preview calculations do not mutate ownerOrder.
 */
const extractActiveOrderItems = (order) => {
    const allKotItems = [];
    for (const kot of (order?.kotDetails || [])) {
        if (String(kot?.kotStatus || "").trim().toLowerCase() === "cancelled") continue;
        for (const item of (kot?.kotItems || [])) {
            if (String(item?.itemStatus || "").trim().toLowerCase() === "cancelled") continue;
            const plain = extractPlain(item);
            if (plain) allKotItems.push(plain);
        }
    }
    if (allKotItems.length > 0) return allKotItems;
    return Array.isArray(order?.items)
        ? order.items.map((it) => extractPlain(it)).filter(Boolean)
        : [];
};

/**
 * Releases Dine-In tables linked to an order when no other active orders occupy them.
 */
const releaseDineInTablesForOrder = async (ownerDbConnection, order) => {
    if (!ownerDbConnection || !order) return;
    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
    const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
    const tableIds = (order.areatabledetails || []).flatMap((area) =>
        (area.tables || []).map((t) => t.tableid)
    );
    if (tableIds.length === 0) return;

    for (const tId of tableIds) {
        const otherActive = await OrderModel.findOne({
            _id: { $ne: order._id },
            branchid: order.branchid,
            orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] },
            paymentstatus: { $ne: "Paid" },
            "areatabledetails.tables.tableid": tId,
        }).lean();
        if (!otherActive) {
            await TableModel.updateOne(
                { branchid: order.branchid, tableid: tId },
                { availiblity: "Available" }
            );
        }
    }
};

/**
 * Merges prior partial GiftCard payment rows with newly redeemed GiftCard payments.
 */
const mergeGiftCardPaymentRows = (existingRows = [], newCards = []) => {
    const map = new Map();
    for (const row of Array.isArray(existingRows) ? existingRows : []) {
        if (!row) continue;
        const id = Number(row.giftCardId);
        if (!Number.isFinite(id)) continue;
        map.set(id, {
            giftCardId: id,
            cardNumberLast4: row.cardNumberLast4 || "",
            amountApplied: roundMoney2(row.amountApplied || 0),
        });
    }
    for (const card of Array.isArray(newCards) ? newCards : []) {
        if (!card) continue;
        const id = Number(card.giftCardId);
        if (!Number.isFinite(id)) continue;
        const prev = map.get(id);
        map.set(id, {
            giftCardId: id,
            cardNumberLast4: card.cardNumberLast4 || prev?.cardNumberLast4 || "",
            amountApplied: roundMoney2((prev?.amountApplied || 0) + Number(card.amountApplied || 0)),
        });
    }
    return Array.from(map.values()).filter((r) => r.amountApplied > 0);
};

/**
 * Quotes or settles an existing unpaid, non-cancelled order for a logged-in customer
 * (supporting Membership, Promo Coupon, Loyalty Rewards, Gift Cards, Cashback Wallet,
 * Remaining Cash at Counter, and Remaining Online Gateway).
 */
const quoteOrSettleExistingCustomerOrder = async ({
    req = null,
    adminDb: providedAdminDb = null,
    owner,
    ownerDbConnection: providedOwnerDb = null,
    customerDb: providedCustomerDb = null,
    customer = null,
    ownerOrder,
    customerOrder = null,
    reqBody = {},
    redeemMode = false,
    gatewayVerification = null,
}) => {
    if (!ownerOrder) {
        return { errorStatus: 404, errorMessage: "Order not found." };
    }
    if (String(ownerOrder.orderstatus || "").trim().toLowerCase() === "cancelled") {
        return { errorStatus: 400, errorMessage: "Cancelled orders cannot be paid." };
    }
    const payStatusLower = String(ownerOrder.paymentstatus || "").trim().toLowerCase();
    if (payStatusLower === "paid" || payStatusLower === "refunded") {
        return { errorStatus: 400, errorMessage: "This order is already paid." };
    }

    const adminDb = providedAdminDb || (req ? await resolveAdminConnection(req) : null);
    const ownerDbConnection = providedOwnerDb || await getDatabaseConnection(owner.dbName);

    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.model("Branches", Branch);
    const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
    const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);

    const [branchData, branchSetting, branchHoursDoc, miscSetting, catalogItems] = await Promise.all([
        BranchModel.findOne({ branchid: Number(ownerOrder.branchid) }).lean(),
        BranchSettingModel.findOne({ branchid: Number(ownerOrder.branchid) }).lean(),
        BranchHoursModel.findOne({ branchid: Number(ownerOrder.branchid) }).lean(),
        MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).lean(),
        ItemModel.find({
            ownerid: Number(owner.ownerid),
            $or: [
                { branchid: Number(ownerOrder.branchid) },
                { "branchAvailability.branchid": Number(ownerOrder.branchid) },
            ],
        }).lean(),
    ]);

    const decimalPlaces = Number.isFinite(Number(ownerOrder.decimal))
        ? Number(ownerOrder.decimal)
        : (Number.isFinite(Number(branchData?.decimal)) ? Number(branchData.decimal) : 2);
    const timeZone = miscSetting?.timeZone || branchHoursDoc?.timezone || "UTC";
    const channel = ["website", "user_app"].includes(String(reqBody?.channel || "").toLowerCase())
        ? String(reqBody.channel).toLowerCase()
        : "website";

    const customerId = customer?.customerid ?? ownerOrder.customerid ?? customerOrder?.customerid ?? null;
    const customerName = customer
        ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim()
        : (ownerOrder.customername || "");
    const customerPhone = customer?.phone || ownerOrder.phone || ownerOrder.customerphone || "";

    const existingGcPaid = roundMoney2(ownerOrder.giftCardPaidAmount || 0);
    const existingWalPaid = roundMoney2(ownerOrder.walletPaidAmount || 0);
    const hasPriorPartialTender = existingGcPaid > 0 || existingWalPaid > 0;

    // Pre-tax discount resolution (locked once any partial tender was already applied)
    const existingMembership = extractPlain(ownerOrder.membership);
    const existingCoupon = extractPlain(ownerOrder.coupon);
    const existingLoyalty = extractPlain(ownerOrder.loyalty);

    let activeMembership = existingMembership?.membershipid || existingMembership?.memberCode ? existingMembership : null;
    let activeCoupon = existingCoupon?.couponcode ? existingCoupon : null;
    let activeLoyalty = Number(existingLoyalty?.pointsRedeemed || 0) > 0 || Number(ownerOrder.loyaltyPointsDiscount || 0) > 0
        ? existingLoyalty
        : null;

    let newlyRedeemedMembership = null;
    let newlyRedeemedCoupon = null;
    let newlyRedeemedLoyalty = null;
    let membershipToRelease = null;
    let couponToRelease = null;
    let loyaltyToRelease = null;

    const activeOrderItems = extractActiveOrderItems(ownerOrder);

    const baseCalc = calculateOrderBilling({
        items: activeOrderItems.map((it) => ({ ...it })),
        ordertype: ownerOrder.ordertype || "Dine-in",
        branchSetting: branchSetting || {},
        branchData: branchData || {},
        existingOrder: ownerOrder,
        catalogItems,
        decimalPlaces,
        membership: null,
        coupon: null,
        loyalty: null,
    });
    const fullSubtotal = Number(baseCalc.subtotalprice || ownerOrder.subtotalprice || 0);

    if (!hasPriorPartialTender) {
        // 1. Membership
        const removeMembershipReq = reqBody?.removeMembership === true;
        const reqMemberCode = String(reqBody?.memberCode ?? reqBody?.membercode ?? "").trim().toUpperCase();
        const reqMembershipId = reqBody?.membershipId ?? reqBody?.membershipid ?? null;

        if (removeMembershipReq) {
            if (activeMembership) membershipToRelease = activeMembership;
            activeMembership = null;
        } else {
            const matchesExistingMember = Boolean(
                activeMembership && (
                    (!reqMemberCode && reqMembershipId == null) ||
                    (reqMemberCode && String(activeMembership.memberCode || "").toUpperCase() === reqMemberCode) ||
                    (reqMembershipId != null && Number(activeMembership.membershipid) === Number(reqMembershipId))
                )
            );
            if (!matchesExistingMember && (reqMemberCode || reqMembershipId != null || !activeMembership)) {
                const memRes = await validateAndComputeMembershipBenefits({
                    ownerDbConnection,
                    adminDb,
                    ownerId: owner.ownerid,
                    businessId: ownerOrder.businessid,
                    branchId: ownerOrder.branchid,
                    orderType: ownerOrder.ordertype || "Dine-in",
                    channel,
                    subtotalprice: fullSubtotal,
                    items: activeOrderItems,
                    branchSetting: branchSetting || {},
                    reqBody,
                    customerId,
                    customerPhone,
                    memberCode: reqMemberCode,
                    membershipId: reqMembershipId,
                    timeZone,
                    decimalPlaces,
                    excludeOrderId: ownerOrder._id,
                });
                const explicitMemReq = Boolean(reqMemberCode || reqMembershipId != null);
                if (explicitMemReq && !memRes.valid) {
                    return { errorStatus: memRes.statusCode || 400, errorMessage: memRes.message || "Membership cannot be applied." };
                }
                if (memRes.eligible) {
                    if (activeMembership) membershipToRelease = activeMembership;
                    if (redeemMode) {
                        const mRedeem = await redeemMembershipAtomic(ownerDbConnection, memRes.membership, memRes, {
                            orderId: String(ownerOrder._id),
                            orderno: ownerOrder.orderno,
                            branchid: ownerOrder.branchid,
                            channel,
                            ordertotal: 0,
                        });
                        if (!mRedeem.success) {
                            return { errorStatus: 400, errorMessage: mRedeem.message || "Failed to apply membership benefits." };
                        }
                        newlyRedeemedMembership = {
                            applied: true,
                            membershipSnapshot: memRes.membershipSnapshot,
                            membership: mRedeem.membership,
                            redeemedAt: mRedeem.redeemedAt,
                        };
                    }
                    activeMembership = memRes.membershipSnapshot;
                }
            }
        }

        // 2. Promo Coupon
        const removeCouponReq = reqBody?.removeCoupon === true;
        const reqCouponCode = normalizeCouponCode(reqBody?.couponcode ?? reqBody?.couponCode ?? "");
        if (removeCouponReq) {
            if (activeCoupon) couponToRelease = activeCoupon;
            activeCoupon = null;
        } else if (reqCouponCode) {
            const isSameCoupon = activeCoupon && normalizeCouponCode(activeCoupon.couponcode) === reqCouponCode;
            if (!isSameCoupon) {
                const cVal = await validateAndComputeCoupon({
                    ownerDbConnection,
                    adminDb,
                    ownerId: owner.ownerid,
                    couponCode: reqCouponCode,
                    businessId: ownerOrder.businessid,
                    branchId: ownerOrder.branchid,
                    branchCurrency: branchData?.currency || ownerOrder.currency || "",
                    branchCurrencySymbol: branchData?.currencysymbol || ownerOrder.currencysymbol || "",
                    currencyConfig: branchData || null,
                    orderType: ownerOrder.ordertype || "Dine-in",
                    channel,
                    subtotalprice: fullSubtotal,
                    customerId,
                    customerPhone,
                    timeZone,
                    decimalPlaces,
                    excludeOrderId: ownerOrder._id,
                });
                if (!cVal.valid) {
                    if (newlyRedeemedMembership) {
                        await releaseMembershipAtomic(ownerDbConnection, newlyRedeemedMembership.membershipSnapshot, {
                            redeemedAt: newlyRedeemedMembership.redeemedAt,
                        }).catch(() => { });
                    }
                    return { errorStatus: cVal.statusCode || 400, errorMessage: cVal.message };
                }

                // Check non-stackable membership vs coupon (authoritative from purchased CustomerMembership)
                if (activeMembership?.membershipid) {
                    const allowCouponStack = await resolveMembershipAllowCouponStacking({
                        ownerDbConnection,
                        membership: activeMembership,
                        ownerId: owner.ownerid,
                    });
                    if (!allowCouponStack) {
                        const memberSavings = Number(activeMembership.discountamount || 0) + Number(activeMembership.allowanceSavings || 0);
                        if (Number(cVal.discountAmount || 0) <= memberSavings) {
                            if (newlyRedeemedMembership) {
                                await releaseMembershipAtomic(ownerDbConnection, newlyRedeemedMembership.membershipSnapshot, {
                                    redeemedAt: newlyRedeemedMembership.redeemedAt,
                                }).catch(() => { });
                            }
                            return {
                                errorStatus: 400,
                                errorMessage: "Current membership plan cannot be stacked with promo coupons and already gives equal or higher savings.",
                            };
                        }
                        if (newlyRedeemedMembership) {
                            await releaseMembershipAtomic(ownerDbConnection, newlyRedeemedMembership.membershipSnapshot, {
                                redeemedAt: newlyRedeemedMembership.redeemedAt,
                            }).catch(() => { });
                            newlyRedeemedMembership = null;
                        } else if (existingMembership) {
                            membershipToRelease = existingMembership;
                        }
                        activeMembership = null;
                    }
                }

                if (redeemMode) {
                    const cRedeem = await redeemCouponAtomic(ownerDbConnection, cVal.coupon, {
                        orderId: String(ownerOrder._id),
                        orderno: ownerOrder.orderno,
                        branchid: ownerOrder.branchid,
                        customerid: customerId,
                        customername: customerName,
                        customerphone: customerPhone,
                        channel,
                        discountamount: cVal.discountAmount,
                        ordersubtotal: fullSubtotal,
                        ordertotal: 0,
                    });
                    if (!cRedeem.success) {
                        if (newlyRedeemedMembership) {
                            await releaseMembershipAtomic(ownerDbConnection, newlyRedeemedMembership.membershipSnapshot, {
                                redeemedAt: newlyRedeemedMembership.redeemedAt,
                            }).catch(() => { });
                        }
                        return { errorStatus: 400, errorMessage: cRedeem.message || "Failed to apply coupon." };
                    }
                    const logs = cRedeem.coupon?.redemptionLogs || [];
                    newlyRedeemedCoupon = {
                        applied: true,
                        couponSnapshot: cVal.couponSnapshot,
                        discountAmount: cVal.discountAmount,
                        redeemedAt: logs[logs.length - 1]?.redeemedAt || "",
                        autoDeactivated: Boolean(cRedeem.autoDeactivated),
                    };
                }
                if (activeCoupon) couponToRelease = activeCoupon;
                activeCoupon = cVal.couponSnapshot;
            }
        } else if (activeCoupon && activeMembership?.membershipid) {
            // Re-check stacking if membership was just applied onto an order that already had a coupon
            const allowCouponStack = await resolveMembershipAllowCouponStacking({
                ownerDbConnection,
                membership: activeMembership,
                ownerId: owner.ownerid,
            });
            if (!allowCouponStack) {
                const couponSavings = Number(ownerOrder.discountAmount ?? activeCoupon.discountamount ?? 0);
                const memberSavings = Number(activeMembership.discountamount || 0) + Number(activeMembership.allowanceSavings || 0);
                if (memberSavings >= couponSavings) {
                    couponToRelease = activeCoupon;
                    activeCoupon = null;
                } else {
                    if (newlyRedeemedMembership) {
                        await releaseMembershipAtomic(ownerDbConnection, newlyRedeemedMembership.membershipSnapshot, {
                            redeemedAt: newlyRedeemedMembership.redeemedAt,
                        }).catch(() => { });
                        newlyRedeemedMembership = null;
                    } else if (existingMembership) {
                        membershipToRelease = existingMembership;
                    }
                    activeMembership = null;
                }
            }
        }

        // 3. Loyalty Rewards
        const removeLoyaltyReq = reqBody?.removeLoyalty === true;
        const reqPoints = Number(reqBody?.pointsToRedeem || reqBody?.loyaltyPointsToRedeem || 0);
        const reqRewardId = String(reqBody?.rewardId || reqBody?.loyaltyRewardId || "").trim();

        const preLoyaltyCalc = calculateOrderBilling({
            items: activeOrderItems.map((it) => ({ ...it })),
            ordertype: ownerOrder.ordertype || "Dine-in",
            branchSetting: branchSetting || {},
            branchData: branchData || {},
            existingOrder: ownerOrder,
            catalogItems,
            decimalPlaces,
            membership: activeMembership,
            coupon: activeCoupon,
            loyalty: null,
        });
        const remainingForLoyalty = parseFloat(
            Math.max(0, fullSubtotal - Number(preLoyaltyCalc.membershipDiscountAmount || 0) - Number(preLoyaltyCalc.discountAmount || 0)).toFixed(decimalPlaces)
        );

        if (removeLoyaltyReq) {
            if (activeLoyalty) loyaltyToRelease = activeLoyalty;
            activeLoyalty = null;
        } else if (reqPoints > 0 || reqRewardId) {
            const isSameLoyalty = Boolean(
                activeLoyalty && (
                    (reqRewardId && String(activeLoyalty.rewardId || "") === reqRewardId) ||
                    (!reqRewardId && reqPoints > 0 && Number(activeLoyalty.pointsRedeemed || 0) === reqPoints)
                )
            );
            if (!isSameLoyalty) {
                const loyVal = await validateAndComputeRewardRedemption({
                    ownerDbConnection,
                    adminDb,
                    ownerId: owner.ownerid,
                    businessId: ownerOrder.businessid,
                    branchId: ownerOrder.branchid,
                    orderType: ownerOrder.ordertype || "Dine-in",
                    channel,
                    subtotalBeforeLoyalty: remainingForLoyalty,
                    fullSubtotal,
                    items: activeOrderItems,
                    customerId,
                    customerPhone,
                    pointsToRedeem: reqPoints,
                    rewardId: reqRewardId,
                    hasCoupon: Boolean(activeCoupon),
                    hasMembership: Boolean(activeMembership),
                    decimalPlaces,
                });
                if (!loyVal.valid) {
                    await finalizeOrRollbackOrderDiscounts({
                        ownerDbConnection,
                        couponPrep: newlyRedeemedCoupon || { applied: false },
                        membershipPrep: newlyRedeemedMembership || { applied: false },
                        rollbackOnly: true,
                    }).catch(() => { });
                    return { errorStatus: loyVal.statusCode || 400, errorMessage: loyVal.message || "Unable to apply loyalty rewards." };
                }
                if (loyVal.eligible) {
                    if (activeLoyalty) loyaltyToRelease = activeLoyalty;
                    if (redeemMode) {
                        const loyRedeem = await redeemPointsAtomic({
                            ownerDbConnection,
                            account: loyVal.account,
                            businessId: ownerOrder.businessid,
                            pointsToRedeem: loyVal.pointsToRedeem,
                            orderId: String(ownerOrder._id),
                            orderno: ownerOrder.orderno,
                            branchId: ownerOrder.branchid,
                            channel,
                        });
                        if (!loyRedeem.success) {
                            await finalizeOrRollbackOrderDiscounts({
                                ownerDbConnection,
                                couponPrep: newlyRedeemedCoupon || { applied: false },
                                membershipPrep: newlyRedeemedMembership || { applied: false },
                                rollbackOnly: true,
                            }).catch(() => { });
                            return { errorStatus: 400, errorMessage: loyRedeem.message || "Failed to redeem loyalty points." };
                        }
                        newlyRedeemedLoyalty = {
                            applied: true,
                            loyaltySnapshot: loyVal.loyaltySnapshot,
                            discountAmount: loyVal.discountAmount,
                            pointsRedeemed: loyVal.pointsToRedeem,
                            ledgerId: loyRedeem.ledgerId,
                            ownerId: owner.ownerid,
                            businessId: ownerOrder.businessid,
                            branchId: ownerOrder.branchid,
                            channel,
                            customerId: loyRedeem.account?.customerid ?? customerId,
                            customerPhone: loyRedeem.account?.customerphone || customerPhone,
                        };
                    }
                    activeLoyalty = loyVal.loyaltySnapshot;
                }
            }
        } else if (activeLoyalty) {
            const RewardProgramModel = ownerDbConnection.models.RewardProgram || ownerDbConnection.model("RewardProgram", RewardProgramSchema);
            const activeProg = await RewardProgramModel.findOne({ ownerid: Number(owner.ownerid), businessid: Number(ownerOrder.businessid), status: true }).lean();
            if (activeProg && ((activeCoupon && activeProg.allowStackWithCoupon === false) || (activeMembership && activeProg.allowStackWithMembership === false))) {
                loyaltyToRelease = activeLoyalty;
                activeLoyalty = null;
            }
        }
    }

    const fallbackSubtotal = Number(ownerOrder.subtotalprice || 0);
    const fallbackMemberDisc = Number(ownerOrder.membershipDiscountAmount || 0);
    const fallbackCouponDisc = Number(ownerOrder.discountAmount || 0);
    const fallbackLoyaltyDisc = Number(ownerOrder.loyaltyPointsDiscount || 0);

    const previewBilling = hasPriorPartialTender
        ? {
            subtotalprice: fallbackSubtotal,
            membershipDiscountAmount: fallbackMemberDisc,
            membership: activeMembership,
            discountAmount: fallbackCouponDisc,
            coupon: activeCoupon,
            loyaltyPointsDiscount: fallbackLoyaltyDisc,
            loyalty: activeLoyalty,
            netSubtotal: roundMoney2(Math.max(0, fallbackSubtotal - fallbackMemberDisc - fallbackCouponDisc - fallbackLoyaltyDisc)),
            totaltax: Number(ownerOrder.totaltax || 0),
            taxes: ownerOrder.taxes || [],
            beforeTaxCharges: ownerOrder.beforeTaxCharges || [],
            afterTaxCharges: ownerOrder.afterTaxCharges || [],
            additionalCharges: ownerOrder.additionalCharges || [],
            specialDayCharges: ownerOrder.specialDayCharges || [],
            roundoff: ownerOrder.roundoff || { status: false, roundedAmount: 0 },
            roundoffAmount: Number(ownerOrder.roundoffAmount || 0),
            totalprice: Number(ownerOrder.totalprice || 0),
        }
        : calculateOrderBilling({
            items: activeOrderItems.map((it) => ({ ...it })),
            ordertype: ownerOrder.ordertype || "Dine-in",
            branchSetting: branchSetting || {},
            branchData: branchData || {},
            existingOrder: ownerOrder,
            catalogItems,
            reqBody,
            decimalPlaces,
            membership: activeMembership,
            coupon: activeCoupon,
            loyalty: activeLoyalty,
        });

    const depositApplied = roundMoney2(ownerOrder.reservationDepositApplied || 0);
    const totalAfterDiscounts = roundMoney2(previewBilling.totalprice || ownerOrder.totalprice || 0);
    const payableBeforeNewTenders = roundMoney2(
        Math.max(0, totalAfterDiscounts - depositApplied - existingGcPaid - existingWalPaid)
    );

    const requestedRemainingPm = String(reqBody?.remainingPaymentMethod || reqBody?.paymentmethod || "Online").trim().toLowerCase() === "cash"
        ? "Cash"
        : "Online";

    const tenderPrep = await prepareAndRedeemOrderTenders({
        ownerDbConnection,
        adminDb,
        ownerId: owner.ownerid,
        businessId: ownerOrder.businessid,
        branchId: ownerOrder.branchid,
        currency: branchData?.currency || ownerOrder.currency || "",
        customerId,
        customerPhone,
        reqBody,
        orderTotalBeforeTenders: payableBeforeNewTenders,
        reservationDepositApplied: 0,
        requestedPaymentMethod: requestedRemainingPm,
        channel,
        redeemTenders: Boolean(redeemMode),
    });

    if (tenderPrep.errorStatus) {
        if (redeemMode) {
            await finalizeOrRollbackOrderDiscounts({
                ownerDbConnection,
                couponPrep: newlyRedeemedCoupon || { applied: false },
                membershipPrep: newlyRedeemedMembership || { applied: false },
                loyaltyPrep: newlyRedeemedLoyalty || { applied: false },
                rollbackOnly: true,
            }).catch(() => { });
        }
        return { errorStatus: tenderPrep.errorStatus, errorMessage: tenderPrep.errorMessage };
    }

    const { giftCardPrep, walletPrep } = tenderPrep;
    const totalGcPaid = roundMoney2(existingGcPaid + Number(giftCardPrep.totalApplied || 0));
    const totalWalPaid = roundMoney2(existingWalPaid + Number(walletPrep.amountApplied || 0));
    const mergedGcPayments = mergeGiftCardPaymentRows(ownerOrder.giftCardPayments, giftCardPrep.cards);
    const remainingPayable = roundMoney2(
        Math.max(0, payableBeforeNewTenders - Number(giftCardPrep.totalApplied || 0) - Number(walletPrep.amountApplied || 0))
    );

    if (!redeemMode) {
        let tenantContext = null;
        try {
            const modRes = adminDb ? await getOwnerActiveModules(adminDb, owner.ownerid) : { modules: {} };
            const mods = modRes?.modules || {};
            const resolvedBizId = Number(ownerOrder.businessid ?? branchData?.businessid);
            const giftCardsActive = Number.isFinite(resolvedBizId)
                ? await isGiftCardProgramActive(ownerDbConnection, resolvedBizId, mods.giftcards === true)
                : false;
            tenantContext = {
                ownerId: Number(owner.ownerid),
                businessId: Number.isFinite(resolvedBizId) ? resolvedBizId : null,
                branchId: Number(ownerOrder.branchid ?? branchData?.branchid),
                currency: branchData?.currency || ownerOrder.currency || "",
                currencysymbol: branchData?.currencysymbol || ownerOrder.currencysymbol || "$",
                currencyposition: branchData?.currencyposition || ownerOrder.currencyposition || "left",
                thousandseparator: branchData?.thousandseparator || ownerOrder.thousandseparator || ",",
                decimalseparator: branchData?.decimalseparator || ownerOrder.decimalseparator || ".",
                decimal: decimalPlaces,
                couponEnabled: mods.coupon === true,
                membershipEnabled: mods.membership === true,
                rewardsEnabled: mods.rewards === true,
                giftCardsEnabled: giftCardsActive,
                cashbackEnabled: mods.cashback === true,
            };
        } catch {
            // keep tenantContext null on helper lookup errors
        }

        const quoteAllowCouponStacking = previewBilling.membership?.membershipid
            ? await resolveMembershipAllowCouponStacking({
                ownerDbConnection,
                membership: previewBilling.membership,
                ownerId: owner.ownerid,
            })
            : false;

        return {
            success: true,
            quote: {
                ...(tenantContext ? { tenantContext } : {}),
                subtotalprice: previewBilling.subtotalprice ?? fallbackSubtotal,
                membershipDiscountAmount: previewBilling.membershipDiscountAmount || 0,
                membership: previewBilling.membership
                    ? { ...previewBilling.membership, allowCouponStacking: quoteAllowCouponStacking }
                    : null,
                allowCouponStacking: quoteAllowCouponStacking,
                discountAmount: previewBilling.discountAmount || 0,
                coupon: previewBilling.coupon || null,
                loyaltyPointsDiscount: previewBilling.loyaltyPointsDiscount || 0,
                loyalty: previewBilling.loyalty || null,
                netSubtotal: previewBilling.netSubtotal ?? roundMoney2(
                    Math.max(
                        0,
                        Number(previewBilling.subtotalprice ?? fallbackSubtotal) -
                        Number(previewBilling.membershipDiscountAmount || 0) -
                        Number(previewBilling.discountAmount || 0) -
                        Number(previewBilling.loyaltyPointsDiscount || 0)
                    )
                ),
                taxes: previewBilling.taxes || [],
                totaltax: previewBilling.totaltax || 0,
                additionalCharges: previewBilling.additionalCharges || [],
                specialDayCharges: previewBilling.specialDayCharges || [],
                roundoff: previewBilling.roundoff || { status: false, roundedAmount: 0 },
                roundoffAmount: previewBilling.roundoffAmount || 0,
                totalprice: totalAfterDiscounts,
                reservationDepositApplied: depositApplied,
                existingGiftCardPaidAmount: existingGcPaid,
                existingWalletPaidAmount: existingWalPaid,
                newGiftCardPaidAmount: roundMoney2(giftCardPrep.totalApplied || 0),
                newWalletPaidAmount: roundMoney2(walletPrep.amountApplied || 0),
                giftCardPaidAmount: totalGcPaid,
                walletPaidAmount: totalWalPaid,
                remainingBalanceDue: remainingPayable,
                coveredInFullBySplitTender: remainingPayable <= 0,
            },
        };
    }

    // Redeem Mode — Persist onto Owner Order & sync Customer Order
    if (!hasPriorPartialTender) {
        recalculateOrderBilling(
            ownerOrder,
            branchSetting || {},
            branchData || {},
            reqBody,
            decimalPlaces,
            catalogItems,
            {
                membership: activeMembership,
                coupon: activeCoupon,
                loyalty: activeLoyalty,
                giftCardPaidAmount: totalGcPaid,
                walletPaidAmount: totalWalPaid,
            }
        );
        await recomputeLinkedReservationDepositOnOrder({
            ownerDbConnection,
            orderDoc: ownerOrder,
            branchSettingDoc: branchSetting,
        }).catch(() => { });
        ownerOrder.totalDiscountAmount = computeOrderTotalDiscount(ownerOrder, decimalPlaces);
    }

    const nowIso = new Date().toISOString();
    const isGatewayPaid = Boolean(gatewayVerification?.paid);
    const isFullyPaid = remainingPayable <= 0 || isGatewayPaid;

    let resolvedPaymentMethod = requestedRemainingPm;
    if (totalGcPaid > 0 && totalWalPaid <= 0 && remainingPayable <= 0) {
        resolvedPaymentMethod = "GiftCard";
    } else if (totalWalPaid > 0 && totalGcPaid <= 0 && remainingPayable <= 0) {
        resolvedPaymentMethod = "Wallet";
    } else if (totalGcPaid > 0 || totalWalPaid > 0) {
        resolvedPaymentMethod = "Split";
    } else if (isGatewayPaid) {
        resolvedPaymentMethod = "Online";
    }

    ownerOrder.giftCardPaidAmount = totalGcPaid;
    ownerOrder.giftCardPayments = mergedGcPayments;
    ownerOrder.markModified("giftCardPayments");
    ownerOrder.walletPaidAmount = totalWalPaid;
    ownerOrder.paymentmethod = resolvedPaymentMethod;
    ownerOrder.updatedAt = nowIso;
    ownerOrder.statusLogs = Array.isArray(ownerOrder.statusLogs) ? ownerOrder.statusLogs : [];

    if (isFullyPaid) {
        const finalGatewayPaid = isGatewayPaid ? remainingPayable : 0;
        const paidLabel = customerName || "Customer Self-Pay";
        const attribution = buildSettlementAttributionFields({
            employeeId: ownerOrder.settledByEmployeeId ?? ownerOrder.createdByEmployeeId ?? null,
            employeeName: paidLabel,
        });
        ownerOrder.paymentstatus = "Paid";
        ownerOrder.remainingPaidAmount = roundMoney2(finalGatewayPaid);
        ownerOrder.remainingPaymentMethod = finalGatewayPaid > 0 ? "Online" : "";
        ownerOrder.balanceDue = 0;
        ownerOrder.paymentconfirmemployee = attribution.paymentconfirmemployee;
        if (!ownerOrder.settledByEmployeeName) {
            ownerOrder.settledByEmployeeName = attribution.settledByEmployeeName;
        }
        if (isGatewayPaid) {
            ownerOrder.paymentTransactionRef = gatewayVerification.transactionRef || ownerOrder.paymentTransactionRef;
            ownerOrder.paymentProvider = gatewayVerification.provider || ownerOrder.paymentProvider;
            ownerOrder.providerPaymentId = gatewayVerification.providerPaymentId || ownerOrder.providerPaymentId;
        }
        ownerOrder.statusLogs.push({
            newStatus: "Payment Confirmed",
            updatedByEmployeeName: paidLabel,
            updatedAt: nowIso,
        });
    } else {
        ownerOrder.paymentstatus = "UnPaid";
        ownerOrder.remainingPaymentMethod = "Cash";
        ownerOrder.remainingPaidAmount = remainingPayable;
        ownerOrder.balanceDue = remainingPayable;
        ownerOrder.statusLogs.push({
            newStatus: (totalGcPaid > 0 || totalWalPaid > 0)
                ? "Split Tender Applied (Cash Due at Counter)"
                : "Benefits Applied (Cash Due at Counter)",
            updatedByEmployeeName: customerName || "Customer",
            updatedAt: nowIso,
        });
    }

    try {
        await ownerOrder.save();
    } catch (saveErr) {
        await finalizeOrRollbackOrderDiscounts({
            ownerDbConnection,
            couponPrep: newlyRedeemedCoupon || { applied: false },
            membershipPrep: newlyRedeemedMembership || { applied: false },
            loyaltyPrep: newlyRedeemedLoyalty || { applied: false },
            giftCardPrep,
            walletPrep,
            rollbackOnly: true,
        }).catch(() => { });
        throw saveErr;
    }

    // Link newly committed redemptions & release replaced ones
    await finalizeOrRollbackOrderDiscounts({
        ownerDbConnection,
        couponPrep: newlyRedeemedCoupon || { applied: false },
        membershipPrep: newlyRedeemedMembership || { applied: false },
        loyaltyPrep: newlyRedeemedLoyalty || { applied: false },
        giftCardPrep,
        walletPrep,
        orderDoc: ownerOrder,
        rollbackOnly: false,
    }).catch((err) => console.warn("[SettleOrder] Linking redemptions warning:", err?.message || err));

    if (membershipToRelease) {
        await releaseMembershipAtomic(ownerDbConnection, membershipToRelease, {
            orderId: String(ownerOrder._id),
            orderno: ownerOrder.orderno,
            branchid: ownerOrder.branchid,
        }).catch(() => { });
    }
    if (couponToRelease) {
        await releaseCouponAtomic(ownerDbConnection, couponToRelease, {
            orderId: String(ownerOrder._id),
            orderno: ownerOrder.orderno,
            branchid: ownerOrder.branchid,
        }).catch(() => { });
    }
    if (loyaltyToRelease && Number(loyaltyToRelease.pointsRedeemed || 0) > 0) {
        await releasePointsAtomic({
            ownerDbConnection,
            accountId: loyaltyToRelease.accountId ?? null,
            businessId: ownerOrder.businessid,
            customerId,
            customerPhone,
            pointsToRelease: Number(loyaltyToRelease.pointsRedeemed || 0),
            orderId: String(ownerOrder._id),
            orderno: ownerOrder.orderno,
            branchId: ownerOrder.branchid,
            channel,
            reason: "Replaced loyalty reward during customer self-pay",
        }).catch(() => { });
    }

    if (isFullyPaid) {
        await settleReservationDepositOnOrderPaid({
            ownerDbConnection,
            orderDoc: ownerOrder,
            settledByName: ownerOrder.paymentconfirmemployee || customerName || "Customer Self-Pay",
        }).catch((depErr) => console.warn("[SettleOrder] Deposit settle warning:", depErr?.message || depErr));

        await releaseDineInTablesForOrder(ownerDbConnection, ownerOrder).catch((tblErr) =>
            console.warn("[SettleOrder] Table release warning:", tblErr?.message || tblErr)
        );
    }

    // Sync CustomerDB order
    let customerDbConnection = providedCustomerDb;
    if (!customerDbConnection) {
        await connectCustomerDB();
        customerDbConnection = getCustomerDBConnection();
    }
    let syncedCustomerOrder = customerOrder;
    if (customerDbConnection) {
        const CustomerOrderModel = customerDbConnection.models.CustomerOrder || customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
        if (!syncedCustomerOrder) {
            syncedCustomerOrder = await CustomerOrderModel.findOne({
                branchid: Number(ownerOrder.branchid),
                orderno: Number(ownerOrder.orderno),
            });
        }
        if (syncedCustomerOrder) {
            syncBillingFieldsToCustomerOrder(ownerOrder, syncedCustomerOrder);
            syncedCustomerOrder.paymentstatus = ownerOrder.paymentstatus;
            syncedCustomerOrder.paymentmethod = ownerOrder.paymentmethod;
            if (isFullyPaid) {
                syncedCustomerOrder.paymentconfirmemployee = ownerOrder.paymentconfirmemployee;
                if (ownerOrder.paymentTransactionRef) syncedCustomerOrder.paymentTransactionRef = ownerOrder.paymentTransactionRef;
                if (ownerOrder.paymentProvider) syncedCustomerOrder.paymentProvider = ownerOrder.paymentProvider;
                if (ownerOrder.providerPaymentId) syncedCustomerOrder.providerPaymentId = ownerOrder.providerPaymentId;
            }
            syncedCustomerOrder.statusLogs = ownerOrder.statusLogs;
            syncedCustomerOrder.updatedAt = nowIso;
            await syncedCustomerOrder.save().catch((e) => console.warn("[SettleOrder] CustomerOrder sync warning:", e?.message || e));
        }
    }

    if (isFullyPaid) {
        await creditLoyaltyPointsIfEligible({
            ownerDbConnection,
            adminDb,
            owner,
            order: ownerOrder,
            customerDb: customerDbConnection,
        }).catch((e) => console.error("[SettleOrder] Loyalty earn error:", e?.message || e));

        await creditCashbackIfEligible({
            ownerDbConnection,
            adminDb,
            owner,
            order: ownerOrder,
            customerDb: customerDbConnection,
        }).catch((e) => console.error("[SettleOrder] Cashback earn error:", e?.message || e));
    }

    return {
        success: true,
        paidInFull: isFullyPaid,
        order: ownerOrder,
        customerOrder: syncedCustomerOrder,
        remainingBalanceDue: isFullyPaid ? 0 : remainingPayable,
    };
};

module.exports = {
    releaseDineInTablesForOrder,
    quoteOrSettleExistingCustomerOrder,
};