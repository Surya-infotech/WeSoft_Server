const moment = require("moment-timezone");
const MembershipPlanSchema = require("../models/Owner/Marketing/membership-plan-model");
const CustomerMembershipSchema = require("../models/Owner/Marketing/customer-membership-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    normalizePhoneDigits,
    roundMoney,
    isPlanCurrencyCompatible,
    buildAllowancePeriodKey,
    getBucketUsedQty,
    syncMembershipLifecycleStates,
    getCustomerDBMembershipModel,
    syncMembershipDocToCustomerDB,
} = require("./membershipHelpers");
const {
    normalizeChannelName,
    normalizeOrderTypeKey,
    resolveCouponCurrencyConfig,
    formatCouponMoney,
} = require("./couponValidator");

const buildMembershipCurrencyConfig = (planSource = {}, membership = {}, fallbackDecimal = 2) => {
    const snapshot = membership?.planSnapshot || {};
    const symbol = planSource.currencysymbol || membership?.currencysymbol || snapshot.currencysymbol || "";
    if (!symbol) return null;
    return {
        currencysymbol: symbol,
        currencyposition: planSource.currencyposition || membership?.currencyposition || snapshot.currencyposition || "left",
        decimal: planSource.decimal ?? membership?.decimal ?? snapshot.decimal ?? fallbackDecimal,
        thousandseparator: planSource.thousandseparator || membership?.thousandseparator || snapshot.thousandseparator || ",",
        decimalseparator: planSource.decimalseparator || membership?.decimalseparator || snapshot.decimalseparator || ".",
    };
};

const getMembershipOrderModels = (ownerDbConnection) => {
    const MembershipPlanModel =
        ownerDbConnection.models.MembershipPlan ||
        ownerDbConnection.model("MembershipPlan", MembershipPlanSchema);
    const CustomerMembershipModel =
        ownerDbConnection.models.CustomerMembership ||
        ownerDbConnection.model("CustomerMembership", CustomerMembershipSchema);
    const OrderModel =
        ownerDbConnection.models.Order ||
        ownerDbConnection.model("Order", OrderSchema);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);
    return { MembershipPlanModel, CustomerMembershipModel, OrderModel, BranchModel };
};

const resolveBranchCurrencyCode = async (ownerDbConnection, branchId, fallbackCurrency = "") => {
    const cleanFallback = String(fallbackCurrency || "").trim().toUpperCase();
    if (branchId == null || !Number.isFinite(Number(branchId))) {
        return cleanFallback;
    }
    const { BranchModel } = getMembershipOrderModels(ownerDbConnection);
    const branchDoc = await BranchModel.findOne({ branchid: Number(branchId) })
        .select("currency")
        .lean();
    return String(branchDoc?.currency || cleanFallback).trim().toUpperCase();
};

/**
 * Finds the best active CustomerMembership record for a customer within a business.
 */
const findActiveMembershipForCustomer = async ({
    ownerDbConnection,
    ownerId = null,
    businessId,
    branchId = null,
    branchCurrency = "",
    customerId = null,
    customerPhone = "",
    memberCode = "",
    membershipId = null,
}) => {
    const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);
    await syncMembershipLifecycleStates(CustomerMembershipModel, ownerId);

    const baseFilter = {
        businessid: Number(businessId),
        ...(ownerId != null ? { ownerid: Number(ownerId) } : {}),
    };

    if (membershipId != null && Number.isFinite(Number(membershipId))) {
        return CustomerMembershipModel.findOne({
            ...baseFilter,
            membershipid: Number(membershipId),
        }).lean();
    }

    const cleanCode = String(memberCode || "").trim().toUpperCase();
    if (cleanCode) {
        return CustomerMembershipModel.findOne({
            ...baseFilter,
            memberCode: cleanCode,
        }).lean();
    }

    const phoneDigits = normalizePhoneDigits(customerPhone);
    const hasCustId = customerId != null && Number.isFinite(Number(customerId)) && Number(customerId) > 0;
    if (!hasCustId && phoneDigits.length < 6) {
        return null;
    }

    const activeRecords = await CustomerMembershipModel.find({
        ...baseFilter,
        status: "active",
    })
        .sort({ createdAt: -1 })
        .lean();

    const resolvedBranchCur = branchCurrency
        ? String(branchCurrency).trim().toUpperCase()
        : await resolveBranchCurrencyCode(ownerDbConnection, branchId);
    const branchIdNum = branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null;

    const matched = activeRecords.filter((m) => {
        const custMatch =
            (hasCustId && Number(m.customerid) === Number(customerId)) ||
            (phoneDigits.length >= 6 && normalizePhoneDigits(m.customerphone) === phoneDigits);
        if (!custMatch) return false;

        if (!isPlanCurrencyCompatible(m.currency || m.planSnapshot?.currency, resolvedBranchCur)) {
            return false;
        }

        const pLevel = m.planLevel || m.planSnapshot?.planLevel;
        if (pLevel === "branch" && branchIdNum != null) {
            const ids = Array.isArray(m.branchids)
                ? m.branchids.map(Number)
                : Array.isArray(m.planSnapshot?.branchids)
                    ? m.planSnapshot.branchids.map(Number)
                    : [];
            if (ids.length > 0 && !ids.includes(branchIdNum)) return false;
        }
        return true;
    });

    if (matched.length === 0) return null;

    // Prefer highest discount/tier rank if multiple active memberships exist
    matched.sort((a, b) => {
        const aVal = Number((a.benefits || a.planSnapshot?.benefits)?.discountValue || 0);
        const bVal = Number((b.benefits || b.planSnapshot?.benefits)?.discountValue || 0);
        return bVal - aVal;
    });
    return matched[0];
};

