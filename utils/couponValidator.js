const moment = require("moment-timezone");
const orderCouponSchema = require("../models/Owner/Marketing/coupon-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const CustomerMembershipSchema = require("../models/Owner/Marketing/customer-membership-model");
const { formatCurrencyAmount } = require("./signupEmailService");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { normalizePhoneDigits, syncMembershipLifecycleStates } = require("./membershipHelpers");

const normalizeCurrencyPosition = (rawPos) => {
    const p = String(rawPos || "left").trim().toLowerCase().replace(/_/g, "-");
    if (p === "before") return "left";
    if (p === "after") return "right";
    if (p === "leftspace" || p === "left space" || p === "left-with-space") return "left-space";
    if (p === "rightspace" || p === "right space" || p === "right-with-space") return "right-space";
    return p || "left";
};

const resolveCouponCurrencyConfig = async ({
    ownerDbConnection,
    branchId = null,
    currencyConfig = null,
    branchCurrency = "",
    branchCurrencySymbol = "",
    decimalPlaces = 2,
}) => {
    let source = currencyConfig && currencyConfig.currencysymbol ? currencyConfig : null;
    if (!source && ownerDbConnection && branchId !== undefined && branchId !== null) {
        try {
            const BranchModel =
                ownerDbConnection.models.Branches ||
                ownerDbConnection.models.Branch ||
                ownerDbConnection.model("Branch", BranchSchema);
            source = await BranchModel.findOne({ branchid: Number(branchId) })
                .select("currencysymbol currencyposition decimal thousandseparator decimalseparator currency")
                .lean();
        } catch {
            source = null;
        }
    }
    const symbol = source?.currencysymbol || branchCurrencySymbol || "";
    const parsedDecimal = Number(source?.decimal ?? decimalPlaces);
    const decimal = Number.isFinite(parsedDecimal) ? parsedDecimal : 2;
    return {
        currency: source?.currency || branchCurrency || "",
        currencysymbol: symbol,
        currencyposition: normalizeCurrencyPosition(source?.currencyposition),
        decimal,
        thousandseparator: source?.thousandseparator || ",",
        decimalseparator: source?.decimalseparator || ".",
    };
};

const formatCouponMoney = (amount, config) => {
    const num = Number(amount) || 0;
    const decimal = Number.isFinite(Number(config?.decimal)) ? Number(config.decimal) : 2;
    if (!config?.currencysymbol) {
        return num.toFixed(decimal);
    }
    return formatCurrencyAmount(num, config);
};

/**
 * Normalizes a coupon code to trimmed uppercase.
 * @param {string} code
 * @returns {string}
 */
const normalizeCouponCode = (code) => String(code || "").trim().toUpperCase();

/**
 * Normalizes channel identifiers across Website, User App, POS, and Employee App.
 * @param {string} channel
 * @returns {string}
 */
const normalizeChannelName = (channel) => {
    const raw = String(channel || "").trim().toLowerCase();
    if (!raw) return "";
    if (["website", "web"].includes(raw)) return "website";
    if (["user_app", "userapp", "customer", "customer_app", "mobile"].includes(raw)) return "user_app";
    if (["pos", "owner_pos", "public_pos", "owner"].includes(raw)) return "pos";
    if (["employee_app", "employee", "cashier", "waiter"].includes(raw)) return "employee_app";
    return raw;
};

/**
 * Normalizes an order type label for comparison (case-insensitive, separator-agnostic).
 * @param {string} orderType
 * @returns {string}
 */
const normalizeOrderTypeKey = (orderType) =>
    String(orderType || "")
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, "");

/**
 * Verifies whether a `members_only` coupon can be used by the requesting customer.
 */
