const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const ReferralHistory = require("../../../models/AdminPanel/Subscription/referralhistory-model");
const Owner = require("../../../models/UserType/owner-model");
const Plan = require("../../../models/AdminPanel/Subscription/plan-model");
const Addon = require("../../../models/AdminPanel/Subscription/addon-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const FiscalYearSetting = require("../../../models/AdminPanel/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const moment = require('moment-timezone');
const Business = require("../../../models/Owner/Main/business-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Razorpay = require("razorpay");
const crypto = require("crypto");
const mongoose = require("mongoose");
const Coupon = require("../../../models/AdminPanel/Subscription/coupon-model");
const Referral = require("../../../models/AdminPanel/System/Setting/referral-model");
const PaymentGateway = require("../../../models/AdminPanel/System/Setting/paymentgateway-model");
const { getMembershipModels } = require("../../../utils/membershipHelpers");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");
const { decryptSecret } = require("../../../utils/cryptoSecretHelper");
const { sendSubscriptionConfirmationEmail, formatPlanDuration } = require("../../../utils/subscriptionEmailService");
const {
    notifyOwnerOnSubscription,
    notifyOwnerOnSubscriptionCancellation,
    notifySuperAdminsOnSubscription,
    notifySuperAdminsOnSubscriptionCancellation,
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
} = require("../../../utils/fcmNotificationService");

/** Adds `purchasedAtFormatted` / `expiredAtFormatted` using `timezoneToUse` and `dateFormat`. */
const formatSubscriptionDates = (subscriptionObj, ownerDateFormat, timezoneToUse) => {
    if (subscriptionObj.purchasedAt) {
        const purchasedMoment = moment(subscriptionObj.purchasedAt);
        subscriptionObj.purchasedAtFormatted = purchasedMoment.tz(timezoneToUse).format(ownerDateFormat);
    }

    if (subscriptionObj.expiredAt) {
        const expiredMoment = moment(subscriptionObj.expiredAt);
        subscriptionObj.expiredAtFormatted = expiredMoment.tz(timezoneToUse).format(ownerDateFormat);
    }

    if (subscriptionObj.createdAt) {
        const createdMoment = moment(subscriptionObj.createdAt);
        subscriptionObj.createdAtFormatted = createdMoment.tz(timezoneToUse).format(ownerDateFormat);
    }

    return subscriptionObj;
};

/** Subset of currency fields for JSON responses. */
const formatCurrencyResponse = (currencyDetails) => {
    if (!currencyDetails) return null;

    return {
        currencyid: currencyDetails.currencyid,
        currency: currencyDetails.currency,
        currencysymbol: currencyDetails.currencysymbol,
        currencyposition: currencyDetails.currencyposition,
        thousandseparator: currencyDetails.thousandseparator,
        decimalseparator: currencyDetails.decimalseparator,
        decimal: currencyDetails.decimal
    };
};

/** Resolves currency code from Admin MiscSetting + Currency. */
const resolveAdminBillingCurrency = async (adminDb, { paypalCompatible = false } = {}) => {
    const miscSetting = await MiscSetting(adminDb).findOne().lean();
    let currencyCode = paypalCompatible ? "USD" : "INR";
    if (miscSetting && miscSetting.currencyid) {
        const currencyDetails = await Currency(adminDb).findOne({ currencyid: miscSetting.currencyid }).lean();
        if (currencyDetails && currencyDetails.currency) {
            const cur = String(currencyDetails.currency).toUpperCase();
            if (paypalCompatible) {
                const paypalSupported = new Set([
                    "AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS",
                    "JPY", "MYR", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD",
                    "SEK", "CHF", "THB", "USD",
                ]);
                currencyCode = paypalSupported.has(cur) ? cur : "USD";
            } else {
                currencyCode = cur;
            }
        }
    }
    return currencyCode;
};

/**
 * Computes authoritative coupon + referral discounts from the database so clients
 * cannot spoof `coupondiscountamount` or `referraldiscountamount`.
 */
const resolveAuthoritativeSubscriptionCheckout = async ({
    adminDb,
    plan,
    addonsList = [],
    ownerNumericId,
    couponid = null,
    couponcode = "",
    referralpointused = 0,
}) => {
    const baseTotals = calculatePlanCheckoutTotals(plan, 0, 0, addonsList);
    const baseWithAddons = (baseTotals.discountedPrice || 0) + (baseTotals.addonAmount || 0);

    let verifiedCouponDiscount = 0;
    let resolvedCouponId = couponid ? Number(couponid) : undefined;
    let resolvedCouponCode = couponcode ? String(couponcode).trim() : undefined;

    if (couponid || (couponcode && String(couponcode).trim())) {
        const CouponModel = Coupon(adminDb);
        let couponDoc = null;
        if (couponid != null && !Number.isNaN(Number(couponid))) {
            couponDoc = await CouponModel.findOne({ couponid: Number(couponid) }).lean();
        }
        if (!couponDoc && typeof couponid === "string" && /^[0-9a-fA-F]{24}$/.test(couponid.trim())) {
            couponDoc = await CouponModel.findOne({ _id: couponid.trim() }).lean();
        }
        if (!couponDoc && resolvedCouponCode) {
            const escaped = resolvedCouponCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            couponDoc = await CouponModel.findOne({
                couponcode: { $regex: new RegExp(`^${escaped}$`, "i") },
            }).lean();
        }

        if (!couponDoc || couponDoc.status === false) {
            return { errorStatus: 400, errorMessage: "Invalid or inactive subscription coupon." };
        }
        if (
            couponDoc.couponlimittype === "limited" &&
            Number(couponDoc.couponlimit) > 0 &&
            Number(couponDoc.usedcount || 0) >= Number(couponDoc.couponlimit)
        ) {
            return { errorStatus: 400, errorMessage: "Subscription coupon usage limit reached." };
        }
        if (Array.isArray(couponDoc.plans) && couponDoc.plans.length > 0 && plan.planid != null) {
            const eligible = couponDoc.plans.some((p) => Number(p.planid) === Number(plan.planid));
            if (!eligible) {
                return { errorStatus: 400, errorMessage: "Coupon is not valid for the selected plan." };
            }
        }

        const cType = String(couponDoc.coupontype || couponDoc.discounttype || "").toLowerCase();
        const cAmt = Number(couponDoc.couponamount ?? couponDoc.discount ?? 0) || 0;
        if (baseWithAddons > 0 && cAmt > 0) {
            verifiedCouponDiscount = cType === "percentage"
                ? (baseWithAddons * cAmt) / 100
                : Math.min(cAmt, baseWithAddons);
        }
        resolvedCouponId = couponDoc.couponid != null ? Number(couponDoc.couponid) : resolvedCouponId;
        resolvedCouponCode = couponDoc.couponcode || resolvedCouponCode;
    }

    const subtotalAfterCoupon = Math.max(baseWithAddons - Math.min(verifiedCouponDiscount, baseWithAddons), 0);

    let verifiedReferralPointsUsed = 0;
    let verifiedReferralDiscount = 0;
    const requestedPts = Math.max(0, Math.floor(Number(referralpointused) || 0));
    if (requestedPts > 0 && ownerNumericId != null && subtotalAfterCoupon > 0) {
        const [refSetting, refHistory] = await Promise.all([
            Referral(adminDb).findOne().lean(),
            ReferralHistory(adminDb).findOne({ ownerid: Number(ownerNumericId) }).lean(),
        ]);
        const convRate = Number(refSetting?.conversionrate || 0);
        const availablePts = Math.max(0, Number(refHistory?.referralpoint || 0));
        if (requestedPts > availablePts) {
            return { errorStatus: 400, errorMessage: "Insufficient referral points." };
        }
        if (convRate > 0 && availablePts > 0) {
            const maxByAmount = Math.floor(subtotalAfterCoupon * convRate);
            verifiedReferralPointsUsed = Math.min(requestedPts, availablePts, maxByAmount);
            verifiedReferralDiscount = verifiedReferralPointsUsed / convRate;
        }
    }

    const checkoutTotals = calculatePlanCheckoutTotals(
        plan,
        verifiedCouponDiscount,
        verifiedReferralDiscount,
        addonsList
    );

    return {
        errorStatus: null,
        errorMessage: null,
        checkoutTotals,
        resolvedCouponId,
        resolvedCouponCode,
        verifiedReferralPointsUsed,
    };
};

/** Plan checkout totals: (plan discount + addons * qty) → coupon discount → referral discount → tax on reduced amount. */
const calculatePlanCheckoutTotals = (plan, couponDiscountInput = 0, referralDiscountInput = 0, addons = []) => {
    const planPrice = parseFloat(plan.price) || 0;
    let discountAmount = 0;
    const isDiscount = plan.isdiscount || false;
    const discountType = (plan.discounttype || "").toLowerCase();
    const discountValue = parseFloat(plan.discount) || 0;
    if (isDiscount && discountValue > 0) {
        if (discountType === "percentage") discountAmount = (planPrice * discountValue) / 100;
        else if (discountType === "fixed") discountAmount = discountValue;
    }
    const discountedPrice = planPrice - discountAmount;
    const addonAmount = (Array.isArray(addons) ? addons : []).reduce((sum, a) => {
        const p = parseFloat(a.price) || 0;
        const q = Math.max(parseInt(a.quantity, 10) || 1, 1);
        return sum + (p * q);
    }, 0);
    const baseWithAddons = discountedPrice + addonAmount;

    const couponDiscountAmount = Math.min(
        Math.max(parseFloat(couponDiscountInput) || 0, 0),
        baseWithAddons,
    );
    const subtotalAfterCoupon = baseWithAddons - couponDiscountAmount;
    const referralDiscountAmount = Math.min(
        Math.max(parseFloat(referralDiscountInput) || 0, 0),
        subtotalAfterCoupon,
    );
    const subtotalAfterAllDiscounts = subtotalAfterCoupon - referralDiscountAmount;
    let taxesAmount = 0;
    if (plan.taxes && Array.isArray(plan.taxes)) {
        plan.taxes.forEach((tax) => {
            const taxType = (tax.taxtype || "").toLowerCase();
            const taxValue = parseFloat(tax.price) || 0;
            if (taxType === "percentage") taxesAmount += (subtotalAfterAllDiscounts * taxValue) / 100;
            else if (taxType === "fixed") taxesAmount += taxValue;
        });
    }
    const totalAmount = subtotalAfterAllDiscounts + taxesAmount;
    return {
        planPrice,
        discountAmount,
        discountedPrice,
        addonAmount,
        couponDiscountAmount,
        subtotalAfterCoupon,
        referralDiscountAmount,
        subtotalAfterAllDiscounts,
        taxesAmount,
        totalAmount,
    };
};

/** Resolves add-on models from DB and maps their quantities */
const resolveAddonsWithQuantities = async (reqDb, rawAddons = [], rawAddonIds = []) => {
    const quantityMap = new Map();
    if (Array.isArray(rawAddons) && rawAddons.length > 0) {
        rawAddons.forEach(item => {
            if (typeof item === 'object' && item !== null) {
                const id = item.addonid ?? item._id ?? item.id;
                const qty = Math.max(parseInt(item.quantity, 10) || 1, 1);
                if (id != null) quantityMap.set(String(id), qty);
            } else if (item != null) {
                quantityMap.set(String(item), 1);
            }
        });
    }
    if (Array.isArray(rawAddonIds) && rawAddonIds.length > 0) {
        rawAddonIds.forEach(item => {
            if (typeof item === 'object' && item !== null) {
                const id = item.addonid ?? item._id ?? item.id;
                const qty = Math.max(parseInt(item.quantity, 10) || 1, 1);
                if (id != null && !quantityMap.has(String(id))) quantityMap.set(String(id), qty);
            } else if (item != null && !quantityMap.has(String(item))) {
                quantityMap.set(String(item), 1);
            }
        });
    }

    if (quantityMap.size === 0) return [];

    const AddonModel = Addon(reqDb);
    const allKeys = Array.from(quantityMap.keys());
    const objectIds = allKeys.filter(id => typeof id === 'string' && id.length === 24);
    const numericIds = allKeys.map(id => Number(id)).filter(id => !isNaN(id));
    const orConditions = [];
    if (objectIds.length > 0) orConditions.push({ _id: { $in: objectIds } });
    if (numericIds.length > 0) orConditions.push({ addonid: { $in: numericIds } });
    if (orConditions.length === 0) return [];

    const fetchedAddons = await AddonModel.find({ $or: orConditions });
    return fetchedAddons.map(addonDoc => {
        const docObj = addonDoc.toObject ? addonDoc.toObject() : addonDoc;
        const q = quantityMap.get(String(docObj._id)) || quantityMap.get(String(docObj.addonid)) || 1;
        return {
            ...docObj,
            quantity: q
        };
    });
};

/** e.g. 202605-000001 — purchase YYYYMM prefix, sequence increments atomically per fiscal year. */
const generateInvoiceNumber = async (SubscriptionHistoryModel, fiscalyearid, purchaseMoment) => {
    const yearMonth = purchaseMoment.format("YYYYMM");
    const invoicePrefix = `${yearMonth}-`;

    const conn = SubscriptionHistoryModel?.db;
    if (conn && typeof conn.model === "function") {
        const nextSequence = await getNextSequence(
            conn,
            `sub_invoice:fy:${fiscalyearid}`,
            {
                seedModel: SubscriptionHistoryModel,
                seedField: "invoicenumber",
                seedMatch: { fiscalyearid, invoicenumber: { $exists: true, $nin: [null, ""] } },
                extractMaxFn: (doc) => {
                    const parts = String(doc?.invoicenumber || "").split("-");
                    const parsed = parseInt(parts[parts.length - 1], 10);
                    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
                },
            }
        );
        return `${invoicePrefix}${String(nextSequence).padStart(6, "0")}`;
    }

    const subscriptionsInFy = await SubscriptionHistoryModel.find({
        fiscalyearid,
        invoicenumber: { $exists: true, $nin: [null, ""] }
    }).select("invoicenumber").lean();

    let maxSequence = 0;
    for (const sub of subscriptionsInFy) {
        if (!sub.invoicenumber) continue;
        const parts = sub.invoicenumber.split("-");
        const sequencePart = parts[parts.length - 1];
        const parsed = parseInt(sequencePart, 10);
        if (!isNaN(parsed) && parsed > maxSequence) maxSequence = parsed;
    }

    const nextSequence = maxSequence + 1;
    return `${invoicePrefix}${String(nextSequence).padStart(6, "0")}`;
};

/** When a referred owner subscribes, credit the referrer's pending referral row. */
const creditReferralOnSubscription = async (adminDb, referredOwnerId) => {
    const ReferralHistoryModel = ReferralHistory(adminDb);
    const histories = await ReferralHistoryModel.find({
        referraldetails: {
            $elemMatch: {
                referralownerid: referredOwnerId,
                status: "Pending",
            },
        },
    });

    for (const history of histories) {
        let changed = false;
        for (const detail of history.referraldetails || []) {
            if (detail.referralownerid !== referredOwnerId || detail.status !== "Pending") {
                continue;
            }
            const points = Number(detail.referralpoint) || 0;
            detail.status = "Credit";
            history.referralpoint = (history.referralpoint || 0) + points;
            changed = true;
        }
        if (changed) {
            history.markModified("referraldetails");
            await history.save();
        }
    }
};

/** Redeem owner's referral points after successful subscription purchase. */
const redeemReferralPointsOnSubscription = async (adminDb, ownerId, pointsToRedeem) => {
    const redeemPoints = Number(pointsToRedeem) || 0;
    if (redeemPoints <= 0) return;

    const ReferralHistoryModel = ReferralHistory(adminDb);
    const updated = await ReferralHistoryModel.findOneAndUpdate(
        {
            ownerid: ownerId,
            referralpoint: { $gte: redeemPoints },
        },
        {
            $inc: {
                referralpoint: -redeemPoints,
                redeemedpoint: redeemPoints,
            },
        },
        { new: true }
    );

    if (!updated) {
        throw new Error("Insufficient referral points or referral history not found.");
    }
};

/** When a coupon is used, if coupon limit is limited, increment usedcount and if usedcount >= couponlimit set status to false. */
const processCouponUsage = async (adminDb, couponId, couponCode) => {
    if (!couponId && !couponCode) return;
    const CouponModel = Coupon(adminDb);
    let coupon = null;

    // First try numeric couponid (since couponid in model is Number)
    if (couponId != null && !Number.isNaN(Number(couponId))) {
        coupon = await CouponModel.findOne({ couponid: Number(couponId) });
    }

    // Next try MongoDB _id if couponId is a 24-character hexadecimal string
    if (!coupon && typeof couponId === "string" && /^[0-9a-fA-F]{24}$/.test(couponId.trim())) {
        coupon = await CouponModel.findOne({ _id: couponId.trim() });
    }

    // Next try couponcode
    if (!coupon && couponCode && typeof couponCode === "string" && couponCode.trim()) {
        coupon = await CouponModel.findOne({
            couponcode: { $regex: new RegExp(`^${couponCode.trim()}$`, "i") },
        });
    }

    if (!coupon) {
        console.log("Coupon not found for usage increment:", { couponId, couponCode });
        return;
    }

    if (coupon.couponlimittype === "limited") {
        const currentCount = Number(coupon.usedcount) || 0;
        const nextUsedCount = currentCount + 1;
        coupon.usedcount = nextUsedCount;

        const limit = Number(coupon.couponlimit) || 0;
        if (limit > 0 && nextUsedCount >= limit) {
            coupon.status = false;
        }

        coupon.updatedAt = new Date().toISOString();
        await coupon.save();
    }
};

const get_all_subscription_history = async (req, res) => {
    try {
        const { fiscalYearId } = req.params;

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        const CurrencyModel = Currency(req.db);
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const FiscalYearModel = FiscalYearSetting(req.db);
        const activeFiscalYear = await FiscalYearModel.findOne({ status: "active" });
        const isActiveFiscalYear = activeFiscalYear && (
            String(activeFiscalYear.fiscalyearid) === String(fiscalYearId) ||
            String(activeFiscalYear._id) === String(fiscalYearId)
        );

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        let query;
        if (isActiveFiscalYear) {
            query = {
                $or: [
                    { fiscalyearid: fiscalYearId },
                    { plantype: { $regex: /^(free|limited)$/i }, status: "active" }
                ]
            };
        } else {
            query = { fiscalyearid: fiscalYearId };
        }

        const allSubscriptionHistory = await SubscriptionHistoryModel.find(query).sort({ createdAt: -1 });

        if (!allSubscriptionHistory || allSubscriptionHistory.length === 0) {
            return res.status(200).json({
                subscriptionHistory: [],
                currency: formatCurrencyResponse(currencyDetails)
            });
        }

        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateFormat = miscSetting && miscSetting.dateFormat ? miscSetting.dateFormat : "DD/MM/YYYY";

        const ownerIds = [...new Set(
            allSubscriptionHistory
                .map((history) => history.ownerid)
                .filter((ownerid) => ownerid != null)
        )];

        const owners = await Owner(req.db)
            .find({ ownerid: { $in: ownerIds } })
            .select("ownerid email profileimage status")
            .lean();

        const ownerDetailsByOwnerId = owners.reduce((map, owner) => {
            map[owner.ownerid] = {
                owneremail: owner.email || "",
                ownerimage: owner.profileimage || "",
                ownerstatus: owner.status,
            };
            return map;
        }, {});

        // Filter: Keep all paid subscriptions for the fiscal year; for free/limited plans, only keep if subscription is active and owner account is active
        const validSubscriptions = allSubscriptionHistory.filter((history) => {
            const isFree = /^(free|limited)$/i.test(history.plantype);
            if (!isFree) {
                return true;
            }
            const ownerDetails = ownerDetailsByOwnerId[history.ownerid];
            const isOwnerActive = ownerDetails && ownerDetails.ownerstatus === true;
            const isSubscriptionActive = String(history.status || "").toLowerCase() === "active";
            return isOwnerActive && isSubscriptionActive;
        });

        if (!validSubscriptions || validSubscriptions.length === 0) {
            return res.status(200).json({
                subscriptionHistory: [],
                currency: formatCurrencyResponse(currencyDetails)
            });
        }

        const now = moment();
        const formattedSubscriptionHistory = validSubscriptions.map((history) => {
            const historyObj = history.toObject();
            const ownerDetails = ownerDetailsByOwnerId[history.ownerid] || {
                owneremail: "",
                ownerimage: "",
                ownerstatus: false,
            };

            let daysRemaining = null;
            let isExpiringSoon = false;

            if (historyObj.expiredAt && String(historyObj.status || "").toLowerCase() === "active") {
                const expiryMoment = moment(historyObj.expiredAt);
                const diffMs = expiryMoment.valueOf() - now.valueOf();
                const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                daysRemaining = diffDays;
                if (diffDays > 0 && diffDays <= 7) {
                    isExpiringSoon = true;
                }
            }

            return {
                ...formatSubscriptionDates(historyObj, adminDateFormat, adminTimezone),
                owneremail: ownerDetails.owneremail,
                ownerimage: ownerDetails.ownerimage,
                ownerstatus: ownerDetails.ownerstatus,
                daysRemaining,
                isExpiringSoon,
            };
        });

        let records = formattedSubscriptionHistory;
        const hasPaginationParam = (req.query.page !== undefined || req.query.limit !== undefined) && req.query.all !== "true";

        // Compute overall KPI counts before query filters
        let totalActive = 0;
        let totalPaid = 0;
        let totalFree = 0;
        let totalExpiringSoon = 0;

        formattedSubscriptionHistory.forEach((item) => {
            const isActive = String(item.status || '').toLowerCase() === 'active';
            const isFree = /^(free|limited)$/i.test(item.plantype || '');
            if (isActive) totalActive += 1;
            if (!isFree) totalPaid += 1;
            if (isFree && isActive) totalFree += 1;
            if (item.isExpiringSoon) totalExpiringSoon += 1;
        });

        const kpiCounts = { totalActive, totalPaid, totalFree, totalExpiringSoon };
        const currentPlan = formattedSubscriptionHistory.find(sub => String(sub.status || '').toLowerCase() === 'active') || null;

        if (req.query.filterType) {
            const ft = String(req.query.filterType).toLowerCase();
            if (ft === 'paid') {
                records = records.filter((r) => !/^(free|limited)$/i.test(r.plantype || ''));
            } else if (ft === 'free') {
                records = records.filter((r) => /^(free|limited)$/i.test(r.plantype || ''));
            } else if (ft === 'expiring') {
                records = records.filter((r) => r.isExpiringSoon === true);
            }
        }

        if (req.query.search) {
            const s = String(req.query.search).trim().toLowerCase();
            if (s) {
                records = records.filter((r) =>
                    (r.ownername || '').toLowerCase().includes(s) ||
                    (r.owneremail || '').toLowerCase().includes(s) ||
                    (r.planname || '').toLowerCase().includes(s) ||
                    (r.plantype || '').toLowerCase().includes(s) ||
                    (r.status || '').toLowerCase().includes(s)
                );
            }
        }

        if (req.query.status && req.query.status !== 'all') {
            const statusFilter = String(req.query.status).toLowerCase();
            records = records.filter((r) => String(r.status || '').toLowerCase() === statusFilter);
        }

        if (req.query.sortBy) {
            const field = req.query.sortBy;
            const order = req.query.order === 'asc' ? 1 : -1;
            records = [...records].sort((a, b) => {
                const valA = a[field] ?? '';
                const valB = b[field] ?? '';
                if (valA < valB) return -1 * order;
                if (valA > valB) return 1 * order;
                return 0;
            });
        }

        const totalRecords = records.length;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.max(1, parseInt(req.query.limit, 10) || 10);
        const totalPages = Math.ceil(totalRecords / limit) || 1;
        const paginatedRecords = hasPaginationParam ? records.slice((page - 1) * limit, page * limit) : records;

        const response = {
            subscriptionHistory: paginatedRecords,
            currentPlan,
            totalRecords: hasPaginationParam ? totalRecords : undefined,
            totalPages: hasPaginationParam ? totalPages : undefined,
            currentPage: hasPaginationParam ? page : undefined,
            pageSize: hasPaginationParam ? limit : undefined,
            kpiCounts,
            currency: formatCurrencyResponse(currencyDetails)
        };

        return res.status(200).json(response);
    } catch (error) {
        console.log("Error fetching all subscription history:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_owner_subscription_history = async (req, res) => {
    try {
        const { ownerId } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });

        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        const CurrencyModel = Currency(req.db);
        let currencyDetails = null;

        if (miscSetting?.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateFormat = miscSetting?.dateFormat ? miscSetting.dateFormat : "DD/MM/YYYY";

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const subscriptionHistory = await SubscriptionHistoryModel.find({ ownerid: owner.ownerid }).sort({ createdAt: -1 });

        if (!subscriptionHistory || subscriptionHistory.length === 0) {
            return res.status(200).json({
                subscriptionHistory: [],
                currency: formatCurrencyResponse(currencyDetails)
            });
        }

        const formattedSubscriptionHistory = subscriptionHistory.map(history => {
            const historyObj = history.toObject();
            return formatSubscriptionDates(historyObj, adminDateFormat, adminTimezone);
        });

        let records = formattedSubscriptionHistory;
        const hasPaginationParam = (req.query.page !== undefined || req.query.limit !== undefined) && req.query.all !== "true";

        // Compute overall KPI counts before query filters
        let totalActive = 0;
        let totalPaid = 0;
        let totalFree = 0;
        let totalExpiringSoon = 0;

        formattedSubscriptionHistory.forEach((item) => {
            const isActive = String(item.status || '').toLowerCase() === 'active';
            const isFree = /^(free|limited)$/i.test(item.plantype || '');
            if (isActive) totalActive += 1;
            if (!isFree) totalPaid += 1;
            if (isFree && isActive) totalFree += 1;
            if (item.isExpiringSoon) totalExpiringSoon += 1;
        });

        const kpiCounts = { totalActive, totalPaid, totalFree, totalExpiringSoon };
        const currentPlan = formattedSubscriptionHistory.find(sub => String(sub.status || '').toLowerCase() === 'active') || null;

        if (req.query.filterType) {
            const ft = String(req.query.filterType).toLowerCase();
            if (ft === 'paid') {
                records = records.filter((r) => !/^(free|limited)$/i.test(r.plantype || ''));
            } else if (ft === 'free') {
                records = records.filter((r) => /^(free|limited)$/i.test(r.plantype || ''));
            } else if (ft === 'expiring') {
                records = records.filter((r) => r.isExpiringSoon === true);
            }
        }

        if (req.query.search) {
            const s = String(req.query.search).trim().toLowerCase();
            if (s) {
                records = records.filter((r) =>
                    (r.ownername || '').toLowerCase().includes(s) ||
                    (r.owneremail || '').toLowerCase().includes(s) ||
                    (r.planname || '').toLowerCase().includes(s) ||
                    (r.plantype || '').toLowerCase().includes(s) ||
                    (r.status || '').toLowerCase().includes(s)
                );
            }
        }

        if (req.query.status && req.query.status !== 'all') {
            const statusFilter = String(req.query.status).toLowerCase();
            records = records.filter((r) => String(r.status || '').toLowerCase() === statusFilter);
        }

        if (req.query.sortBy) {
            const field = req.query.sortBy;
            const order = req.query.order === 'asc' ? 1 : -1;
            records = [...records].sort((a, b) => {
                const valA = a[field] ?? '';
                const valB = b[field] ?? '';
                if (valA < valB) return -1 * order;
                if (valA > valB) return 1 * order;
                return 0;
            });
        }

        const totalRecords = records.length;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.max(1, parseInt(req.query.limit, 10) || 10);
        const totalPages = Math.ceil(totalRecords / limit) || 1;
        const paginatedRecords = hasPaginationParam ? records.slice((page - 1) * limit, page * limit) : records;

        const response = {
            subscriptionHistory: paginatedRecords,
            currentPlan,
            totalRecords: hasPaginationParam ? totalRecords : undefined,
            totalPages: hasPaginationParam ? totalPages : undefined,
            currentPage: hasPaginationParam ? page : undefined,
            pageSize: hasPaginationParam ? limit : undefined,
            kpiCounts,
            currency: formatCurrencyResponse(currencyDetails)
        };

        return res.status(200).json(response);
    } catch (error) {
        console.log("Error fetching subscription history:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_subscription_history = async (req, res) => {
    try {
        const ownerId = req.params.ownerId || req.body.ownerId;
        const {
            planId,
            startdate,
            coupondiscountamount,
            couponid,
            couponcode,
            referralpointused,
            referraldiscountamount,
            paymentmethodname,
            transactionid,
            addons,
            addonids,
            addonIds,
            isFreePlan,
            plantype: customPlanType,
            planname: customPlanName,
            duration: customDuration,
            durationvalue: customDurationValue,
            planaccess: customPlanAccess,
            planlimits: customPlanLimits,
            modules: customModules,
        } = req.body;

        if (!ownerId) return res.status(400).json({ message: "ownerId is required" });

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);

        // Prevent duplicate subscription processing for the same payment transaction
        const effectiveTxnId = transactionid || req.body.razorpay_payment_id;
        if (effectiveTxnId && effectiveTxnId !== "Cash" && effectiveTxnId !== "undefined") {
            const existingWithSameTxn = await SubscriptionHistoryModel.findOne({ transactionid: effectiveTxnId });
            if (existingWithSameTxn) {
                console.log(`[Subscription] Subscription already created for transaction ${effectiveTxnId}. Skipping duplicate creation.`);
                return res.status(200).json({
                    message: "Subscription already processed for this transaction",
                    subscription: existingWithSameTxn,
                });
            }
        }

        const isAdminActor = String(req.userType || "") === "Admin";
        const isGatewayVerified = Boolean(req._verifiedSubscriptionGateway);

        const isFree = Boolean(
            isFreePlan ||
            (customPlanType && String(customPlanType).toLowerCase() === "free") ||
            planId === "free"
        );

        const PlanModel = Plan(req.db);
        let plan = null;

        if (isFree) {
            let existingFreePlan = null;
            if (planId && planId !== "free" && mongoose.Types.ObjectId.isValid(planId)) {
                existingFreePlan = await PlanModel.findOne({ _id: planId });
            }
            if (!existingFreePlan) {
                existingFreePlan = await PlanModel.findOne({ plantype: { $regex: /^free$/i } });
            }

            if (!isAdminActor) {
                if (!existingFreePlan || existingFreePlan.status === false) {
                    return res.status(404).json({ message: "Free plan is not available." });
                }
                plan = existingFreePlan;
            } else {
                let freePlanId = existingFreePlan?.planid;
                if (!freePlanId) {
                    freePlanId = await getNextSequence(req.db, "planid", {
                        seedModel: PlanModel,
                        seedField: "planid",
                    });
                }

                const rawLimits = customPlanLimits || req.body.planLimits;
                const formattedLimits = Array.isArray(rawLimits)
                    ? rawLimits
                        .filter(l => l && l.page && l.limit !== undefined && l.limit !== "")
                        .map(l => ({ page: String(l.page), limit: String(l.limit) }))
                    : (existingFreePlan?.planlimits || []);

                const determinedPlanAccess = String(customPlanAccess || (formattedLimits.length > 0 ? "limited" : "unlimited")).toLowerCase();

                plan = {
                    _id: existingFreePlan?._id || new mongoose.Types.ObjectId(),
                    planid: freePlanId,
                    planname: customPlanName || "Free plan",
                    plantype: "free",
                    planaccess: determinedPlanAccess,
                    duration: customDuration || existingFreePlan?.duration || "day",
                    durationvalue: Number(customDurationValue) || existingFreePlan?.durationvalue || 1,
                    price: 0,
                    isdiscount: false,
                    discounttype: "",
                    discount: 0,
                    planlimits: determinedPlanAccess === "limited" ? formattedLimits : [],
                    modules: customModules || existingFreePlan?.modules || {},
                    taxes: [],
                    status: true,
                };

                if (!existingFreePlan) {
                    try {
                        const newDbFreePlan = new PlanModel({
                            planid: freePlanId,
                            planname: "Free plan",
                            plantype: "free",
                            planaccess: determinedPlanAccess,
                            duration: plan.duration,
                            durationvalue: plan.durationvalue,
                            price: 0,
                            isdiscount: false,
                            discounttype: null,
                            discount: null,
                            planlimits: formattedLimits,
                            taxes: [],
                            ismostpopular: false,
                            modules: plan.modules,
                            sortorder: 0,
                            status: true,
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                        });
                        await newDbFreePlan.save();
                        plan._id = newDbFreePlan._id;
                    } catch (saveErr) {
                        console.log("Could not auto-persist free plan in catalog, continuing with subscription history:", saveErr);
                    }
                }
            }
        } else {
            if (!planId) return res.status(400).json({ message: "planId is required" });
            plan = await PlanModel.findOne({ _id: planId });
            if (!plan) return res.status(404).json({ message: "Plan not found" });
            if (!isAdminActor && plan.status === false) {
                return res.status(400).json({ message: "Selected plan is inactive." });
            }
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const addonsList = await resolveAddonsWithQuantities(req.db, addons, addonids || addonIds);

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();

        if (!miscSetting) return res.status(404).json({ message: "Misc setting not found" });

        const CurrencyModel = Currency(req.db);
        let currencyDetails = null;
        if (miscSetting.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const timeZone = miscSetting.timeZone;

        const purchaseMoment = startdate ? moment.tz(startdate, timeZone) : moment.tz(timeZone);
        const timezoneAbbr = purchaseMoment.format('z');
        const purchasedAt = purchaseMoment.format();

        const duration = (plan.duration || "day").toLowerCase();
        const durationValue = Number(plan.durationvalue) || 1;

        let expiredDate = purchaseMoment.clone();

        if (duration === "month" || duration === "months") {
            expiredDate = expiredDate.add(durationValue, 'months');
        } else if (duration === "year" || duration === "years") {
            expiredDate = expiredDate.add(durationValue, 'years');
        } else if (duration === "week" || duration === "weeks") {
            expiredDate = expiredDate.add(durationValue, 'weeks');
        } else if (duration === "day" || duration === "days") {
            expiredDate = expiredDate.add(durationValue, 'days');
        } else {
            expiredDate = expiredDate.add(durationValue, 'days');
        }

        const expiredAt = expiredDate.format();

        let usageCounts = {};
        if (plan.planaccess && plan.planaccess.toLowerCase() === "limited") {
            const effectiveLimitMap = new Map();
            if (Array.isArray(plan.planlimits)) {
                plan.planlimits.forEach(limit => {
                    const pageKey = limit.page ? limit.page.toLowerCase() : null;
                    if (!pageKey) return;
                    const rawLimit = typeof limit.limit === 'string' ? limit.limit.trim().toLowerCase() : limit.limit;
                    const isUnlimitedLimit = rawLimit === 'unlimited' || rawLimit === '-1' || Number(limit.limit) === -1;
                    effectiveLimitMap.set(pageKey, {
                        page: limit.page,
                        limit: isUnlimitedLimit ? -1 : (typeof limit.limit === 'string' ? parseInt(limit.limit, 10) || 0 : Number(limit.limit) || 0)
                    });
                });
            }

            for (const addon of addonsList) {
                if (addon.addontype === "limit" && addon.pagename && addon.pagelimit) {
                    const pageKey = addon.pagename.toLowerCase();
                    const extraQty = Math.max(Number(addon.quantity) || 1, 1);
                    const totalExtraLimit = Number(addon.pagelimit) * extraQty;
                    if (effectiveLimitMap.has(pageKey)) {
                        const existing = effectiveLimitMap.get(pageKey);
                        if (existing.limit !== -1) {
                            existing.limit += totalExtraLimit;
                        }
                    } else {
                        effectiveLimitMap.set(pageKey, {
                            page: addon.pagename,
                            limit: totalExtraLimit
                        });
                    }
                }
            }

            const planlimitsForEnforcement = Array.from(effectiveLimitMap.values()).filter(l => l.limit > 0);

            if (owner.dbName && planlimitsForEnforcement.length > 0) {
                try {
                    await enforce_owner_plan_limits(owner, planlimitsForEnforcement, req.db);
                } catch (limitError) {
                    console.log("Error enforcing plan limits before subscription creation:", limitError);
                    return res.status(500).json({ message: "Server error" });
                }
            }

            if (owner.dbName && plan.planlimits && plan.planlimits.length > 0) {
                try {
                    const ownerDbConnection = await getDatabaseConnection(owner.dbName);

                    const uniquePageTypes = [...new Set(plan.planlimits.map(l => l.page ? l.page.toLowerCase() : null).filter(Boolean))];

                    const BusinessModel = ownerDbConnection.model("Business", Business);
                    const BranchModel = ownerDbConnection.model("Branches", Branch);
                    const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

                    for (const pageType of uniquePageTypes) {
                        let activeCount = 0;
                        switch (pageType) {
                            case "business":
                                activeCount = await BusinessModel.countDocuments({ ownerid: owner.ownerid, status: true });
                                break;
                            case "branch":
                                activeCount = await BranchModel.countDocuments({ ownerid: owner.ownerid, status: true });
                                break;
                            case "membership_tiers":
                                activeCount = await MembershipPlanModel.countDocuments({ ownerid: owner.ownerid, status: true });
                                break;
                            case "memberships":
                                activeCount = await CustomerMembershipModel.countDocuments({ ownerid: owner.ownerid, status: "active" });
                                break;
                        }
                        usageCounts[pageType] = activeCount.toString();
                    }
                } catch (usageError) {
                    console.log("Error getting usage counts for subscription:", usageError);
                    return res.status(500).json({ message: "Server error" });
                }
            }
        }

        const planlimitsMap = new Map();
        if (Array.isArray(plan.planlimits)) {
            plan.planlimits.forEach(limit => {
                const pageKey = limit.page ? limit.page.toLowerCase() : "";
                const usageLimit = pageKey && usageCounts[pageKey] ? usageCounts[pageKey] : "0";
                planlimitsMap.set(pageKey, {
                    page: limit.page,
                    limit: typeof limit.limit === 'string' ? limit.limit : limit.limit.toString(),
                    usagelimits: usageLimit
                });
            });
        }

        const addonsData = [];
        for (const addon of addonsList) {
            const extraQty = Math.max(Number(addon.quantity) || 1, 1);
            addonsData.push({
                addonid: addon.addonid,
                addonname: addon.addonname,
                addontype: addon.addontype,
                pagename: addon.pagename,
                pagelimit: addon.pagelimit,
                modules: addon.modules || {},
                duration: addon.duration,
                durationvalue: addon.durationvalue,
                price: addon.price,
                quantity: extraQty,
            });

            if (addon.addontype === "limit" && addon.pagename && addon.pagelimit) {
                const pageKey = addon.pagename.toLowerCase();
                const totalExtraLimit = Number(addon.pagelimit) * extraQty;
                if (planlimitsMap.has(pageKey)) {
                    const existing = planlimitsMap.get(pageKey);
                    if (existing.limit && existing.limit.toLowerCase() !== "unlimited") {
                        const currentNum = parseInt(existing.limit, 10) || 0;
                        existing.limit = String(currentNum + totalExtraLimit);
                    }
                } else {
                    planlimitsMap.set(pageKey, {
                        page: addon.pagename,
                        limit: String(totalExtraLimit),
                        usagelimits: pageKey && usageCounts[pageKey] ? usageCounts[pageKey] : "0"
                    });
                }
            }
        }

        const finalPlanlimits = Array.from(planlimitsMap.values());

        const mergedModules = { ...(plan.modules || {}) };
        for (const addon of addonsList) {
            if (addon.addontype === "module" && addon.modules) {
                Object.keys(addon.modules).forEach(modKey => {
                    if (addon.modules[modKey]) {
                        mergedModules[modKey] = true;
                    }
                });
            }
        }

        const FiscalYearModel = FiscalYearSetting(req.db);
        const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
        const fiscalyearid = activeFiscalYear ? activeFiscalYear.fiscalyearid : null;

        if (!fiscalyearid) {
            return res.status(400).json({ message: "Active fiscal year not found. Please set an active fiscal year first." });
        }

        let checkoutTotals;
        let resolvedCouponId = couponid ? Number(couponid) : undefined;
        let resolvedCouponCode = couponcode || undefined;
        let referralPointsUsed = Math.max(parseFloat(referralpointused) || 0, 0);

        if (isAdminActor && (coupondiscountamount !== undefined || referraldiscountamount !== undefined)) {
            const couponDiscountInput = parseFloat(coupondiscountamount) || 0;
            const referralDiscountInput = Math.max(parseFloat(referraldiscountamount) || 0, 0);
            checkoutTotals = calculatePlanCheckoutTotals(plan, couponDiscountInput, referralDiscountInput, addonsList);
        } else {
            const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
                adminDb: req.db,
                plan,
                addonsList,
                ownerNumericId: owner.ownerid,
                couponid,
                couponcode,
                referralpointused,
            });
            if (verifiedDiscounts.errorStatus) {
                return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
            }
            checkoutTotals = verifiedDiscounts.checkoutTotals;
            resolvedCouponId = verifiedDiscounts.resolvedCouponId;
            resolvedCouponCode = verifiedDiscounts.resolvedCouponCode;
            referralPointsUsed = verifiedDiscounts.verifiedReferralPointsUsed;
        }

        const {
            discountAmount,
            addonAmount,
            couponDiscountAmount: appliedCouponDiscount,
            referralDiscountAmount: appliedReferralDiscount,
            taxesAmount,
            totalAmount,
        } = checkoutTotals;

        if (!isAdminActor && !isGatewayVerified && Number(totalAmount || 0) > 0.009) {
            return res.status(403).json({
                message: "Paid subscriptions require verified payment gateway checkout.",
            });
        }

        const existingActiveSubscriptions = await SubscriptionHistoryModel.find({
            ownerid: owner.ownerid,
            status: "active"
        });

        if (existingActiveSubscriptions && existingActiveSubscriptions.length > 0) {
            await SubscriptionHistoryModel.updateMany(
                { ownerid: owner.ownerid, status: "active" },
                { status: "cancelled" }
            );
        }

        const invoicenumber = await generateInvoiceNumber(
            SubscriptionHistoryModel,
            fiscalyearid,
            purchaseMoment
        );

        const newSubscriptionHistory = new SubscriptionHistoryModel({
            planid: plan.planid,
            ownerid: owner.ownerid,
            fiscalyearid: fiscalyearid,
            invoicenumber,
            ownername: owner.ownerfirstname + " " + owner.ownerlastname,
            planname: plan.planname,
            plantype: plan.plantype,
            planaccess: plan.planaccess,
            duration: plan.duration,
            durationvalue: plan.durationvalue,
            price: plan.price,
            isdiscount: plan.isdiscount || false,
            discounttype: plan.discounttype || "",
            discount: plan.discount || 0,
            discountamount: discountAmount,
            couponid: resolvedCouponId,
            couponcode: resolvedCouponCode,
            coupondiscountamount: appliedCouponDiscount,
            referraldiscountamount: appliedReferralDiscount,
            addonamount: addonAmount || 0,
            addons: addonsData,
            planlimits: finalPlanlimits,
            modules: mergedModules,
            taxes: plan.taxes || [],
            taxesamount: taxesAmount,
            totalamount: totalAmount,
            status: "active",
            timezone: timezoneAbbr,
            purchasedAt: purchasedAt,
            expiredAt: expiredAt,
            paymentmethod: (!isAdminActor && !isGatewayVerified && Number(totalAmount || 0) <= 0.009)
                ? (Number(appliedReferralDiscount || 0) > 0 || Number(appliedCouponDiscount || 0) > 0 ? "Discount/Referral" : "Free")
                : (paymentmethodname || "Cash"),
            transactionid: transactionid || req.body.razorpay_payment_id,
            createdAt: new Date().toISOString()
        });

        await newSubscriptionHistory.save();

        if (resolvedCouponId || resolvedCouponCode) {
            try {
                await processCouponUsage(req.db, resolvedCouponId, resolvedCouponCode);
            } catch (couponUsageError) {
                console.log("Error processing coupon usage on subscription purchase:", couponUsageError);
            }
        }

        if (referralPointsUsed > 0) {
            try {
                await redeemReferralPointsOnSubscription(req.db, owner.ownerid, referralPointsUsed);
            } catch (redeemError) {
                console.log("Error redeeming referral points on subscription:", redeemError);
            }
        }

        try {
            await creditReferralOnSubscription(req.db, owner.ownerid);
        } catch (referralCreditError) {
            console.log("Error crediting referrer on owner subscription:", referralCreditError);
        }

        if (owner.dbName && (!mergedModules.tablereservation)) {
            try {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
                await BranchSettingModel.updateMany(
                    { ownerid: owner.ownerid },
                    { tablereservation: false }
                );
            } catch (branchSettingError) {
                console.log("Error updating branch setting table reservation status:", branchSettingError);
            }
        }

        // Dispatch subscription confirmation email to the owner's login email
        try {
            const ownerEmail = owner.email || owner.owneremail;
            const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Restaurant Owner";
            const currencySymbol = currencyDetails?.currencysymbol || "$";
            const formattedTotalAmount = `${currencySymbol}${Number(totalAmount).toFixed(2)}`;
            const planDurationFormatted = formatPlanDuration(plan.duration, plan.durationvalue);
            const dateFormatToUse = miscSetting?.dateFormat || "DD/MM/YYYY";
            const expiryDateFormatted = expiredDate.format(dateFormatToUse);
            const purchaseDateFormatted = purchaseMoment.format(dateFormatToUse);

            await sendSubscriptionConfirmationEmail({
                ownerEmail,
                ownerName: ownerFullName,
                planName: plan.planname,
                duration: planDurationFormatted,
                expiryDate: expiredAt,
                expiryDateFormatted,
                purchaseDateFormatted,
                totalAmount,
                formattedTotalAmount,
                currencySymbol,
                invoiceNumber: invoicenumber,
                paymentMethod: paymentmethodname || "Cash",
                transactionId: newSubscriptionHistory.transactionid,
                subdomain: owner.subdomain,
                workspaceUrl: `https://${owner.subdomain}.${process.env.DOMAIN_NAME}`,
            });
        } catch (emailErr) {
            console.error("Error dispatching subscription confirmation email:", emailErr);
        }

        // Dispatch Web Push Notifications via Firebase Cloud Messaging (FCM)
        try {
            const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Restaurant Owner";
            const ownerEmail = owner.email || owner.owneremail;
            const currencySymbol = currencyDetails?.currencysymbol || "$";
            const planDurationFormatted = formatPlanDuration(plan.duration, plan.durationvalue);
            const dateFormatToUse = miscSetting?.dateFormat || "DD/MM/YYYY";
            const expiryDateFormatted = expiredDate.format(dateFormatToUse);

            // 1. Send Web Push to the Owner
            notifyOwnerOnSubscription(owner, {
                planName: plan.planname,
                duration: planDurationFormatted,
                expiryDate: expiryDateFormatted,
                amount: totalAmount,
                currencySymbol,
            }).catch((fcmOwnerErr) => {
                console.error("[FCM] Async error sending push to owner:", fcmOwnerErr.message || fcmOwnerErr);
            });

            // 2. Send Web Push to Super Admins
            notifySuperAdminsOnSubscription(req.db, {
                ownerName: ownerFullName,
                ownerEmail,
                planName: plan.planname,
                amount: totalAmount,
                currencySymbol,
                invoiceNumber: invoicenumber,
            }).catch((fcmAdminErr) => {
                console.error("[FCM] Async error sending push to super admins:", fcmAdminErr.message || fcmAdminErr);
            });
        } catch (fcmDispatchError) {
            console.error("[FCM] Error initiating subscription web push notifications:", fcmDispatchError);
        }

        // Dispatch WhatsApp Notification to Owner upon successful subscription purchase
        try {
            const currencySymbol = currencyDetails?.currencysymbol || "$";
            const formattedTotalAmount = `${currencySymbol}${Number(totalAmount).toFixed(2)}`;
            const planDurationFormatted = formatPlanDuration(plan.duration, plan.durationvalue);
            const dateFormatToUse = miscSetting?.dateFormat || "DD/MM/YYYY";
            const expiryDateFormatted = expiredDate.format(dateFormatToUse);

            notifyOwnerOnWhatsAppSubscriptionPurchased({
                owner,
                plan,
                subscriptionHistory: newSubscriptionHistory,
                totalAmount,
                formattedTotalAmount,
                currencySymbol,
                duration: planDurationFormatted,
                expiryDateFormatted,
                invoiceNumber: invoicenumber,
                paymentMethod: paymentmethodname || "Cash",
            }).catch((waErr) => {
                console.error("[WhatsApp] Error sending subscription notification to owner:", waErr.message || waErr);
            });
        } catch (waDispatchError) {
            console.error("[WhatsApp] Error initiating owner subscription WhatsApp notification:", waDispatchError);
        }

        return res.status(200).json({ message: "Plan purchased successfully" });
    } catch (error) {
        console.log("Error purchasing plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_razorpay_order = async (req, res) => {
    try {
        const { ownerId, planId } = req.params;
        if (!ownerId || !planId) return res.status(400).json({ message: "ownerId and planId are required" });

        const PlanModel = Plan(req.db);
        const plan = await PlanModel.findOne({ _id: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        let currencyCode = "INR";
        if (miscSetting && miscSetting.currencyid) {
            const CurrencyModel = Currency(req.db);
            const currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
            if (currencyDetails && currencyDetails.currency) {
                currencyCode = String(currencyDetails.currency).toUpperCase();
            }
        }

        const rawAddons = req.body?.addons || req.query?.addons || [];
        const rawAddonIds = req.body?.addonids || req.body?.addonIds || req.query?.addonids || req.query?.addonIds || [];
        const addonsList = await resolveAddonsWithQuantities(req.db, rawAddons, rawAddonIds);

        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid: req.body?.couponid || req.query?.couponid,
            couponcode: req.body?.couponcode || req.query?.couponcode,
            referralpointused: req.body?.referralpointused ?? req.query?.referralpointused ?? 0,
        });
        if (verifiedDiscounts.errorStatus) {
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }

        const checkoutTotals = verifiedDiscounts.checkoutTotals;
        const totalAmount = checkoutTotals.totalAmount;
        const amountInSmallestUnit = Math.round(totalAmount * 100);
        if (amountInSmallestUnit < 1) return res.status(400).json({ message: "Invalid plan amount" });

        let keyId = null;
        let keySecret = null;
        try {
            const PaymentGatewayModel = PaymentGateway(req.db);
            const gatewayDoc = await PaymentGatewayModel.findOne();
            const isEnabled = gatewayDoc?.razorpay ? Boolean(gatewayDoc.razorpay.status) : false;
            if (!isEnabled) {
                return res.status(400).json({ message: "Razorpay payment gateway is currently disabled" });
            }
            keyId = gatewayDoc?.razorpay?.razorpay_key_id?.trim() || null;
            keySecret = decryptSecret(gatewayDoc?.razorpay?.razorpay_key_secret || "").trim() || null;
        } catch (gwErr) {
            console.log("Could not load gateway setting for Razorpay:", gwErr);
        }
        if (!keyId || !keySecret) return res.status(500).json({ message: "Razorpay credentials not configured in Payment Gateway settings" });

        const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const receipt = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const order = await instance.orders.create({
            amount: amountInSmallestUnit,
            currency: currencyCode,
            receipt,
            notes: { ownerId, planId },
        });

        return res.status(200).json({
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            key: keyId,
            key_id: keyId,
            receipt: order.receipt,
            totalamount: totalAmount,
            addonamount: checkoutTotals.addonAmount,
            coupondiscountamount: checkoutTotals.couponDiscountAmount,
            referraldiscountamount: checkoutTotals.referralDiscountAmount,
        });
    } catch (error) {
        console.log("Error creating Razorpay order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verify_razorpay_payment_and_subscribe = async (req, res) => {
    try {
        const {
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature,
            ownerId,
            planId,
            couponid,
            couponcode,
            referralpointused,
            addons,
            addonids,
            addonIds,
        } = req.body;
        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !ownerId || !planId) {
            return res.status(400).json({ message: "razorpay_order_id, razorpay_payment_id, razorpay_signature, ownerId and planId are required" });
        }

        let keyId = null;
        let keySecret = null;
        try {
            const PaymentGatewayModel = PaymentGateway(req.db);
            const gatewayDoc = await PaymentGatewayModel.findOne();
            keyId = gatewayDoc?.razorpay?.razorpay_key_id?.trim() || null;
            keySecret = decryptSecret(gatewayDoc?.razorpay?.razorpay_key_secret || "").trim() || null;
        } catch (gwErr) {
            console.log("Could not load gateway secret for Razorpay:", gwErr);
        }
        if (!keyId || !keySecret) return res.status(500).json({ message: "Razorpay credentials not configured in Payment Gateway settings" });

        const body = `${razorpay_order_id}|${razorpay_payment_id}`;
        const expectedSignature = crypto.createHmac("sha256", keySecret).update(body).digest("hex");
        const sigBuf = Buffer.from(String(razorpay_signature));
        const expBuf = Buffer.from(expectedSignature);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return res.status(400).json({ message: "Payment verification failed" });
        }

        const [plan, owner] = await Promise.all([
            Plan(req.db).findOne({ _id: planId }),
            Owner(req.db).findOne({ _id: ownerId }),
        ]);
        if (!plan) return res.status(404).json({ message: "Plan not found" });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const addonsList = await resolveAddonsWithQuantities(req.db, addons || [], addonids || addonIds || []);
        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid,
            couponcode,
            referralpointused,
        });
        if (verifiedDiscounts.errorStatus) {
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }

        const currencyCode = await resolveAdminBillingCurrency(req.db);
        const { toMinorUnits } = require("../../../utils/paymentGatewayService");
        const expectedMinor = toMinorUnits(verifiedDiscounts.checkoutTotals.totalAmount, currencyCode);

        const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
        let payment = await instance.payments.fetch(razorpay_payment_id);
        if (!payment || !["captured", "authorized"].includes(payment.status)) {
            return res.status(400).json({ message: "Razorpay payment is not captured" });
        }
        if (payment.order_id && String(payment.order_id) !== String(razorpay_order_id)) {
            return res.status(400).json({ message: "Razorpay payment order mismatch" });
        }
        if (String(payment.currency || "").toUpperCase() !== currencyCode) {
            return res.status(400).json({ message: "Razorpay payment currency mismatch" });
        }
        if (Math.abs(Number(payment.amount) - expectedMinor) > 2) {
            return res.status(400).json({ message: "Razorpay payment amount does not match selected plan total" });
        }
        if (payment.status === "authorized") {
            const captured = await instance.payments.capture(razorpay_payment_id, Number(payment.amount), currencyCode);
            if (!captured || captured.status !== "captured") {
                return res.status(400).json({ message: "Razorpay payment capture failed" });
            }
            payment = captured;
        }

        req._verifiedSubscriptionGateway = true;
        req.params = { ownerId };
        req.body = {
            planId,
            paymentmethodname: "Razorpay",
            transactionid: razorpay_payment_id,
            razorpay_payment_id,
            razorpay_order_id,
            coupondiscountamount: verifiedDiscounts.checkoutTotals.couponDiscountAmount,
            couponid: verifiedDiscounts.resolvedCouponId,
            couponcode: verifiedDiscounts.resolvedCouponCode,
            referralpointused: verifiedDiscounts.verifiedReferralPointsUsed,
            referraldiscountamount: verifiedDiscounts.checkoutTotals.referralDiscountAmount,
            addons: addons || [],
            addonids: addonids || addonIds || [],
        };
        return add_subscription_history(req, res);
    } catch (error) {
        console.log("Error verifying Razorpay payment:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_active_payment_gateways = async (req, res) => {
    try {
        const PaymentGatewayModel = PaymentGateway(req.db);
        const doc = await PaymentGatewayModel.findOne();

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        let currencyCode = "INR";
        let paypalCurrencyCode = "USD";
        if (miscSetting && miscSetting.currencyid) {
            const CurrencyModel = Currency(req.db);
            const currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
            if (currencyDetails && currencyDetails.currency) {
                currencyCode = String(currencyDetails.currency).toUpperCase();
                const paypalSupported = new Set([
                    "AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS",
                    "JPY", "MYR", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD",
                    "SEK", "CHF", "THB", "USD"
                ]);
                paypalCurrencyCode = paypalSupported.has(currencyCode) ? currencyCode : "USD";
            }
        }

        const gateways = [];

        // Check Razorpay
        const razorpayKeyId = doc?.razorpay?.razorpay_key_id?.trim() || "";
        const razorpayStatus = doc?.razorpay ? Boolean(doc.razorpay.status) : false;
        if (razorpayStatus && razorpayKeyId) {
            gateways.push({
                id: "razorpay",
                name: "Razorpay",
                key_id: razorpayKeyId,
                mode: doc?.razorpay?.razorpay_mode || "sandbox",
                currency: currencyCode,
                status: true,
            });
        }

        // Check PayPal
        const paypalClientId = doc?.paypal?.paypal_client_id;
        const paypalStatus = doc?.paypal ? Boolean(doc.paypal.status) : false;
        if (paypalStatus && paypalClientId) {
            gateways.push({
                id: "paypal",
                name: "PayPal",
                client_id: paypalClientId,
                mode: doc?.paypal?.paypal_mode || "sandbox",
                currency: paypalCurrencyCode,
                status: true,
            });
        }

        // Check Stripe
        const rawStripePub = doc?.stripe?.stripe_publishable_key || process.env.STRIPE_PUBLISHABLE_KEY || "";
        const rawStripeSec = decryptSecret(doc?.stripe?.stripe_secret_key || "") || process.env.STRIPE_SECRET_KEY || "";
        let stripePublishableKey = rawStripePub;
        let stripeSecretKey = rawStripeSec;
        if (rawStripePub.startsWith("sk_") && rawStripeSec.startsWith("pk_")) {
            stripePublishableKey = rawStripeSec;
            stripeSecretKey = rawStripePub;
        }
        const stripeStatus = doc?.stripe ? Boolean(doc.stripe.status) : false;
        if (stripeStatus && (stripePublishableKey || stripeSecretKey)) {
            gateways.push({
                id: "stripe",
                name: "Stripe",
                publishable_key: stripePublishableKey,
                mode: doc?.stripe?.stripe_mode || "sandbox",
                currency: currencyCode,
                status: true,
            });
        }

        return res.status(200).json({
            gateways,
            currency: currencyCode,
            paypalCurrency: paypalCurrencyCode,
            razorpay: doc?.razorpay ? {
                key_id: razorpayKeyId,
                mode: doc.razorpay.razorpay_mode || "sandbox",
                currency: currencyCode,
                status: razorpayStatus,
            } : null,
            paypal: doc?.paypal ? {
                client_id: paypalClientId,
                mode: doc.paypal.paypal_mode || "sandbox",
                currency: paypalCurrencyCode,
                status: paypalStatus,
            } : null,
            stripe: doc?.stripe ? {
                publishable_key: stripePublishableKey,
                mode: doc.stripe.stripe_mode || "sandbox",
                currency: currencyCode,
                status: stripeStatus,
            } : null,
        });
    } catch (error) {
        console.log("Error getting active payment gateways:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getPaypalAccessToken = async (clientId, secretKey, mode) => {
    const baseUrl = mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
    const auth = Buffer.from(`${clientId}:${secretKey}`).toString("base64");
    const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
        method: "POST",
        headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) {
        throw new Error(data.error_description || data.message || "Failed to authenticate with PayPal");
    }
    return { accessToken: data.access_token, baseUrl };
};

const create_paypal_order = async (req, res) => {
    try {
        const { ownerId, planId } = req.params;
        if (!ownerId || !planId) return res.status(400).json({ message: "ownerId and planId are required" });

        const PlanModel = Plan(req.db);
        const plan = await PlanModel.findOne({ _id: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const PaymentGatewayModel = PaymentGateway(req.db);
        const gatewayDoc = await PaymentGatewayModel.findOne();
        const paypalClientId = gatewayDoc?.paypal?.paypal_client_id;
        const paypalSecretKey = decryptSecret(gatewayDoc?.paypal?.paypal_secret_key || "");
        const paypalMode = gatewayDoc?.paypal?.paypal_mode || "sandbox";

        if (!paypalClientId || !paypalSecretKey) {
            return res.status(500).json({ message: "PayPal credentials not configured" });
        }

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        let currencyCode = "USD";
        if (miscSetting && miscSetting.currencyid) {
            const CurrencyModel = Currency(req.db);
            const currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
            if (currencyDetails && currencyDetails.currency) {
                const cur = String(currencyDetails.currency).toUpperCase();
                const paypalSupported = new Set([
                    "AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS",
                    "JPY", "MYR", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD",
                    "SEK", "CHF", "THB", "USD"
                ]);
                if (paypalSupported.has(cur)) {
                    currencyCode = cur;
                }
            }
        }

        const rawAddons = req.body?.addons || req.query?.addons || [];
        const rawAddonIds = req.body?.addonids || req.body?.addonIds || req.query?.addonids || req.query?.addonIds || [];
        const addonsList = await resolveAddonsWithQuantities(req.db, rawAddons, rawAddonIds);

        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid: req.body?.couponid || req.query?.couponid,
            couponcode: req.body?.couponcode || req.query?.couponcode,
            referralpointused: req.body?.referralpointused ?? req.query?.referralpointused ?? 0,
        });
        if (verifiedDiscounts.errorStatus) {
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }

        const checkoutTotals = verifiedDiscounts.checkoutTotals;
        const totalAmount = checkoutTotals.totalAmount;
        if (totalAmount < 0.01) return res.status(400).json({ message: "Invalid plan amount" });

        const { accessToken, baseUrl } = await getPaypalAccessToken(paypalClientId, paypalSecretKey, paypalMode);

        const orderPayload = {
            intent: "CAPTURE",
            purchase_units: [
                {
                    reference_id: `sub_${ownerId}_${planId}`.slice(0, 127),
                    description: (plan.planname ? `Subscription: ${plan.planname}` : "Subscription Plan").slice(0, 127),
                    amount: {
                        currency_code: currencyCode,
                        value: Number(totalAmount).toFixed(2),
                    },
                },
            ],
            application_context: {
                brand_name: "SavoryOps",
                landing_page: "NO_PREFERENCE",
                user_action: "PAY_NOW",
            },
        };

        const createRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(orderPayload),
        });

        const orderData = await createRes.json();
        if (!createRes.ok || !orderData.id) {
            console.error("PayPal create order failed:", orderData);
            return res.status(400).json({ message: orderData.message || "Failed to create PayPal order" });
        }

        const approveLink = orderData.links?.find((l) => l.rel === "approve")?.href;

        return res.status(200).json({
            orderId: orderData.id,
            approvalUrl: approveLink,
            currency: currencyCode,
            amount: Number(totalAmount).toFixed(2),
            clientId: paypalClientId,
            mode: paypalMode,
            addonamount: checkoutTotals.addonAmount,
            coupondiscountamount: checkoutTotals.couponDiscountAmount,
            referraldiscountamount: checkoutTotals.referralDiscountAmount,
        });
    } catch (error) {
        console.log("Error creating PayPal order:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error creating PayPal order"));
    }
};

const verify_paypal_payment_and_subscribe = async (req, res) => {
    try {
        const {
            orderId,
            paypal_order_id,
            ownerId,
            planId,
            couponid,
            couponcode,
            referralpointused,
            addons,
            addonids,
            addonIds,
        } = req.body;

        const effectiveOrderId = orderId || paypal_order_id;
        if (!effectiveOrderId || !ownerId || !planId) {
            return res.status(400).json({ message: "orderId, ownerId and planId are required" });
        }

        const [plan, owner] = await Promise.all([
            Plan(req.db).findOne({ _id: planId }),
            Owner(req.db).findOne({ _id: ownerId }),
        ]);
        if (!plan) return res.status(404).json({ message: "Plan not found" });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const addonsList = await resolveAddonsWithQuantities(req.db, addons || [], addonids || addonIds || []);
        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid,
            couponcode,
            referralpointused,
        });
        if (verifiedDiscounts.errorStatus) {
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }
        const expectedCurrency = await resolveAdminBillingCurrency(req.db, { paypalCompatible: true });
        const { toMinorUnits } = require("../../../utils/paymentGatewayService");
        const expectedMinor = toMinorUnits(verifiedDiscounts.checkoutTotals.totalAmount, expectedCurrency);

        const PaymentGatewayModel = PaymentGateway(req.db);
        const gatewayDoc = await PaymentGatewayModel.findOne();
        const paypalClientId = gatewayDoc?.paypal?.paypal_client_id;
        const paypalSecretKey = decryptSecret(gatewayDoc?.paypal?.paypal_secret_key || "");
        const paypalMode = gatewayDoc?.paypal?.paypal_mode || "sandbox";

        if (!paypalClientId || !paypalSecretKey) {
            return res.status(500).json({ message: "PayPal credentials not configured" });
        }

        const { accessToken, baseUrl } = await getPaypalAccessToken(paypalClientId, paypalSecretKey, paypalMode);

        const captureRes = await fetch(`${baseUrl}/v2/checkout/orders/${effectiveOrderId}/capture`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
        });

        let orderPayloadData = await captureRes.json();
        const isCompleted = orderPayloadData.status === "COMPLETED";

        if (!isCompleted) {
            const getOrderRes = await fetch(`${baseUrl}/v2/checkout/orders/${effectiveOrderId}`, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json",
                },
            });
            const getOrderData = await getOrderRes.json();
            if (getOrderData.status !== "COMPLETED") {
                console.error("PayPal capture failed:", orderPayloadData, getOrderData);
                return res.status(400).json({ message: "PayPal payment verification failed" });
            }
            orderPayloadData = getOrderData;
        }

        const captureObj = orderPayloadData.purchase_units?.[0]?.payments?.captures?.[0];
        if (!captureObj || (captureObj.status && captureObj.status !== "COMPLETED")) {
            return res.status(400).json({ message: "PayPal capture did not complete" });
        }

        const captureId = captureObj.id || effectiveOrderId;
        const capturedCurrency = String(captureObj.amount?.currency_code || "").toUpperCase();
        const capturedMinor = toMinorUnits(Number(captureObj.amount?.value || 0), capturedCurrency || expectedCurrency);
        if (capturedCurrency !== expectedCurrency || Math.abs(capturedMinor - expectedMinor) > 2) {
            return res.status(400).json({ message: "PayPal payment amount or currency does not match selected plan total" });
        }

        req._verifiedSubscriptionGateway = true;
        req.params = { ownerId };
        req.body = {
            planId,
            paymentmethodname: "PayPal",
            transactionid: captureId,
            paypal_order_id: effectiveOrderId,
            coupondiscountamount: verifiedDiscounts.checkoutTotals.couponDiscountAmount,
            couponid: verifiedDiscounts.resolvedCouponId,
            couponcode: verifiedDiscounts.resolvedCouponCode,
            referralpointused: verifiedDiscounts.verifiedReferralPointsUsed,
            referraldiscountamount: verifiedDiscounts.checkoutTotals.referralDiscountAmount,
            addons: addons || [],
            addonids: addonids || addonIds || [],
        };

        return add_subscription_history(req, res);
    } catch (error) {
        console.log("Error verifying PayPal payment:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error verifying PayPal payment"));
    }
};