/**
 * Computes item-allowance savings for the current order respecting remaining period quotas.
 */
const computeAllowanceSavingsForOrder = ({
    items = [],
    itemAllowances = [],
    allowanceUsage = [],
    existingOrderAllowances = [],
    timeZone = "UTC",
    decimalPlaces = 2,
    nowDate = new Date(),
}) => {
    if (!Array.isArray(itemAllowances) || itemAllowances.length === 0 || !Array.isArray(items) || items.length === 0) {
        return { allowanceSavings: 0, redeemedAllowances: [] };
    }

    let totalAllowanceSavings = 0;
    const redeemedByKey = new Map();
    const remainingQtyByLine = items.map((item) => Math.max(1, Number(item.qty ?? item.quantity) || 1));
    const priorUsedRemainingByKey = new Map();

    for (const rule of itemAllowances) {
        const targetItemId = Number(rule.itemid);
        const maxPerPeriod = Math.max(0, Number(rule.maxQtyPerPeriod || 1));
        if (!Number.isFinite(targetItemId) || maxPerPeriod <= 0) continue;

        const period = String(rule.period || "monthly").toLowerCase();
        const periodKey = buildAllowancePeriodKey(period, timeZone, nowDate);
        const usageKey = `${targetItemId}::${periodKey}`;

        let consumedPrior = 0;
        if (period !== "per_visit") {
            if (!priorUsedRemainingByKey.has(usageKey)) {
                let dbUsed = getBucketUsedQty(allowanceUsage, targetItemId, periodKey);
                // Exclude qty already counted on the order currently being recalculated
                const existingOrderEntry = (existingOrderAllowances || []).find(
                    (ea) => Number(ea.itemid) === targetItemId && String(ea.periodKey || periodKey) === periodKey
                );
                if (existingOrderEntry) {
                    dbUsed = Math.max(0, dbUsed - Number(existingOrderEntry.qty || 0));
                }
                priorUsedRemainingByKey.set(usageKey, dbUsed);
            }
            const availablePrior = priorUsedRemainingByKey.get(usageKey) || 0;
            consumedPrior = Math.min(maxPerPeriod, availablePrior);
            priorUsedRemainingByKey.set(usageKey, Math.max(0, availablePrior - consumedPrior));
        }

        let remainingQuota = Math.max(0, maxPerPeriod - consumedPrior);
        if (remainingQuota <= 0) continue;

        let coveredQty = 0;
        let savedForRule = 0;

        for (let i = 0; i < items.length; i += 1) {
            if (remainingQuota <= 0) break;
            const item = items[i];
            if (Number(item.itemid ?? item.itemId) !== targetItemId) continue;

            const lineRemaining = remainingQtyByLine[i];
            if (lineRemaining <= 0) continue;

            const coverHere = Math.min(lineRemaining, remainingQuota);
            const unitPrice = parseFloat(item.price || 0);
            const saved = Math.max(0, unitPrice * coverHere);

            coveredQty += coverHere;
            savedForRule += saved;
            remainingQuota -= coverHere;
            remainingQtyByLine[i] -= coverHere;
        }

        if (coveredQty > 0) {
            const roundedRuleSave = parseFloat(savedForRule.toFixed(decimalPlaces));
            totalAllowanceSavings += roundedRuleSave;

            const existing = redeemedByKey.get(usageKey);
            if (existing) {
                existing.qty += coveredQty;
                existing.savedAmount = parseFloat((existing.savedAmount + roundedRuleSave).toFixed(decimalPlaces));
            } else {
                redeemedByKey.set(usageKey, {
                    itemid: targetItemId,
                    itemname: rule.itemname || items.find((i) => Number(i.itemid ?? i.itemId) === targetItemId)?.itemname || "",
                    qty: coveredQty,
                    periodKey,
                    savedAmount: roundedRuleSave,
                });
            }
        }
    }

    return {
        allowanceSavings: parseFloat(totalAllowanceSavings.toFixed(decimalPlaces)),
        redeemedAllowances: Array.from(redeemedByKey.values()),
    };
};