const checkCouponMembershipEligibility = async (
    ownerDbConnection,
    coupon,
    { customerId = null, customerPhone = "" } = {}
) => {
    if (String(coupon?.eligibility || "all").toLowerCase() !== "members_only") {
        return { eligible: true, message: "" };
    }

    const CustomerMembershipModel =
        ownerDbConnection.models.CustomerMembership ||
        ownerDbConnection.model("CustomerMembership", CustomerMembershipSchema);
    await syncMembershipLifecycleStates(CustomerMembershipModel, coupon.ownerid);

    const phoneDigits = normalizePhoneDigits(customerPhone);
    const hasCustId = customerId != null && Number.isFinite(Number(customerId)) && Number(customerId) > 0;
    if (!hasCustId && phoneDigits.length < 6) {
        return { eligible: false, message: "This coupon is exclusive to active members." };
    }

    const activeMembers = await CustomerMembershipModel.find({
        businessid: Number(coupon.businessid),
        status: "active",
    })
        .select("customerid customerphone planid endDate")
        .lean();

    const nowMs = Date.now();
    const customerPlans = activeMembers
        .filter((m) => {
            if (m.endDate && new Date(m.endDate).getTime() < nowMs) return false;
            if (hasCustId && Number(m.customerid) === Number(customerId)) return true;
            if (phoneDigits.length >= 6 && normalizePhoneDigits(m.customerphone) === phoneDigits) return true;
            return false;
        })
        .map((m) => Number(m.planid));

    if (customerPlans.length === 0) {
        return { eligible: false, message: "This coupon is exclusive to active members." };
    }

    const allowedPlans = Array.isArray(coupon.allowedMembershipPlanIds)
        ? coupon.allowedMembershipPlanIds.map(Number).filter(Number.isFinite)
        : [];
    if (allowedPlans.length > 0 && !customerPlans.some((pid) => allowedPlans.includes(pid))) {
        return { eligible: false, message: "This coupon is restricted to specific membership tiers." };
    }

    return { eligible: true, message: "" };
};

/**
 * Parses start/end coupon date strings in the branch timezone.
 * Date-only values ("YYYY-MM-DD") expand to startOf('day') / endOf('day').
 * @param {string} dateStr
 * @param {string} timeZone
 * @param {boolean} isEnd
 * @returns {import("moment").Moment | null}
 */
const parseCouponBoundary = (dateStr, timeZone = "UTC", isEnd = false) => {
    if (!dateStr) return null;
    const trimmed = String(dateStr).trim();
    const tz = timeZone && moment.tz.zone(timeZone) ? timeZone : "UTC";

    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const m = moment.tz(trimmed, "YYYY-MM-DD", true, tz);
        if (!m.isValid()) return null;
        return isEnd ? m.endOf("day") : m.startOf("day");
    }

    const parsed = moment.tz(trimmed, tz);
    return parsed.isValid() ? parsed : null;
};

/**
 * Evaluates whether current timestamp falls within the coupon's configured validity window.
 * @param {object} coupon
 * @param {string} [timeZone]
 * @param {Date} [nowDate]
 * @returns {{ isWithinWindow: boolean, isNotStarted: boolean, isExpired: boolean }}
 */
const isCouponActiveInDateWindow = (coupon, timeZone = "UTC", nowDate = new Date()) => {
    const tz = timeZone && moment.tz.zone(timeZone) ? timeZone : "UTC";
    const nowMoment = moment(nowDate).tz(tz);

    const startMoment = parseCouponBoundary(coupon?.startDate, tz, false);
    const endMoment = parseCouponBoundary(coupon?.endDate, tz, true);

    const isNotStarted = Boolean(startMoment && nowMoment.isBefore(startMoment));
    const isExpired = Boolean(endMoment && nowMoment.isAfter(endMoment));

    return {
        isWithinWindow: !isNotStarted && !isExpired,
        isNotStarted,
        isExpired,
    };
};

/**
 * Returns true if a limited-usage coupon has exhausted its configured usageLimit.
 * @param {object} coupon
 * @returns {boolean}
 */
const isCouponUsageLimitReached = (coupon) =>
    String(coupon?.usageLimitType || "").toLowerCase() === "limited" &&
    Number(coupon?.usageLimit) > 0 &&
    Number(coupon?.usedCount || 0) >= Number(coupon.usageLimit);

/**
 * Evaluates whether a coupon is blocked from being activated due to expiration or finished usage limit.
 * @param {object} coupon
 * @param {string} [timeZone]
 * @param {Date} [nowDate]
 * @returns {{ blocked: boolean, reason: string | null, isExpired: boolean, isUsageLimitReached: boolean, message: string }}
 */