const create_stripe_checkout_session = async (req, res) => {
    try {
        const { ownerId, planId } = req.params;
        if (!ownerId || !planId) return res.status(400).json({ message: "ownerId and planId are required" });

        const PlanModel = Plan(req.db);
        const plan = await PlanModel.findOne({ _id: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const PaymentGatewayModel = PaymentGateway(req.db);
        const gatewayDoc = await PaymentGatewayModel.findOne();
        const rawStripePub = gatewayDoc?.stripe?.stripe_publishable_key || process.env.STRIPE_PUBLISHABLE_KEY || "";
        const rawStripeSec = decryptSecret(gatewayDoc?.stripe?.stripe_secret_key || "") || process.env.STRIPE_SECRET_KEY || "";
        let stripePublishableKey = rawStripePub;
        let stripeSecretKey = rawStripeSec;
        if (rawStripePub.startsWith("sk_") && rawStripeSec.startsWith("pk_")) {
            stripePublishableKey = rawStripeSec;
            stripeSecretKey = rawStripePub;
        }

        if (!stripeSecretKey) {
            return res.status(500).json({ message: "Stripe credentials not configured" });
        }

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        let currencyCode = "INR";
        if (miscSetting && miscSetting.currencyid) {
            const CurrencyModel = Currency(req.db);
            const currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
            if (currencyDetails && currencyDetails.currency) {
                currencyCode = String(currencyDetails.currency).toUpperCase();
            }
        }

        const rawAddons = req.body?.addons || req.query?.addons || [];
        const rawAddonIds = req.body?.addonids || req.body?.addonIds || req.query?.addonids || req.query?.addonIds || [];
        const addonsList = await resolveAddonsWithQuantities(req.db, rawAddons, rawAddonIds);

        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid: req.body?.couponid || req.query?.couponid,
            couponcode: req.body?.couponcode || req.query?.couponcode,
            referralpointused: req.body?.referralpointused ?? req.query?.referralpointused ?? 0,
        });
        if (verifiedDiscounts.errorStatus) {
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }

        const checkoutTotals = verifiedDiscounts.checkoutTotals;
        const totalAmount = checkoutTotals.totalAmount;
        if (totalAmount < 0.01) return res.status(400).json({ message: "Invalid plan amount" });

        const unitAmount = Math.round(Number(totalAmount) * 100);

        let returnUrl = req.body?.returnUrl || req.headers.referer || req.headers.origin || "http://localhost:5173";
        returnUrl = returnUrl.split("?")[0];
        if (!returnUrl.includes(planId)) {
            returnUrl = `${returnUrl.replace(/\/$/, "")}/${planId}`;
        }

        const successUrl = `${returnUrl}?session_id={CHECKOUT_SESSION_ID}&stripe_status=success`;
        const cancelUrl = `${returnUrl}?stripe_status=cancel`;

        const params = new URLSearchParams();
        params.append("mode", "payment");
        params.append("success_url", successUrl);
        params.append("cancel_url", cancelUrl);
        params.append("client_reference_id", String(ownerId));
        if (owner.email) {
            params.append("customer_email", owner.email);
        }
        params.append("line_items[0][price_data][currency]", currencyCode.toLowerCase());
        params.append("line_items[0][price_data][unit_amount]", String(unitAmount));
        params.append("line_items[0][price_data][product_data][name]", (plan.planname ? `Subscription: ${plan.planname}` : "Subscription Plan").slice(0, 250));
        params.append("line_items[0][price_data][product_data][description]", `SavoryOps Subscription Plan (${plan.duration || "Plan"})`.slice(0, 250));
        params.append("line_items[0][quantity]", "1");

        params.append("metadata[ownerId]", String(ownerId));
        params.append("metadata[planId]", String(planId));
        if (req.body?.couponid) params.append("metadata[couponid]", String(req.body.couponid));
        if (req.body?.couponcode) params.append("metadata[couponcode]", String(req.body.couponcode));
        params.append("metadata[coupondiscountamount]", String(checkoutTotals.couponDiscountAmount));
        params.append("metadata[referralpointused]", String(req.body?.referralpointused || 0));
        params.append("metadata[referraldiscountamount]", String(checkoutTotals.referralDiscountAmount));

        const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${stripeSecretKey}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params.toString(),
        });

        const sessionData = await stripeRes.json();
        if (!stripeRes.ok || !sessionData.id) {
            console.error("Stripe create session failed:", sessionData);
            return res.status(400).json({ message: sessionData.error?.message || "Failed to create Stripe Checkout session" });
        }

        return res.status(200).json({
            sessionId: sessionData.id,
            sessionUrl: sessionData.url,
            publishableKey: stripePublishableKey,
            currency: currencyCode,
            amount: Number(totalAmount).toFixed(2),
            addonamount: checkoutTotals.addonAmount,
            coupondiscountamount: checkoutTotals.couponDiscountAmount,
            referraldiscountamount: checkoutTotals.referralDiscountAmount,
        });
    } catch (error) {
        console.log("Error creating Stripe checkout session:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error creating Stripe checkout session"));
    }
};