/**
 * Validates customer membership context and computes authoritative membership discounts,
 * allowance quotas, and monthly cap enforcement.
 */
const validateAndComputeMembershipBenefits = async ({
    ownerDbConnection,
    adminDb = null,
    ownerId = null,
    businessId,
    branchId,
    orderType = "",
    subtotalprice = 0,
    items = [],
    branchSetting = {},
    reqBody = {},
    customerId = null,
    customerPhone = "",
    memberCode = "",
    membershipId = null,
    timeZone = "UTC",
    decimalPlaces = 2,
    excludeOrderId = null,
    skipModuleCheck = false,
}) => {
    const explicitRequested = Boolean(String(memberCode || "").trim() || membershipId != null);

    if (!skipModuleCheck && adminDb && ownerId != null) {
        const enabled = await isOwnerModuleEnabled(adminDb, ownerId, "membership");
        if (!enabled) {
            return {
                valid: false,
                eligible: false,
                statusCode: 403,
                message: explicitRequested ? "Membership module is not enabled in this plan." : "",
            };
        }
    }

    const branchCurrency = await resolveBranchCurrencyCode(
        ownerDbConnection,
        branchId,
        reqBody?.currency || branchSetting?.currency || ""
    );

    const membership = await findActiveMembershipForCustomer({
        ownerDbConnection,
        ownerId,
        businessId,
        branchId,
        branchCurrency,
        customerId,
        customerPhone,
        memberCode,
        membershipId,
    });

    if (!membership) {
        return {
            valid: false,
            eligible: false,
            statusCode: 404,
            message: explicitRequested ? "Active membership was not found for this customer." : "",
        };
    }

    const nowMs = Date.now();
    if (membership.status !== "active") {
        return {
            valid: false,
            eligible: false,
            hasActiveMembership: membership.status === "paused",
            statusCode: 400,
            message: explicitRequested ? `Membership is currently ${membership.status}.` : "",
        };
    }
    if (membership.startDate && new Date(membership.startDate).getTime() > nowMs) {
        return {
            valid: false,
            eligible: false,
            hasActiveMembership: true,
            statusCode: 400,
            message: explicitRequested ? "Membership validity period has not started yet." : "",
        };
    }
    if (membership.endDate && new Date(membership.endDate).getTime() < nowMs) {
        const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);
        const nowIso = new Date().toISOString();
        const expiredDoc = await CustomerMembershipModel.findOneAndUpdate(
            { _id: membership._id, status: "active" },
            { $set: { status: "expired", updatedAt: nowIso } },
            { new: true }
        );
        if (expiredDoc) {
            await syncMembershipDocToCustomerDB(expiredDoc);
        } else if (membership.ownerid != null && membership.membershipid != null) {
            const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
            if (CustomerDBMembershipModel) {
                await CustomerDBMembershipModel.updateOne(
                    { ownerid: Number(membership.ownerid), membershipid: Number(membership.membershipid), status: "active" },
                    { $set: { status: "expired", updatedAt: nowIso } }
                );
            }
        }
        return {
            valid: false,
            eligible: false,
            statusCode: 400,
            message: explicitRequested ? "Membership has expired." : "",
        };
    }

    const { MembershipPlanModel, OrderModel } = getMembershipOrderModels(ownerDbConnection);
    const livePlan = await MembershipPlanModel.findOne({
        ownerid: Number(membership.ownerid),
        planid: Number(membership.planid),
    }).lean();

    if (livePlan && livePlan.status === false) {
        return {
            valid: false,
            eligible: false,
            hasActiveMembership: true,
            statusCode: 400,
            message: explicitRequested ? "This membership plan is currently inactive." : "",
        };
    }

    const storedPlanSource = membership.planSnapshot || membership;
    const hasStoredBenefits = Boolean(
        membership.benefits &&
        typeof membership.benefits === "object" &&
        Object.keys(membership.benefits).length > 0
    );
    const hasLegacySnapBenefits = Boolean(
        membership.planSnapshot?.benefits &&
        typeof membership.planSnapshot.benefits === "object" &&
        Object.keys(membership.planSnapshot.benefits).length > 0
    );
    let storedBenefits = hasStoredBenefits
        ? membership.benefits
        : (hasLegacySnapBenefits ? membership.planSnapshot.benefits : null);

    // Fallback to CustomerDB purchased membership record if OwnerDB doc lacks stored benefits or stacking flag
    if (!storedBenefits || storedBenefits.allowCouponStacking === undefined) {
        try {
            const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
            if (CustomerDBMembershipModel) {
                const custMem = await CustomerDBMembershipModel.findOne({
                    ownerid: Number(membership.ownerid),
                    membershipid: Number(membership.membershipid),
                })
                    .select("benefits")
                    .lean();
                if (custMem?.benefits && typeof custMem.benefits === "object" && Object.keys(custMem.benefits).length > 0) {
                    storedBenefits = {
                        ...custMem.benefits,
                        ...(storedBenefits || {}),
                        allowCouponStacking:
                            storedBenefits?.allowCouponStacking !== undefined
                                ? storedBenefits.allowCouponStacking
                                : custMem.benefits.allowCouponStacking,
                    };
                }
            }
        } catch {
            // ignore CustomerDB fallback lookup failure
        }
    }

    const planSource = {
        ...(livePlan || {}),
        ...storedPlanSource,
        planLevel: storedPlanSource.planLevel || livePlan?.planLevel || "business",
        branchids: Array.isArray(storedPlanSource.branchids) ? storedPlanSource.branchids : (livePlan?.branchids || []),
        ordertypes: Array.isArray(storedPlanSource.ordertypes) ? storedPlanSource.ordertypes : (livePlan?.ordertypes || []),
    };
    const benefits = {
        ...(livePlan?.benefits || {}),
        ...(storedBenefits || {}),
    };

    if (planSource.planLevel === "branch") {
        const allowedBranches = Array.isArray(planSource.branchids) ? planSource.branchids.map(Number) : [];
        if (allowedBranches.length > 0 && !allowedBranches.includes(Number(branchId))) {
            return {
                valid: false,
                eligible: false,
                hasActiveMembership: true,
                statusCode: 400,
                message: explicitRequested ? "This membership is not valid for this branch." : "",
            };
        }
    }

    const planCurrency = String(
        planSource.currency || membership.currency || membership.planSnapshot?.currency || ""
    )
        .trim()
        .toUpperCase();
    if (branchCurrency && planCurrency && planCurrency !== branchCurrency) {
        return {
            valid: false,
            eligible: false,
            hasActiveMembership: true,
            statusCode: 400,
            message: explicitRequested
                ? `This membership is valid for ${planCurrency} branches only (current branch uses ${branchCurrency}).`
                : "",
        };
    }

    const reqOrderTypeKey = normalizeOrderTypeKey(orderType);
    if (Array.isArray(planSource.ordertypes) && planSource.ordertypes.length > 0 && reqOrderTypeKey) {
        const allowedTypes = planSource.ordertypes.map(normalizeOrderTypeKey).filter(Boolean);
        if (allowedTypes.length > 0 && !allowedTypes.includes(reqOrderTypeKey)) {
            return {
                valid: false,
                eligible: false,
                hasActiveMembership: true,
                statusCode: 400,
                message: explicitRequested
                    ? `This membership is only valid for ${planSource.ordertypes.join(", ")} orders.`
                    : "",
            };
        }
    }

    const sub = Math.max(0, Number(subtotalprice) || 0);
    const minOrder = Number(benefits.minOrderAmount || 0);
    if (minOrder > 0 && sub < minOrder) {
        let message = "";
        if (explicitRequested) {
            const memberCurrencyConfig = buildMembershipCurrencyConfig(planSource, membership, decimalPlaces);
            const resolvedCurrency = await resolveCouponCurrencyConfig({
                ownerDbConnection,
                branchId,
                currencyConfig: memberCurrencyConfig,
                branchCurrencySymbol: branchSetting?.currencysymbol || "",
                decimalPlaces,
            });
            const formattedMinOrder = formatCouponMoney(minOrder, resolvedCurrency);
            message = `Minimum order amount of ${formattedMinOrder} is required to use this membership.`;
        }
        return {
            valid: false,
            eligible: false,
            hasActiveMembership: true,
            statusCode: 400,
            message,
        };
    }

    let existingOrderAllowances = [];
    if (excludeOrderId) {
        const existingOrd = await OrderModel.findOne({ _id: excludeOrderId }).select("membership").lean();
        if (existingOrd?.membership?.redeemedAllowances) {
            existingOrderAllowances = existingOrd.membership.redeemedAllowances;
        }
    }

    const itemAllowances = Array.isArray(membership.itemAllowances)
        ? membership.itemAllowances
        : (Array.isArray(membership.planSnapshot?.itemAllowances)
            ? membership.planSnapshot.itemAllowances
            : (livePlan?.itemAllowances || []));
    const { allowanceSavings, redeemedAllowances } = computeAllowanceSavingsForOrder({
        items,
        itemAllowances,
        allowanceUsage: membership.allowanceUsage || [],
        existingOrderAllowances,
        timeZone,
        decimalPlaces,
    });

    const discountableSub = Math.max(0, parseFloat((sub - allowanceSavings).toFixed(decimalPlaces)));
    const discountType = String(benefits.discountType || "percentage").toLowerCase();
    const discountValue = Number(benefits.discountValue || 0);
    const maxDiscountAmount = Number(benefits.maxDiscountAmount || 0);

    let orderDiscount = 0;
    if (discountableSub > 0 && discountValue > 0 && (discountType === "percentage" || discountType === "fixed")) {
        if (discountType === "percentage") {
            orderDiscount = discountableSub * (discountValue / 100);
            if (maxDiscountAmount > 0) {
                orderDiscount = Math.min(orderDiscount, maxDiscountAmount);
            }
        } else {
            orderDiscount = discountValue;
        }
        orderDiscount = parseFloat(Math.min(discountableSub, Math.max(0, orderDiscount)).toFixed(decimalPlaces));
    }

    const monthlyLimit = Number(benefits.monthlyDiscountLimit || 0);
    if (monthlyLimit > 0 && orderDiscount > 0) {
        const tz = timeZone && moment.tz.zone(timeZone) ? timeZone : "UTC";
        const currentMonthKey = moment().tz(tz).format("YYYY-MM");
        const excludeIdStr = excludeOrderId ? String(excludeOrderId) : "";

        const usedThisMonth = (membership.redemptionLogs || [])
            .filter((log) => {
                if (log.status !== "redeemed") return false;
                if (excludeIdStr && String(log.orderId || "") === excludeIdStr) return false;
                return log.redeemedAt && moment(log.redeemedAt).tz(tz).format("YYYY-MM") === currentMonthKey;
            })
            .reduce((sum, log) => sum + Number(log.discountamount || 0), 0);

        const remainingMonthly = Math.max(0, parseFloat((monthlyLimit - usedThisMonth).toFixed(decimalPlaces)));
        orderDiscount = Math.min(orderDiscount, remainingMonthly);
    }

    const totalDiscountAmount = parseFloat(Math.min(sub, orderDiscount + allowanceSavings).toFixed(decimalPlaces));
    const totalSavings = parseFloat(totalDiscountAmount.toFixed(decimalPlaces));

    const membershipSnapshot = {
        membershipid: Number(membership.membershipid),
        memberCode: membership.memberCode || "",
        planid: Number(membership.planid),
        planname: planSource.planname || membership.planname || membership.planSnapshot?.planname || "",
        badgeText: planSource.badgeText || membership.badgeText || membership.planSnapshot?.badgeText || "VIP",
        badgeColor: planSource.badgeColor || membership.badgeColor || membership.planSnapshot?.badgeColor || "#0d9488",
        discounttype: discountType,
        discountvalue: discountValue,
        maxdiscountamount: maxDiscountAmount,
        discountamount: orderDiscount,
        allowCouponStacking: Boolean(benefits.allowCouponStacking),
        allowanceSavings,
        redeemedAllowances,
    };

    return {
        valid: true,
        eligible: true,
        statusCode: 200,
        membership,
        plan: planSource,
        benefits,
        allowCouponStacking: Boolean(benefits.allowCouponStacking),
        orderDiscount,
        allowanceSavings,
        totalDiscountAmount,
        totalSavings,
        membershipSnapshot,
    };
};