const getCouponActivationBlocker = (coupon, timeZone = "UTC", nowDate = new Date()) => {
    const { isExpired } = isCouponActiveInDateWindow(coupon, timeZone, nowDate);
    const usageReached = isCouponUsageLimitReached(coupon);

    if (isExpired && usageReached) {
        return {
            blocked: true,
            reason: "both",
            isExpired: true,
            isUsageLimitReached: true,
            message: "Cannot activate coupon because it has expired and its usage limit has finished.",
        };
    }
    if (isExpired) {
        return {
            blocked: true,
            reason: "expired",
            isExpired: true,
            isUsageLimitReached: false,
            message: "Cannot activate an expired coupon. Please extend the end date first.",
        };
    }
    if (usageReached) {
        return {
            blocked: true,
            reason: "usage_limit",
            isExpired: false,
            isUsageLimitReached: true,
            message: "Cannot activate coupon because its usage limit has finished. Please increase the total usage limit first.",
        };
    }
    return {
        blocked: false,
        reason: null,
        isExpired: false,
        isUsageLimitReached: false,
        message: "",
    };
};

/**
 * Deactivates active coupons in MongoDB when they have expired or finished their usage limit.
 * @param {import("mongoose").Model} OrderCouponModel
 * @param {string} [timeZone]
 * @param {object} [baseFilter]
 * @returns {Promise<Array<any>>}
 */
const deactivateExpiredOrExhaustedCoupons = async (OrderCouponModel, timeZone = "UTC", baseFilter = {}) => {
    const activeCoupons = await OrderCouponModel.find({
        ...baseFilter,
        status: true,
    })
        .select("_id startDate endDate usageLimitType usageLimit usedCount")
        .lean();

    const idsToDeactivate = activeCoupons
        .filter((c) => getCouponActivationBlocker(c, timeZone).blocked)
        .map((c) => c._id);

    if (idsToDeactivate.length > 0) {
        await OrderCouponModel.updateMany(
            { _id: { $in: idsToDeactivate }, status: true },
            { $set: { status: false, updatedAt: new Date().toISOString() } }
        );
    }

    return idsToDeactivate;
};

/**
 * Computes pre-tax discount amount for a coupon against the order's item subtotal.
 * Never exceeds `subtotalprice`.
 * @param {object} coupon
 * @param {number} subtotalprice
 * @param {number} [decimalPlaces]
 * @returns {number}
 */
const computeCouponDiscountAmount = (coupon, subtotalprice, decimalPlaces = 2) => {
    const sub = Math.max(0, Number(subtotalprice) || 0);
    if (!coupon || sub <= 0) return 0;

    let rawDiscount;
    const discountType = String(coupon.discounttype || "").toLowerCase();
    const discountValue = Number(coupon.discountvalue) || 0;

    if (discountType === "percentage") {
        rawDiscount = sub * (discountValue / 100);
        const maxCap = Number(coupon.maxdiscountamount) || 0;
        if (maxCap > 0) {
            rawDiscount = Math.min(rawDiscount, maxCap);
        }
    } else {
        rawDiscount = discountValue;
    }

    const clamped = Math.min(sub, Math.max(0, rawDiscount));
    const places = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    return parseFloat(clamped.toFixed(places));
};

/**
 * Builds normalized customer match conditions for counting prior coupon redemptions.
 * @param {object} coupon
 * @param {{ customerId?: number | string | null, customerPhone?: string | null, excludeOrderId?: string | null }} ctx
 */
const countCustomerCouponRedemptions = async (OrderModel, coupon, ctx = {}) => {
    const { customerId, customerPhone, excludeOrderId } = ctx;
    const customerMatchers = [];

    const numericCustId = Number(customerId);
    if (customerId !== undefined && customerId !== null && customerId !== "" && Number.isFinite(numericCustId) && numericCustId > 0) {
        customerMatchers.push({ customerid: numericCustId });
    }

    const cleanPhone = String(customerPhone || "").trim();
    const phoneDigits = cleanPhone.replace(/\D/g, "");
    if (cleanPhone) {
        customerMatchers.push({ phone: cleanPhone });
        customerMatchers.push({ customerphone: cleanPhone });
    }
    if (phoneDigits.length >= 10) {
        const last10 = phoneDigits.slice(-10);
        customerMatchers.push({ phone: { $regex: `${last10}$` } });
        customerMatchers.push({ customerphone: { $regex: `${last10}$` } });
    }

    if (customerMatchers.length === 0) {
        return 0;
    }

    const query = {
        orderstatus: { $ne: "Cancelled" },
        $and: [
            {
                $or: [
                    { "coupon.couponid": coupon.couponid },
                    { "coupon.couponcode": coupon.couponcode },
                ],
            },
            { $or: customerMatchers },
        ],
    };

    if (excludeOrderId) {
        query._id = { $ne: excludeOrderId };
    }

    return await OrderModel.countDocuments(query);
};