const activeStripeVerifications = new Set();

const verify_stripe_payment_and_subscribe = async (req, res) => {
    try {
        const {
            sessionId,
            stripe_session_id,
            ownerId,
            planId,
            couponid,
            couponcode,
            referralpointused,
            addons,
            addonids,
            addonIds,
        } = req.body;

        const effectiveSessionId = sessionId || stripe_session_id;
        if (!effectiveSessionId) {
            return res.status(400).json({ message: "sessionId is required" });
        }

        // Concurrency lock: prevent multiple requests for the same session ID
        if (activeStripeVerifications.has(effectiveSessionId)) {
            console.log(`[Stripe] Verification already in progress for session ${effectiveSessionId}. Skipping concurrent call.`);
            return res.status(200).json({ message: "Subscription verification is already in progress" });
        }
        activeStripeVerifications.add(effectiveSessionId);
        setTimeout(() => activeStripeVerifications.delete(effectiveSessionId), 60000);

        const PaymentGatewayModel = PaymentGateway(req.db);
        const gatewayDoc = await PaymentGatewayModel.findOne();
        const rawStripePub = gatewayDoc?.stripe?.stripe_publishable_key || process.env.STRIPE_PUBLISHABLE_KEY || "";
        const rawStripeSec = decryptSecret(gatewayDoc?.stripe?.stripe_secret_key || "") || process.env.STRIPE_SECRET_KEY || "";
        let stripeSecretKey = rawStripeSec;
        if (rawStripePub.startsWith("sk_") && rawStripeSec.startsWith("pk_")) {
            stripeSecretKey = rawStripePub;
        }

        if (!stripeSecretKey) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(500).json({ message: "Stripe secret key not configured" });
        }

        const stripeRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${effectiveSessionId}`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${stripeSecretKey}`,
            },
        });

        const session = await stripeRes.json();
        if (!stripeRes.ok || !session.id) {
            console.error("Stripe retrieve session failed:", session);
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(400).json({ message: session.error?.message || "Failed to retrieve Stripe session" });
        }

        if (session.payment_status !== "paid") {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(400).json({ message: "Stripe payment not completed" });
        }

        const effectiveOwnerId = ownerId || session.client_reference_id || session.metadata?.ownerId;
        const effectivePlanId = planId || session.metadata?.planId;
        if (!effectiveOwnerId || !effectivePlanId) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(400).json({ message: "ownerId and planId are required" });
        }

        if (
            String(req.userType || "") !== "Admin" &&
            req.user?._id &&
            String(req.user._id) !== String(effectiveOwnerId)
        ) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(403).json({ message: "Forbidden: Stripe session does not belong to this owner" });
        }

        const [plan, owner] = await Promise.all([
            Plan(req.db).findOne({ _id: effectivePlanId }),
            Owner(req.db).findOne({ _id: effectiveOwnerId }),
        ]);
        if (!plan) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(404).json({ message: "Plan not found" });
        }
        if (!owner) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(404).json({ message: "Owner not found" });
        }

        const effectiveCouponId = couponid || session.metadata?.couponid || null;
        const effectiveCouponCode = couponcode || session.metadata?.couponcode || null;
        const effectiveReferralPts = referralpointused ?? session.metadata?.referralpointused ?? 0;

        const addonsList = await resolveAddonsWithQuantities(req.db, addons || [], addonids || addonIds || []);
        const verifiedDiscounts = await resolveAuthoritativeSubscriptionCheckout({
            adminDb: req.db,
            plan,
            addonsList,
            ownerNumericId: owner.ownerid,
            couponid: effectiveCouponId,
            couponcode: effectiveCouponCode,
            referralpointused: effectiveReferralPts,
        });
        if (verifiedDiscounts.errorStatus) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(verifiedDiscounts.errorStatus).json({ message: verifiedDiscounts.errorMessage });
        }

        const expectedCurrency = await resolveAdminBillingCurrency(req.db);
        const { toMinorUnits } = require("../../../utils/paymentGatewayService");
        const expectedMinor = toMinorUnits(verifiedDiscounts.checkoutTotals.totalAmount, expectedCurrency);
        const stripeCurrency = String(session.currency || "").toUpperCase();
        if (stripeCurrency !== expectedCurrency || Math.abs(Number(session.amount_total) - expectedMinor) > 2) {
            activeStripeVerifications.delete(effectiveSessionId);
            return res.status(400).json({ message: "Stripe payment amount or currency does not match selected plan total" });
        }

        const transactionId = session.payment_intent || session.id;

        // Concurrency lock by transaction ID as well
        if (transactionId && activeStripeVerifications.has(transactionId)) {
            console.log(`[Stripe] Transaction ${transactionId} already in progress. Skipping duplicate.`);
            return res.status(200).json({ message: "Subscription already being processed" });
        }
        if (transactionId) {
            activeStripeVerifications.add(transactionId);
            setTimeout(() => activeStripeVerifications.delete(transactionId), 60000);
        }

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const existingSub = await SubscriptionHistoryModel.findOne({
            $or: [
                { transactionid: transactionId },
                { transactionid: session.id },
            ],
        });
        if (existingSub) {
            return res.status(200).json({
                message: "Subscription already activated",
                subscription: existingSub,
            });
        }

        req._verifiedSubscriptionGateway = true;
        req.params = { ownerId: effectiveOwnerId };
        req.body = {
            planId: effectivePlanId,
            paymentmethodname: "Stripe",
            transactionid: transactionId,
            coupondiscountamount: verifiedDiscounts.checkoutTotals.couponDiscountAmount,
            couponid: verifiedDiscounts.resolvedCouponId,
            couponcode: verifiedDiscounts.resolvedCouponCode,
            referralpointused: verifiedDiscounts.verifiedReferralPointsUsed,
            referraldiscountamount: verifiedDiscounts.checkoutTotals.referralDiscountAmount,
            addons: addons || [],
            addonids: addonids || addonIds || [],
        };

        return add_subscription_history(req, res);
    } catch (error) {
        console.log("Error verifying Stripe payment:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error verifying Stripe payment"));
    }
};