/**
 * Atomically records a membership redemption (savings counter, order count, allowance usage, audit log).
 */
const redeemMembershipAtomic = async (ownerDbConnection, membership, benefitResult, logPayload = {}) => {
    if (!membership?._id || !benefitResult?.membershipSnapshot) {
        return { success: false, message: "Invalid membership reference." };
    }

    const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);
    const snap = benefitResult.membershipSnapshot;
    const nowIso = new Date().toISOString();
    const savedDelta = roundMoney(
        Number(snap.discountamount || 0) +
        Number(snap.allowanceSavings || 0)
    );

    const logEntry = {
        orderId: String(logPayload.orderId || ""),
        orderno: logPayload.orderno ?? null,
        branchid: logPayload.branchid ?? null,
        channel: normalizeChannelName(logPayload.channel || ""),
        discountamount: Number(snap.discountamount || 0),
        allowanceSavings: Number(snap.allowanceSavings || 0),
        ordertotal: Number(logPayload.ordertotal || 0),
        status: "redeemed",
        redeemedAt: nowIso,
        releasedAt: "",
    };

    const currentMember = await CustomerMembershipModel.findOne({
        _id: membership._id,
        status: "active",
    });
    if (!currentMember) {
        return { success: false, message: "Membership is not active." };
    }

    // Apply allowance quota increments cleanly for non-per_visit rules, consolidating duplicate (itemid, periodKey) rows
    const inferPeriodFromKey = (pk) => {
        const keyStr = String(pk || "").trim();
        if (keyStr === "per_visit") return "per_visit";
        if (keyStr.includes("-W")) return "weekly";
        if (/^\d{4}-\d{2}-\d{2}$/.test(keyStr)) return "daily";
        return "monthly";
    };
    const memberRules = Array.isArray(currentMember.itemAllowances)
        ? currentMember.itemAllowances
        : Array.isArray(currentMember.planSnapshot?.itemAllowances)
            ? currentMember.planSnapshot.itemAllowances
            : [];
    let usageArr = Array.isArray(currentMember.allowanceUsage) ? [...currentMember.allowanceUsage] : [];
    for (const usedAllowance of snap.redeemedAllowances || []) {
        if (!usedAllowance.periodKey || usedAllowance.periodKey === "per_visit") continue;
        const targetId = Number(usedAllowance.itemid);
        const targetKey = String(usedAllowance.periodKey);
        const targetPeriod = inferPeriodFromKey(targetKey);
        const matchingRules = memberRules.filter(
            (r) => Number(r.itemid) === targetId && String(r.period || "monthly").trim().toLowerCase() === targetPeriod
        );
        const bucketMaxFromRules = matchingRules.reduce(
            (sum, r) => sum + Math.max(1, Number(r.maxQtyPerPeriod || 1)),
            0
        );
        const fallbackRule = memberRules.find((r) => Number(r.itemid) === targetId) || {};
        const maxQtyPerPeriod = bucketMaxFromRules > 0
            ? bucketMaxFromRules
            : Math.max(1, Number(fallbackRule.maxQtyPerPeriod || 1));
        const period = targetPeriod || String(fallbackRule.period || "monthly").trim().toLowerCase() || "monthly";
        const itemname = usedAllowance.itemname || matchingRules[0]?.itemname || fallbackRule.itemname || "";

        const prevUsed = getBucketUsedQty(usageArr, targetId, targetKey);
        const existingRow = usageArr.find(
            (u) => Number(u?.itemid) === targetId && String(u?.periodKey || "") === targetKey
        );
        const baseObj = existingRow && typeof existingRow.toObject === "function" ? existingRow.toObject() : (existingRow || {});
        const nextUsed = prevUsed + Number(usedAllowance.qty || 0);
        const rowMax = Math.max(maxQtyPerPeriod, Number(existingRow?.maxQtyPerPeriod || 0), 1);

        usageArr = usageArr.filter(
            (u) => !(Number(u?.itemid) === targetId && String(u?.periodKey || "") === targetKey)
        );
        usageArr.push({
            ...baseObj,
            itemid: targetId,
            itemname: existingRow?.itemname || itemname,
            period: existingRow?.period || period,
            periodKey: targetKey,
            maxQtyPerPeriod: rowMax,
            usedQty: nextUsed,
            remainingQty: Math.max(0, rowMax - nextUsed),
        });
    }

    const updated = await CustomerMembershipModel.findOneAndUpdate(
        { _id: membership._id, status: "active" },
        {
            $inc: {
                totalSavedAmount: savedDelta,
                memberOrdersCount: 1,
            },
            $set: {
                allowanceUsage: usageArr,
                updatedAt: nowIso,
            },
            $push: {
                redemptionLogs: logEntry,
            },
        },
        { new: true }
    );

    if (!updated) {
        return { success: false, message: "Failed to reserve membership benefits." };
    }

    await syncMembershipDocToCustomerDB(updated);

    return {
        success: true,
        membership: updated,
        redeemedAt: nowIso,
    };
};