/**
 * Evaluates branch, date window, channel, order type, subtotal, and usage limits.
 * @param {object} params
 * @returns {Promise<{ valid: boolean, statusCode?: number, message?: string, coupon?: object, discountAmount?: number, couponSnapshot?: object }>}
 */
const validateAndComputeCoupon = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    couponCode,
    businessId,
    branchId,
    branchCurrencySymbol = "",
    currencyConfig = null,
    orderType = "",
    channel = "",
    subtotalprice = 0,
    customerId = null,
    customerPhone = "",
    timeZone = "UTC",
    decimalPlaces = 2,
    excludeOrderId = null,
    skipModuleCheck = false,
}) => {
    if (!skipModuleCheck && adminDb && ownerId !== undefined && ownerId !== null) {
        const enabled = await isOwnerModuleEnabled(adminDb, ownerId, "coupon");
        if (!enabled) {
            return {
                valid: false,
                statusCode: 403,
                message: "Coupon module is not enabled in the current subscription plan.",
            };
        }
    }

    const normalizedCode = normalizeCouponCode(couponCode);
    if (!normalizedCode) {
        return {
            valid: false,
            statusCode: 400,
            message: "Coupon code is required.",
        };
    }

    const OrderCouponModel =
        ownerDbConnection.models.OrderCoupon ||
        ownerDbConnection.model("OrderCoupon", orderCouponSchema);
    const OrderModel =
        ownerDbConnection.models.Order ||
        ownerDbConnection.model("Order", OrderSchema);

    const coupon = await OrderCouponModel.findOne({ couponcode: normalizedCode }).lean();
    if (!coupon) {
        return {
            valid: false,
            statusCode: 404,
            message: "Invalid coupon code.",
        };
    }

    if (coupon.status !== true) {
        return {
            valid: false,
            statusCode: 400,
            message: "This coupon is currently inactive.",
        };
    }

    if (businessId !== undefined && businessId !== null && Number(coupon.businessid) !== Number(businessId)) {
        return {
            valid: false,
            statusCode: 400,
            message: "This coupon is not valid for this business.",
        };
    }

    if (coupon.couponLevel === "branch") {
        const targetBranches = Array.isArray(coupon.branchids) ? coupon.branchids.map(Number) : [];
        if (!targetBranches.includes(Number(branchId))) {
            return {
                valid: false,
                statusCode: 400,
                message: "This coupon is not valid for this branch.",
            };
        }
    }

    const { isNotStarted, isExpired } = isCouponActiveInDateWindow(coupon, timeZone);
    if (isNotStarted) {
        return {
            valid: false,
            statusCode: 400,
            message: "This coupon is not active yet.",
        };
    }
    if (isExpired) {
        if (coupon.status === true) {
            await OrderCouponModel.updateOne(
                { _id: coupon._id, status: true },
                { $set: { status: false, updatedAt: new Date().toISOString() } }
            );
        }
        return {
            valid: false,
            statusCode: 400,
            message: "This coupon has expired.",
        };
    }

    if (Array.isArray(coupon.ordertypes) && coupon.ordertypes.length > 0 && orderType) {
        const reqOrderTypeKey = normalizeOrderTypeKey(orderType);
        const allowedKeys = coupon.ordertypes.map(normalizeOrderTypeKey).filter(Boolean);
        if (allowedKeys.length > 0 && !allowedKeys.includes(reqOrderTypeKey)) {
            return {
                valid: false,
                statusCode: 400,
                message: `This coupon is only valid for ${coupon.ordertypes.join(", ")} orders.`,
            };
        }
    }

    const normalizedChannel = normalizeChannelName(channel);
    if (Array.isArray(coupon.channels) && coupon.channels.length > 0 && normalizedChannel) {
        const allowedChannels = coupon.channels.map(normalizeChannelName).filter(Boolean);
        if (allowedChannels.length > 0 && !allowedChannels.includes(normalizedChannel)) {
            return {
                valid: false,
                statusCode: 400,
                message: "This coupon is not valid on this ordering channel.",
            };
        }
    }

    const sub = Math.max(0, Number(subtotalprice) || 0);
    const minOrder = Number(coupon.minorderamount) || 0;
    if (minOrder > 0 && sub < minOrder) {
        const resolvedCurrency = await resolveCouponCurrencyConfig({
            ownerDbConnection,
            branchId,
            currencyConfig,
            branchCurrencySymbol,
            decimalPlaces,
        });
        return {
            valid: false,
            statusCode: 400,
            message: `Minimum order amount of ${formatCouponMoney(minOrder, resolvedCurrency)} is required for this coupon.`,
        };
    }

    // Check if the order being updated already holds this exact coupon redemption
    let alreadyAppliedOnOrder = false;
    if (excludeOrderId) {
        const existingOrd = await OrderModel.findOne({ _id: excludeOrderId }).select("coupon").lean();
        if (
            existingOrd?.coupon?.couponcode &&
            normalizeCouponCode(existingOrd.coupon.couponcode) === normalizedCode
        ) {
            alreadyAppliedOnOrder = true;
        }
    }

    if (
        !alreadyAppliedOnOrder &&
        isCouponUsageLimitReached(coupon)
    ) {
        if (coupon.status === true) {
            await OrderCouponModel.updateOne(
                { _id: coupon._id, status: true },
                { $set: { status: false, updatedAt: new Date().toISOString() } }
            );
        }
        return {
            valid: false,
            statusCode: 400,
            message: "This coupon has reached its maximum usage limit.",
        };
    }

    if (Number(coupon.perCustomerLimit) > 0) {
        const customerUses = await countCustomerCouponRedemptions(OrderModel, coupon, {
            customerId,
            customerPhone,
            excludeOrderId,
        });
        if (customerUses >= Number(coupon.perCustomerLimit)) {
            return {
                valid: false,
                statusCode: 400,
                message: "You have already reached the usage limit for this coupon.",
            };
        }
    }

    const memberCheck = await checkCouponMembershipEligibility(ownerDbConnection, coupon, {
        customerId,
        customerPhone,
    });
    if (!memberCheck.eligible) {
        return {
            valid: false,
            statusCode: 400,
            message: memberCheck.message,
        };
    }

    const discountAmount = computeCouponDiscountAmount(coupon, sub, decimalPlaces);

    return {
        valid: true,
        statusCode: 200,
        message: "Coupon applied successfully.",
        coupon,
        discountAmount,
        alreadyAppliedOnOrder,
        couponSnapshot: {
            couponid: coupon.couponid,
            couponcode: coupon.couponcode,
            couponname: coupon.couponname,
            discounttype: coupon.discounttype,
            discountvalue: coupon.discountvalue,
            maxdiscountamount: coupon.maxdiscountamount || 0,
            minorderamount: Number(coupon.minorderamount) || 0,
            ordertypes: Array.isArray(coupon.ordertypes) ? coupon.ordertypes : [],
            discountamount: discountAmount,
        },
    };
};