/** Deactivates oldest rows in Owner DB (and syncs Admin DB) when active counts exceed `planlimits`. */
const enforce_owner_plan_limits = async (owner, planlimits, adminDb = null) => {
    try {
        if (!owner || !owner.dbName || !planlimits || planlimits.length === 0) {
            return;
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const orderedPlanlimits = [...planlimits].sort((a, b) => {
            const pageA = (a.page || "").toLowerCase();
            const pageB = (b.page || "").toLowerCase();
            if (pageA === "business" && pageB !== "business") return -1;
            if (pageB === "business" && pageA !== "business") return 1;
            return 0;
        });

        for (const limitConfig of orderedPlanlimits) {
            const pageType = limitConfig.page ? limitConfig.page.toLowerCase() : null;
            const limitValue = parseInt(limitConfig.limit, 10) || 0;

            if (!pageType || limitValue <= 0) continue;

            let activeCount = 0;
            let recordsToDeactivate = [];

            switch (pageType) {
                case "business": {
                    const BusinessModel = ownerDbConnection.model("Business", Business);
                    const BranchModel = ownerDbConnection.model("Branches", Branch);
                    activeCount = await BusinessModel.countDocuments({ ownerid: owner.ownerid, status: true });
                    if (activeCount > limitValue) {
                        const excessCount = activeCount - limitValue;
                        recordsToDeactivate = await BusinessModel.find({ ownerid: owner.ownerid, status: true })
                            .sort({ createdAt: 1 })
                            .limit(excessCount);
                        const nowIso = new Date().toISOString();
                        const deactivatedBusinessIds = [];
                        for (const record of recordsToDeactivate) {
                            record.status = false;
                            record.updatedAt = nowIso;
                            await record.save();
                            if (record.businessid !== undefined && record.businessid !== null) {
                                deactivatedBusinessIds.push(record.businessid);
                            }
                        }

                        if (deactivatedBusinessIds.length > 0) {
                            await BranchModel.updateMany(
                                { ownerid: owner.ownerid, businessid: { $in: deactivatedBusinessIds }, status: true },
                                { $set: { status: false, updatedAt: nowIso } }
                            );

                            if (adminDb) {
                                await Business_Admin(adminDb).updateMany(
                                    { ownerid: owner.ownerid, businessid: { $in: deactivatedBusinessIds }, status: true },
                                    { $set: { status: false, updatedAt: nowIso } }
                                );
                                await Branch_Admin(adminDb).updateMany(
                                    { ownerid: owner.ownerid, businessid: { $in: deactivatedBusinessIds }, status: true },
                                    { $set: { status: false, updatedAt: nowIso } }
                                );
                            }
                        }
                    }
                    break;
                }

                case "branch": {
                    const BranchModel = ownerDbConnection.model("Branches", Branch);
                    activeCount = await BranchModel.countDocuments({ ownerid: owner.ownerid, status: true });
                    if (activeCount > limitValue) {
                        const excessCount = activeCount - limitValue;
                        recordsToDeactivate = await BranchModel.find({ ownerid: owner.ownerid, status: true })
                            .sort({ createdAt: 1 })
                            .limit(excessCount);
                        const nowIso = new Date().toISOString();
                        const deactivatedBranchIds = [];
                        for (const record of recordsToDeactivate) {
                            record.status = false;
                            record.updatedAt = nowIso;
                            await record.save();
                            if (record.branchid !== undefined && record.branchid !== null) {
                                deactivatedBranchIds.push(record.branchid);
                            }
                        }

                        if (deactivatedBranchIds.length > 0 && adminDb) {
                            await Branch_Admin(adminDb).updateMany(
                                { ownerid: owner.ownerid, branchid: { $in: deactivatedBranchIds }, status: true },
                                { $set: { status: false, updatedAt: nowIso } }
                            );
                        }
                    }
                    break;
                }

                case "membership_tiers": {
                    const { MembershipPlanModel } = getMembershipModels(ownerDbConnection);
                    activeCount = await MembershipPlanModel.countDocuments({ ownerid: owner.ownerid, status: true });
                    if (activeCount > limitValue) {
                        const excessCount = activeCount - limitValue;
                        recordsToDeactivate = await MembershipPlanModel.find({ ownerid: owner.ownerid, status: true })
                            .sort({ createdAt: 1 })
                            .limit(excessCount);
                        for (const record of recordsToDeactivate) {
                            record.status = false;
                            record.updatedAt = new Date().toISOString();
                            await record.save();
                        }
                    }
                    break;
                }

                case "memberships": {
                    const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
                    activeCount = await CustomerMembershipModel.countDocuments({ ownerid: owner.ownerid, status: "active" });
                    if (activeCount > limitValue) {
                        const excessCount = activeCount - limitValue;
                        recordsToDeactivate = await CustomerMembershipModel.find({ ownerid: owner.ownerid, status: "active" })
                            .sort({ createdAt: 1 })
                            .limit(excessCount);
                        const nowIso = new Date().toISOString();
                        for (const record of recordsToDeactivate) {
                            record.status = "paused";
                            record.pausedAt = nowIso;
                            record.updatedAt = nowIso;
                            await record.save();
                        }
                    }
                    break;
                }

                default:
                    console.log(`Unknown page type: ${pageType} for owner ${owner.ownerid}`);
            }
        }
    } catch (error) {
        console.log(`Error enforcing plan limits for owner ${owner.ownerid}:`, error);
        throw error;
    }
};

const get_admin_subscription_history_details = async (req, res) => {
    try {
        const { subscriptionId } = req.params;

        if (!subscriptionId) {
            return res.status(400).json({ message: "subscriptionId is required" });
        }

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        const CurrencyModel = Currency(req.db);
        let currencyDetails = null;

        if (miscSetting?.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateFormat = miscSetting?.dateFormat ? miscSetting.dateFormat : "DD/MM/YYYY";

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const subscriptionHistory = await SubscriptionHistoryModel.findOne({ _id: subscriptionId });

        if (!subscriptionHistory) {
            return res.status(404).json({ message: "Subscription history not found" });
        }

        const owner = await Owner(req.db)
            .findOne({ ownerid: subscriptionHistory.ownerid })
            .select("ownerid email profileimage ownerfirstname ownerlastname address cityname statename countryname phone");

        if (!owner) {
            return res.status(404).json({ message: "Owner not found for this subscription history" });
        }

        const subscriptionHistoryDetails = {
            ...formatSubscriptionDates(subscriptionHistory.toObject(), adminDateFormat, adminTimezone),
            owneremail: owner.email || "",
            ownerimage: owner.profileimage || "",
            ownername: `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim(),
            ownerphone: owner.phone || "",
            owneraddress: owner.address || "",
            ownercity: owner.cityname || "",
            ownerstate: owner.statename || "",
            ownercountry: owner.countryname || "",
        };

        return res.status(200).json({
            subscriptionHistoryDetails,
            currency: formatCurrencyResponse(currencyDetails),
        });
    } catch (error) {
        console.log("Error fetching admin subscription history details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_subscription_by_id = async (req, res) => {
    try {
        const { subscriptionId } = req.params;

        if (!subscriptionId) {
            return res.status(400).json({ message: "subscriptionId is required" });
        }

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        const CurrencyModel = Currency(req.db);
        let currencyDetails = null;

        if (miscSetting?.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateFormat = miscSetting?.dateFormat ? miscSetting.dateFormat : "DD/MM/YYYY";

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const subscription = await SubscriptionHistoryModel.findOne({ _id: subscriptionId });

        if (!subscription) {
            return res.status(404).json({ message: "Subscription not found" });
        }

        if (String(req.userType || "") !== "Admin" && Number(req.user?.ownerid) !== Number(subscription.ownerid)) {
            return res.status(403).json({ message: "Forbidden: Cannot access another owner's subscription." });
        }

        const owner = await Owner(req.db)
            .findOne({ ownerid: subscription.ownerid })
            .select("ownerid email profileimage ownerfirstname ownerlastname address cityname statename countryname phone");

        if (!owner) {
            return res.status(404).json({ message: "Owner not found for this subscription" });
        }

        const subscriptionDetails = {
            ...formatSubscriptionDates(subscription.toObject(), adminDateFormat, adminTimezone),
            owneremail: owner.email || "",
            ownerimage: owner.profileimage || "",
            ownername: `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim(),
            ownerphone: owner.phone || "",
            owneraddress: owner.address || "",
            ownercity: owner.cityname || "",
            ownerstate: owner.statename || "",
            ownercountry: owner.countryname || "",
        };

        return res.status(200).json({
            subscription: subscriptionDetails,
            currency: formatCurrencyResponse(currencyDetails),
        });
    } catch (error) {
        console.log("Error fetching subscription by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_plan = async (req, res) => {
    try {
        const { ownerId, subscriptionId } = req.params;

        if (!subscriptionId || !ownerId) {
            return res.status(400).json({ message: "subscriptionId and ownerId are required" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });

        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);

        let subscriptionHistory = await SubscriptionHistoryModel.findOne({
            _id: subscriptionId,
            ownerid: owner.ownerid
        });

        if (!subscriptionHistory) {
            return res.status(404).json({ message: "Subscription history not found for this owner" });
        }

        if (subscriptionHistory.status === "cancelled") {
            return res.status(400).json({ message: "Subscription is already cancelled" });
        }

        subscriptionHistory.status = "cancelled";
        await subscriptionHistory.save();

        try {
            const PlanModel = Plan(req.db);
            const limitedPlan = await PlanModel.findOne({
                plantype: { $regex: /^limited$/i },
                status: true
            });

            if (limitedPlan && owner.dbName) {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const BusinessModel = ownerDbConnection.model("Business", Business);
                const BranchModel = ownerDbConnection.model("Branches", Branch);

                if (limitedPlan.planlimits && limitedPlan.planlimits.length > 0) {
                    const planlimitsForEnforcement = limitedPlan.planlimits.map(limit => ({
                        page: limit.page,
                        limit: typeof limit.limit === 'string' ? parseInt(limit.limit) || 0 : limit.limit
                    }));

                    await enforce_owner_plan_limits(owner, planlimitsForEnforcement, req.db);
                }

                const finalBusinessCount = await BusinessModel.countDocuments({ ownerid: owner.ownerid, status: true });
                const finalBranchCount = await BranchModel.countDocuments({ ownerid: owner.ownerid, status: true });

                const planlimits = [];
                if (limitedPlan.planlimits && limitedPlan.planlimits.length > 0) {
                    for (const limit of limitedPlan.planlimits) {
                        const pageType = limit.page ? limit.page.toLowerCase() : null;
                        let finalActiveCount = 0;

                        switch (pageType) {
                            case "business":
                                finalActiveCount = finalBusinessCount;
                                break;
                            case "branch":
                                finalActiveCount = finalBranchCount;
                                break;
                        }

                        planlimits.push({
                            page: limit.page,
                            limit: typeof limit.limit === 'string' ? limit.limit : limit.limit.toString(),
                            usagelimits: finalActiveCount.toString()
                        });
                    }
                }

                const finalPlanlimits = planlimits;

                const FiscalYearModel = FiscalYearSetting(req.db);
                const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
                const fiscalyearid = activeFiscalYear ? activeFiscalYear.fiscalyearid : null;

                if (!fiscalyearid) {
                    return res.status(400).json({ message: "Active fiscal year not found. Please set an active fiscal year first." });
                }

                const newLimitedSubscription = new SubscriptionHistoryModel({
                    planid: limitedPlan.planid,
                    ownerid: owner.ownerid,
                    fiscalyearid: fiscalyearid,
                    ownername: owner.ownerfirstname + " " + owner.ownerlastname,
                    planname: limitedPlan.planname,
                    plantype: limitedPlan.plantype,
                    planaccess: limitedPlan.planaccess,
                    duration: limitedPlan.duration,
                    durationvalue: limitedPlan.durationvalue,
                    price: limitedPlan.price || 0,
                    isdiscount: limitedPlan.isdiscount || false,
                    discounttype: limitedPlan.discounttype || "",
                    discount: limitedPlan.discount || 0,
                    planlimits: finalPlanlimits,
                    modules: limitedPlan.modules || {},
                    taxes: limitedPlan.taxes || [],
                    status: "active",
                    createdAt: new Date().toISOString()
                });

                await newLimitedSubscription.save();
                console.log(`Automatically assigned limited plan (${limitedPlan.planname}) to owner ${owner.ownerid} after cancellation`);
            } else if (!limitedPlan && owner.dbName) {
                try {
                    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                    const BusinessModel = ownerDbConnection.model("Business", Business);
                    const BranchModel = ownerDbConnection.model("Branches", Branch);

                    const nowIso = new Date().toISOString();
                    await BusinessModel.updateMany(
                        { ownerid: owner.ownerid, status: true },
                        { status: false, updatedAt: nowIso }
                    );

                    await BranchModel.updateMany(
                        { ownerid: owner.ownerid, status: true },
                        { status: false, updatedAt: nowIso }
                    );

                    await Business_Admin(req.db).updateMany(
                        { ownerid: owner.ownerid, status: true },
                        { $set: { status: false, updatedAt: nowIso } }
                    );

                    await Branch_Admin(req.db).updateMany(
                        { ownerid: owner.ownerid, status: true },
                        { $set: { status: false, updatedAt: nowIso } }
                    );

                    console.log(`Limited plan not found. Deactivated all business and branch records for owner ${owner.ownerid}`);
                } catch (deactivateError) {
                    console.log("Error deactivating records when limited plan not found:", deactivateError);
                }
            }
        } catch (autoAssignError) {
            console.log("Error automatically assigning limited plan after cancellation:", autoAssignError);
        }

        // Dispatch Web Push & In-App Notifications via Firebase Cloud Messaging (FCM)
        try {
            const miscSetting = await MiscSetting(req.db).findOne();
            const dateFormatToUse = miscSetting?.dateFormat || "DD/MM/YYYY";
            const cancellationDateFormatted = moment().format(dateFormatToUse);

            // 1. Send Web Push to the Owner
            notifyOwnerOnSubscriptionCancellation(owner, {
                planName: subscriptionHistory.planname,
                invoiceNumber: subscriptionHistory.invoicenumber,
                cancellationDate: cancellationDateFormatted,
            }, req.db).catch((fcmOwnerErr) => {
                console.error("[FCM] Async error sending cancellation push to owner:", fcmOwnerErr.message || fcmOwnerErr);
            });

            // 2. Send Web Push to Super Admins
            const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Restaurant Owner";
            const ownerEmail = owner.email || owner.owneremail;

            notifySuperAdminsOnSubscriptionCancellation(req.db, {
                ownerName: ownerFullName,
                ownerEmail,
                planName: subscriptionHistory.planname,
                invoiceNumber: subscriptionHistory.invoicenumber,
            }).catch((fcmAdminErr) => {
                console.error("[FCM] Async error sending cancellation push to super admins:", fcmAdminErr.message || fcmAdminErr);
            });
        } catch (fcmDispatchError) {
            console.error("[FCM] Error initiating subscription cancellation push notifications:", fcmDispatchError);
        }

        // Dispatch WhatsApp Notification to Owner upon subscription cancellation
        try {
            const miscSetting = await MiscSetting(req.db).findOne();
            const dateFormatToUse = miscSetting?.dateFormat || "DD/MM/YYYY";
            const cancellationDateFormatted = moment().format(dateFormatToUse);

            notifyOwnerOnWhatsAppSubscriptionCancelled({
                owner,
                subscriptionHistory,
                cancellationDateFormatted,
            }).catch((waErr) => {
                console.error("[WhatsApp] Error sending subscription cancellation notification to owner:", waErr.message || waErr);
            });
        } catch (waDispatchError) {
            console.error("[WhatsApp] Error initiating owner subscription cancellation WhatsApp notification:", waDispatchError);
        }

        return res.status(200).json({ message: "Plan cancelled successfully" });
    } catch (error) {
        console.log("Error cancelling plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_all_subscription_history,
    get_owner_subscription_history,
    add_subscription_history,
    get_admin_subscription_history_details,
    get_subscription_by_id,
    cancel_plan,
    create_razorpay_order,
    verify_razorpay_payment_and_subscribe,
    get_active_payment_gateways,
    create_paypal_order,
    verify_paypal_payment_and_subscribe,
    create_stripe_checkout_session,
    verify_stripe_payment_and_subscribe,
};