/**
 * Links a saved order document to a pre-save membership redemption audit entry.
 */
const linkMembershipRedemptionToOrder = async (ownerDbConnection, membershipid, redeemedAt, orderInfo = {}) => {
    if (!membershipid || !redeemedAt) return;
    const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);

    const updated = await CustomerMembershipModel.findOneAndUpdate(
        {
            membershipid: Number(membershipid),
            "redemptionLogs.redeemedAt": String(redeemedAt),
        },
        {
            $set: {
                "redemptionLogs.$.orderId": String(orderInfo.orderId || ""),
                "redemptionLogs.$.orderno": orderInfo.orderno ?? null,
                "redemptionLogs.$.ordertotal": Number(orderInfo.ordertotal) || 0,
            },
        },
        { new: true }
    );
    if (updated) {
        await syncMembershipDocToCustomerDB(updated);
    }
};

/**
 * Idempotently rolls back a membership redemption on order cancellation or pre-save failure.
 * Releases redeemed status, decrements savings/order counters cleanly, and restores period allowances.
 */
const releaseMembershipAtomic = async (ownerDbConnection, membershipRef, orderRef = {}) => {
    const plainRef =
        membershipRef && typeof membershipRef.toObject === "function"
            ? membershipRef.toObject()
            : membershipRef?._doc && typeof membershipRef._doc === "object"
                ? { ...membershipRef._doc }
                : membershipRef;

    if (!ownerDbConnection || (!plainRef?.membershipid && !plainRef?.memberCode)) {
        return false;
    }

    const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);
    const query = plainRef.membershipid
        ? { membershipid: Number(plainRef.membershipid) }
        : { memberCode: String(plainRef.memberCode).trim().toUpperCase() };

    const memberDoc = await CustomerMembershipModel.findOne(query);
    if (!memberDoc) return false;

    const logs = Array.isArray(memberDoc.redemptionLogs) ? memberDoc.redemptionLogs : [];
    const orderIdStr = orderRef.orderId ? String(orderRef.orderId) : "";
    const redeemedAtStr = orderRef.redeemedAt ? String(orderRef.redeemedAt) : "";

    let targetIdx = -1;
    if (orderIdStr) {
        targetIdx = logs.findIndex((l) => String(l.orderId || "") === orderIdStr && l.status === "redeemed");
    }
    if (targetIdx < 0 && redeemedAtStr) {
        targetIdx = logs.findIndex((l) => String(l.redeemedAt || "") === redeemedAtStr && l.status === "redeemed");
    }
    if (targetIdx < 0 && orderRef.orderno != null) {
        targetIdx = logs.findIndex(
            (l) =>
                Number(l.orderno) === Number(orderRef.orderno) &&
                (orderRef.branchid == null || Number(l.branchid) === Number(orderRef.branchid)) &&
                l.status === "redeemed"
        );
    }

    if (targetIdx < 0) return false;

    const log = logs[targetIdx];
    const nowIso = new Date().toISOString();
    log.status = "released";
    log.releasedAt = nowIso;

    const savedToRevert = roundMoney(
        Number(log.discountamount || 0) +
        Number(log.allowanceSavings || 0)
    );
    memberDoc.totalSavedAmount = Math.max(0, roundMoney(Number(memberDoc.totalSavedAmount || 0) - savedToRevert));
    memberDoc.memberOrdersCount = Math.max(0, Number(memberDoc.memberOrdersCount || 0) - 1);

    if (Array.isArray(plainRef.redeemedAllowances) && Array.isArray(memberDoc.allowanceUsage)) {
        let nextUsage = [...memberDoc.allowanceUsage];
        for (const usedAllowance of plainRef.redeemedAllowances) {
            if (!usedAllowance.periodKey || usedAllowance.periodKey === "per_visit") continue;
            const targetId = Number(usedAllowance.itemid);
            const targetKey = String(usedAllowance.periodKey);
            const matchingRows = nextUsage.filter(
                (u) => Number(u?.itemid) === targetId && String(u?.periodKey || "") === targetKey
            );
            if (matchingRows.length > 0) {
                const prevUsed = getBucketUsedQty(matchingRows, targetId, targetKey);
                const nextUsed = Math.max(0, prevUsed - Number(usedAllowance.qty || 0));
                const firstRow = matchingRows[0];
                const baseObj = typeof firstRow.toObject === "function" ? firstRow.toObject() : firstRow;
                const rowMax = matchingRows.reduce((m, u) => Math.max(m, Number(u?.maxQtyPerPeriod || 1)), 1);
                nextUsage = nextUsage.filter(
                    (u) => !(Number(u?.itemid) === targetId && String(u?.periodKey || "") === targetKey)
                );
                nextUsage.push({
                    ...baseObj,
                    usedQty: nextUsed,
                    remainingQty: Math.max(0, rowMax - nextUsed),
                });
            }
        }
        memberDoc.allowanceUsage = nextUsage;
        memberDoc.markModified("allowanceUsage");
    }

    memberDoc.markModified("redemptionLogs");
    memberDoc.updatedAt = nowIso;
    await memberDoc.save();
    await syncMembershipDocToCustomerDB(memberDoc);
    return true;
};