/**
 * Atomically increments coupon `usedCount` (respecting limited usage caps) and appends an audit entry.
 * @param {import("mongoose").Connection} ownerDbConnection
 * @param {object} coupon
 * @param {object} logPayload
 * @returns {Promise<{ success: boolean, coupon?: object, message?: string }>}
 */
const redeemCouponAtomic = async (ownerDbConnection, coupon, logPayload = {}) => {
    if (!coupon?._id) {
        return { success: false, message: "Invalid coupon reference." };
    }

    const OrderCouponModel =
        ownerDbConnection.models.OrderCoupon ||
        ownerDbConnection.model("OrderCoupon", orderCouponSchema);

    const filter = {
        _id: coupon._id,
        status: true,
    };

    if (coupon.usageLimitType === "limited" && Number(coupon.usageLimit) > 0) {
        filter.usedCount = { $lt: Number(coupon.usageLimit) };
    }

    const nowIso = new Date().toISOString();
    const logEntry = {
        orderId: String(logPayload.orderId || ""),
        orderno: logPayload.orderno ?? null,
        branchid: logPayload.branchid ?? null,
        customerid: logPayload.customerid ?? null,
        customername: String(logPayload.customername || ""),
        customerphone: String(logPayload.customerphone || ""),
        channel: normalizeChannelName(logPayload.channel || ""),
        discountamount: Number(logPayload.discountamount) || 0,
        ordersubtotal: Number(logPayload.ordersubtotal) || 0,
        ordertotal: Number(logPayload.ordertotal) || 0,
        status: "redeemed",
        redeemedAt: nowIso,
        releasedAt: "",
    };

    const updated = await OrderCouponModel.findOneAndUpdate(
        filter,
        {
            $inc: { usedCount: 1 },
            $push: { redemptionLogs: logEntry },
            $set: { updatedAt: nowIso },
        },
        { new: true }
    );

    if (!updated) {
        return {
            success: false,
            message: "This coupon has reached its maximum usage limit.",
        };
    }

    let autoDeactivated = false;
    if (isCouponUsageLimitReached(updated) && updated.status === true) {
        await OrderCouponModel.updateOne(
            { _id: updated._id, status: true },
            { $set: { status: false, updatedAt: nowIso } }
        );
        updated.status = false;
        autoDeactivated = true;
    }

    return { success: true, coupon: updated, autoDeactivated };
};

/**
 * Updates stored order/customer identifiers inside a coupon's redemption log after order creation.
 * @param {import("mongoose").Connection} ownerDbConnection
 * @param {number} couponid
 * @param {string} redeemedAt
 * @param {object} orderInfo
 */
const linkCouponRedemptionToOrder = async (ownerDbConnection, couponid, redeemedAt, orderInfo = {}) => {
    if (!couponid || !redeemedAt) return;
    const OrderCouponModel =
        ownerDbConnection.models.OrderCoupon ||
        ownerDbConnection.model("OrderCoupon", orderCouponSchema);

    await OrderCouponModel.updateOne(
        {
            couponid,
            "redemptionLogs.redeemedAt": redeemedAt,
        },
        {
            $set: {
                "redemptionLogs.$.orderId": String(orderInfo.orderId || ""),
                "redemptionLogs.$.orderno": orderInfo.orderno ?? null,
                "redemptionLogs.$.ordertotal": Number(orderInfo.ordertotal) || 0,
                "redemptionLogs.$.discountamount": Number(orderInfo.discountamount) || 0,
            },
        }
    );
};

/**
 * Idempotently releases a coupon redemption when an order is cancelled or replaced.
 * Decrements `usedCount` safely (never below 0) and marks the redemption log released.
 * @param {import("mongoose").Connection} ownerDbConnection
 * @param {object} couponRef
 * @param {{ orderId?: string, orderno?: number, branchid?: number }} orderRef
 */