/**
 * Formats stored reservation `membership` metadata (planname, badgeText, badgeColor, priorityReservation)
 * directly from the reservation document without querying CustomerMembership.
 */
const formatStoredReservationMembership = (reservationOrList) => {
    const normalizeOne = (r) => {
        const plain = typeof r?.toObject === "function" ? r.toObject() : { ...r };
        const m = plain.membership;
        const hasStoredVip = Boolean(m && (m.planname || m.badgeText || m.priorityReservation));
        plain.membership = hasStoredVip
            ? {
                planname: m.planname || "",
                badgeText: m.badgeText || "VIP",
                badgeColor: m.badgeColor || "#0d9488",
                priorityReservation: Boolean(m.priorityReservation),
            }
            : null;
        return plain;
    };

    if (Array.isArray(reservationOrList)) {
        return reservationOrList.map(normalizeOne);
    }
    return reservationOrList ? normalizeOne(reservationOrList) : reservationOrList;
};

/**
 * Resolves `allowCouponStacking` for an applied/purchased membership from its purchased
 * `CustomerMembership` record (OwnerDB then CustomerDB), falling back to live `MembershipPlan`
 * only if no stored flag exists.
 */
const resolveMembershipAllowCouponStacking = async ({
    ownerDbConnection,
    membership = null,
    ownerId = null,
} = {}) => {
    if (!membership || (!membership.membershipid && !membership.planid && !membership.memberCode)) {
        return false;
    }

    const memIdNum = membership.membershipid != null ? Number(membership.membershipid) : null;
    if (ownerDbConnection && Number.isFinite(memIdNum)) {
        const { CustomerMembershipModel } = getMembershipOrderModels(ownerDbConnection);
        const purchasedDoc = await CustomerMembershipModel.findOne({ membershipid: memIdNum })
            .select("ownerid benefits planSnapshot")
            .lean();
        const storedFlag =
            purchasedDoc?.benefits?.allowCouponStacking ??
            purchasedDoc?.planSnapshot?.benefits?.allowCouponStacking;
        if (typeof storedFlag === "boolean") {
            return storedFlag;
        }
        try {
            const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
            if (CustomerDBMembershipModel) {
                const resolvedOwnerId = ownerId ?? purchasedDoc?.ownerid ?? membership.ownerid ?? null;
                const custFilter = {
                    membershipid: memIdNum,
                    ...(resolvedOwnerId != null ? { ownerid: Number(resolvedOwnerId) } : {}),
                };
                const custDoc = await CustomerDBMembershipModel.findOne(custFilter)
                    .select("benefits")
                    .lean();
                if (typeof custDoc?.benefits?.allowCouponStacking === "boolean") {
                    return custDoc.benefits.allowCouponStacking;
                }
            }
        } catch {
            // ignore CustomerDB fallback lookup failure
        }
    }

    if (typeof membership.benefits?.allowCouponStacking === "boolean") {
        return membership.benefits.allowCouponStacking;
    }
    if (typeof membership.planSnapshot?.benefits?.allowCouponStacking === "boolean") {
        return membership.planSnapshot.benefits.allowCouponStacking;
    }

    const planIdNum = membership.planid != null ? Number(membership.planid) : null;
    if (ownerDbConnection && Number.isFinite(planIdNum)) {
        const { MembershipPlanModel } = getMembershipOrderModels(ownerDbConnection);
        const memberPlan = await MembershipPlanModel.findOne({ planid: planIdNum })
            .select("benefits")
            .lean();
        if (typeof memberPlan?.benefits?.allowCouponStacking === "boolean") {
            return memberPlan.benefits.allowCouponStacking;
        }
    }

    return Boolean(membership.allowCouponStacking);
};

module.exports = {
    findActiveMembershipForCustomer,
    validateAndComputeMembershipBenefits,
    redeemMembershipAtomic,
    linkMembershipRedemptionToOrder,
    releaseMembershipAtomic,
    formatStoredReservationMembership,
    resolveMembershipAllowCouponStacking,
};