const releaseCouponAtomic = async (ownerDbConnection, couponRef, orderRef = {}, options = {}) => {
    const plainRef =
        couponRef && typeof couponRef.toObject === "function"
            ? couponRef.toObject()
            : couponRef?._doc && typeof couponRef._doc === "object"
                ? { ...couponRef._doc }
                : couponRef;

    if (!ownerDbConnection || (!plainRef?.couponid && !plainRef?.couponcode)) return false;

    const OrderCouponModel =
        ownerDbConnection.models.OrderCoupon ||
        ownerDbConnection.model("OrderCoupon", orderCouponSchema);

    const couponQuery = plainRef.couponid
        ? { couponid: Number(plainRef.couponid) }
        : { couponcode: normalizeCouponCode(plainRef.couponcode) };

    const nowIso = new Date().toISOString();
    const orderIdStr = orderRef.orderId ? String(orderRef.orderId) : "";
    const releaseUpdate = {
        $inc: { usedCount: -1 },
        $set: {
            "redemptionLogs.$.status": "released",
            "redemptionLogs.$.releasedAt": nowIso,
            updatedAt: nowIso,
            ...(options?.restoreIfAutoDeactivated ? { status: true } : {}),
        },
    };

    // Prefer idempotent release keyed by orderId log entry
    if (orderIdStr) {
        const resById = await OrderCouponModel.updateOne(
            {
                ...couponQuery,
                usedCount: { $gt: 0 },
                redemptionLogs: {
                    $elemMatch: {
                        orderId: orderIdStr,
                        status: "redeemed",
                    },
                },
            },
            releaseUpdate
        );
        if (resById.modifiedCount > 0) return true;
    }

    // Fallback match by redeemedAt timestamp (used during pre-save order failure rollback)
    if (orderRef.redeemedAt) {
        const resByTs = await OrderCouponModel.updateOne(
            {
                ...couponQuery,
                usedCount: { $gt: 0 },
                redemptionLogs: {
                    $elemMatch: {
                        redeemedAt: String(orderRef.redeemedAt),
                        status: "redeemed",
                    },
                },
            },
            releaseUpdate
        );
        if (resByTs.modifiedCount > 0) return true;
    }

    // Fallback match by orderno + branchid when redeemed prior to orderId linkage
    if (orderRef.orderno !== undefined && orderRef.orderno !== null) {
        const resByNo = await OrderCouponModel.updateOne(
            {
                ...couponQuery,
                usedCount: { $gt: 0 },
                redemptionLogs: {
                    $elemMatch: {
                        orderno: Number(orderRef.orderno),
                        ...(orderRef.branchid != null ? { branchid: Number(orderRef.branchid) } : {}),
                        status: "redeemed",
                    },
                },
            },
            releaseUpdate
        );
        if (resByNo.modifiedCount > 0) return true;
    }

    return false;
};

/**
 * Lists frontend-visible active coupons for a branch/business along with eligibility metadata.
 * @param {object} params
 * @returns {Promise<{ enabled: boolean, coupons: Array<object> }>}
 */
const getAvailableCouponsForContext = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    businessId,
    branchId,
    branchCurrency = "",
    branchCurrencySymbol = "",
    currencyConfig = null,
    orderType = "",
    channel = "",
    subtotalprice = 0,
    customerId = null,
    customerPhone = "",
    timeZone = "UTC",
    decimalPlaces = 2,
}) => {
    if (adminDb && ownerId !== undefined && ownerId !== null) {
        const enabled = await isOwnerModuleEnabled(adminDb, ownerId, "coupon");
        if (!enabled) {
            return { enabled: false, coupons: [] };
        }
    }

    const OrderCouponModel =
        ownerDbConnection.models.OrderCoupon ||
        ownerDbConnection.model("OrderCoupon", orderCouponSchema);
    const OrderModel =
        ownerDbConnection.models.Order ||
        ownerDbConnection.model("Order", OrderSchema);

    const rawCoupons = await OrderCouponModel.find({
        businessid: Number(businessId),
        status: true,
        showOnFrontend: true,
    })
        .select("-redemptionLogs")
        .sort({ createdAt: -1 })
        .lean();

    const normalizedChannel = normalizeChannelName(channel);
    const reqOrderTypeKey = normalizeOrderTypeKey(orderType);
    const sub = Math.max(0, Number(subtotalprice) || 0);
    const resolvedCurrency = await resolveCouponCurrencyConfig({
        ownerDbConnection,
        branchId,
        currencyConfig,
        branchCurrency,
        branchCurrencySymbol,
        decimalPlaces,
    });

    const eligibleCoupons = [];
    const deactivateIds = [];

    for (const coupon of rawCoupons) {
        const { isWithinWindow, isExpired } = isCouponActiveInDateWindow(coupon, timeZone);
        const limitReached = isCouponUsageLimitReached(coupon);
        if (isExpired || limitReached) {
            deactivateIds.push(coupon._id);
            continue;
        }
        if (!isWithinWindow) continue;

        if (coupon.couponLevel === "branch") {
            const branchList = Array.isArray(coupon.branchids) ? coupon.branchids.map(Number) : [];
            if (!branchList.includes(Number(branchId))) continue;
        }

        if (Array.isArray(coupon.channels) && coupon.channels.length > 0 && normalizedChannel) {
            const allowedChannels = coupon.channels.map(normalizeChannelName).filter(Boolean);
            if (allowedChannels.length > 0 && !allowedChannels.includes(normalizedChannel)) continue;
        }

        if (Array.isArray(coupon.ordertypes) && coupon.ordertypes.length > 0 && reqOrderTypeKey) {
            const allowedTypes = coupon.ordertypes.map(normalizeOrderTypeKey).filter(Boolean);
            if (allowedTypes.length > 0 && !allowedTypes.includes(reqOrderTypeKey)) continue;
        }

        let customerRemaining = null;
        let reachedCustomerLimit = false;
        if (Number(coupon.perCustomerLimit) > 0 && (customerId || customerPhone)) {
            const usedByCustomer = await countCustomerCouponRedemptions(OrderModel, coupon, {
                customerId,
                customerPhone,
            });
            customerRemaining = Math.max(0, Number(coupon.perCustomerLimit) - usedByCustomer);
            if (customerRemaining <= 0) {
                reachedCustomerLimit = true;
            }
        }

        const minOrder = Number(coupon.minorderamount) || 0;
        const meetsMinOrder = sub >= minOrder;
        const memberCheck = await checkCouponMembershipEligibility(ownerDbConnection, coupon, {
            customerId,
            customerPhone,
        });
        const estimatedDiscount = computeCouponDiscountAmount(coupon, sub, decimalPlaces);

        let ineligibleReason = "";
        if (!memberCheck.eligible) {
            ineligibleReason = memberCheck.message;
        } else if (reachedCustomerLimit) {
            ineligibleReason = "Customer usage limit reached";
        } else if (!meetsMinOrder && sub > 0) {
            ineligibleReason = `Add ${formatCouponMoney(minOrder - sub, resolvedCurrency)} more to unlock`;
        } else if (!meetsMinOrder && minOrder > 0) {
            ineligibleReason = `Minimum order ${formatCouponMoney(minOrder, resolvedCurrency)} required`;
        }

        eligibleCoupons.push({
            couponid: coupon.couponid,
            couponcode: coupon.couponcode,
            couponname: coupon.couponname,
            description: coupon.description || "",
            discounttype: coupon.discounttype,
            discountvalue: coupon.discountvalue,
            maxdiscountamount: coupon.maxdiscountamount || 0,
            minorderamount: minOrder,
            eligibility: coupon.eligibility || "all",
            allowedMembershipPlanIds: coupon.allowedMembershipPlanIds || [],
            currency: branchCurrency || resolvedCurrency.currency || "",
            currencysymbol: resolvedCurrency.currencysymbol || branchCurrencySymbol,
            currencyposition: resolvedCurrency.currencyposition,
            decimal: resolvedCurrency.decimal,
            thousandseparator: resolvedCurrency.thousandseparator,
            decimalseparator: resolvedCurrency.decimalseparator,
            ordertypes: coupon.ordertypes || [],
            channels: coupon.channels || [],
            startDate: coupon.startDate,
            endDate: coupon.endDate,
            perCustomerLimit: coupon.perCustomerLimit || 0,
            customerRemaining,
            estimatedDiscount,
            isEligible: memberCheck.eligible && !reachedCustomerLimit && (sub > 0 ? meetsMinOrder : true),
            ineligibleReason,
        });
    }

    if (deactivateIds.length > 0) {
        await OrderCouponModel.updateMany(
            { _id: { $in: deactivateIds }, status: true },
            { $set: { status: false, updatedAt: new Date().toISOString() } }
        );
    }

    return { enabled: true, coupons: eligibleCoupons, currencyMeta: resolvedCurrency };
};

module.exports = {
    normalizeCouponCode,
    normalizeChannelName,
    normalizeOrderTypeKey,
    resolveCouponCurrencyConfig,
    formatCouponMoney,
    getCouponActivationBlocker,
    deactivateExpiredOrExhaustedCoupons,
    validateAndComputeCoupon,
    redeemCouponAtomic,
    linkCouponRedemptionToOrder,
    releaseCouponAtomic,
    getAvailableCouponsForContext,
};
