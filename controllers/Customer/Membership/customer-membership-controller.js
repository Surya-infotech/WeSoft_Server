const QRCode = require("qrcode");
const moment = require("moment-timezone");
const CustomerDateTime = require("../../../models/Customer/Setting/datetime-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Customer = require("../../../models/UserType/customer-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const BranchSettingSchema = require("../../../models/Owner/Main/branchsetting-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const OrderSchema = require("../../../models/Owner/Home/Order-model");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const {
    resolveAdminConnection,
    getOwnerActiveModules,
    getOwnerPlanLimit,
} = require("../../../utils/subscriptionModuleHelper");
const {
    resolveGatewayCredentials,
    createGatewaySession,
    verifyAndCapturePayment,
} = require("../../../utils/paymentGatewayService");
const { resolveTenantCurrencyMeta } = require("../../../utils/currencyMetaHelper");
const {
    getMembershipModels,
    normalizePhoneDigits,
    isPlanCurrencyCompatible,
    computeDurationDays,
    computeEndDateIso,
    buildBusinessBranchNameMap,
    buildOwnerTaxMap,
    resolvePlanTaxesList,
    buildPlanSnapshot,
    computeAllowanceBreakdown,
    buildAllowanceUsageEntries,
    resolveOwnerTimeZone,
    getNextNumericId,
    generateUniqueMemberCode,
    resolveActiveFiscalYearId,
    resolveDefaultBranchForBusiness,
    resolveMemberTaxBreakdown,
    syncMembershipLifecycleStates,
    finalizeMembershipTransaction,
    getCustomerDBMembershipModel,
    syncMembershipDocToCustomerDB,
} = require("../../../utils/membershipHelpers");
const {
    validateAndComputeMembershipBenefits,
} = require("../../../utils/membershipValidator");
const { normalizeOrderTypeKey } = require("../../../utils/couponValidator");
const { formatCurrencyAmount } = require("../../../utils/signupEmailService");
const {
    ensurePaymentTransactionPartialIndex,
    buildStripeAndPaypalReturnUrls,
    generateTransactionRef,
    getRequestBaseUrl,
    isValidObjectIdString,
} = require("../Payment/payment-checkout-controller");

const getModel = (conn, name, schema) => conn.models[name] || conn.model(name, schema);

const resolveCustomerRecord = async (customerIdParam) => {
    if (!customerIdParam) return null;
    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    if (!customerDbConnection) return null;
    const CustomerModel = Customer(customerDbConnection);
    const trimmed = String(customerIdParam).trim();
    const query = isValidObjectIdString(trimmed)
        ? { _id: trimmed }
        : Number.isFinite(Number(trimmed))
            ? { customerid: Number(trimmed) }
            : null;
    if (!query) return null;
    return CustomerModel.findOne(query).lean();
};

const resolveBranchCurrencyMeta = async (ownerDbConnection, ownerId, businessId, branchIdParam = null, adminDb = null) => {
    const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);
    let branchDoc = null;
    if (branchIdParam) {
        const isObjId = isValidObjectIdString(branchIdParam);
        const bQuery = isObjId
            ? { _id: String(branchIdParam).trim(), businessid: Number(businessId) }
            : Number.isFinite(Number(branchIdParam))
                ? { branchid: Number(branchIdParam), businessid: Number(businessId) }
                : null;
        if (bQuery) {
            branchDoc = await BranchModel.findOne(bQuery).lean();
        }
        if (!branchDoc && isObjId && adminDb) {
            const adminBranch = await Branch_Admin(adminDb)
                .findOne({ _id: String(branchIdParam).trim(), businessid: Number(businessId) })
                .lean();
            if (adminBranch?.branchid != null) {
                branchDoc = await BranchModel.findOne({
                    branchid: Number(adminBranch.branchid),
                    businessid: Number(businessId),
                }).lean();
            }
        }
    }
    if (!branchDoc) {
        branchDoc = await BranchModel.findOne({ ownerid: Number(ownerId), businessid: Number(businessId), status: true })
            .sort({ branchid: 1 })
            .lean();
    }
    return {
        branchDoc,
        branchId: branchDoc ? Number(branchDoc.branchid) : null,
        currency: String(branchDoc?.currency || "USD").toUpperCase(),
        currencysymbol: branchDoc?.currencysymbol || "$",
        currencyposition: branchDoc?.currencyposition || "before",
        decimal: Number.isFinite(Number(branchDoc?.decimal)) ? Number(branchDoc.decimal) : 2,
        thousandseparator: branchDoc?.thousandseparator || ",",
        decimalseparator: branchDoc?.decimalseparator || ".",
    };
};

const computeRemainingAllowances = (membership, timeZone = "UTC") => {
    return computeAllowanceBreakdown({ membership, timeZone });
};

const DEFAULT_CUSTOMER_DATETIME = {
    dateformat: "DD/MM/YYYY",
    timeformat: "hh:mm A",
    timezone: "Asia/Kolkata",
};

const normalizeMomentDateFormat = (fmt) => {
    if (!fmt || typeof fmt !== "string") return DEFAULT_CUSTOMER_DATETIME.dateformat;
    return fmt
        .replace(/yyyy/g, "YYYY")
        .replace(/yy/g, "YY")
        .replace(/dd/g, "DD");
};

const resolveCustomerDateTimeSettings = async (customerOrId = null) => {
    const resolved = { ...DEFAULT_CUSTOMER_DATETIME };
    try {
        let numericCustomerId = null;
        if (customerOrId && typeof customerOrId === "object") {
            if (customerOrId.customerid != null && Number.isFinite(Number(customerOrId.customerid))) {
                numericCustomerId = Number(customerOrId.customerid);
            }
        } else if (customerOrId != null && customerOrId !== "" && Number.isFinite(Number(customerOrId))) {
            numericCustomerId = Number(customerOrId);
        }

        if (numericCustomerId == null && customerOrId != null) {
            const customer = await resolveCustomerRecord(customerOrId?._id || customerOrId);
            if (customer && Number.isFinite(Number(customer.customerid))) {
                numericCustomerId = Number(customer.customerid);
            }
        }

        if (numericCustomerId != null) {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                const DateTimeModel = CustomerDateTime(customerDbConnection);
                const dt = await DateTimeModel.findOne({ customerid: numericCustomerId }).lean();
                if (dt) {
                    if (dt.dateformat || dt.dateFormat) {
                        resolved.dateformat = normalizeMomentDateFormat(dt.dateformat || dt.dateFormat);
                    }
                    if (dt.timeformat || dt.timeFormat) {
                        resolved.timeformat = String(dt.timeformat || dt.timeFormat).trim();
                    }
                    const rawTz = String(dt.timezone || dt.timeZone || "").trim();
                    if (rawTz && moment.tz.zone(rawTz)) {
                        resolved.timezone = rawTz;
                    }
                }
            }
        }
    } catch (err) {
        console.warn("Unable to resolve customer datetime settings:", err.message);
    }
    return resolved;
};

const formatDateBySettings = (value, settings = DEFAULT_CUSTOMER_DATETIME, includeTime = false) => {
    if (!value) return "";
    const m = moment(value);
    if (!m.isValid()) return String(value);
    const tz = settings?.timezone && moment.tz.zone(settings.timezone)
        ? settings.timezone
        : DEFAULT_CUSTOMER_DATETIME.timezone;
    const dateFmt = normalizeMomentDateFormat(settings?.dateformat || DEFAULT_CUSTOMER_DATETIME.dateformat);
    const timeFmt = settings?.timeformat || DEFAULT_CUSTOMER_DATETIME.timeformat;
    const formatStr = includeTime ? `${dateFmt} ${timeFmt}` : dateFmt;
    return m.tz(tz).format(formatStr);
};

const buildMemberCardPayload = async ({
    membership,
    business = null,
    currencyMeta = null,
    timeZone = "UTC",
    dateTimeSettings = null,
}) => {
    const plain = typeof membership?.toObject === "function" ? membership.toObject() : { ...membership };
    const legacySnap = plain.planSnapshot && typeof plain.planSnapshot === "object" ? plain.planSnapshot : null;
    if (legacySnap) {
        for (const [key, val] of Object.entries(legacySnap)) {
            if (plain[key] === undefined) {
                plain[key] = val;
            }
        }
    }

    const dtSettings = dateTimeSettings || (
        plain.customerid != null
            ? await resolveCustomerDateTimeSettings({ customerid: plain.customerid })
            : { ...DEFAULT_CUSTOMER_DATETIME }
    );

    const paymentHistory = Array.isArray(plain.paymentHistory)
        ? plain.paymentHistory.map((row) => ({
            ...row,
            paidAtFormatted: row?.paidAt ? formatDateBySettings(row.paidAt, dtSettings, false) : "",
            paidAtDateTimeFormatted: row?.paidAt ? formatDateBySettings(row.paidAt, dtSettings, true) : "",
        }))
        : plain.paymentHistory;

    const redemptionLogs = Array.isArray(plain.redemptionLogs)
        ? plain.redemptionLogs.map((log) => ({
            ...log,
            redeemedAtFormatted: log?.redeemedAt ? formatDateBySettings(log.redeemedAt, dtSettings, false) : "",
            redeemedAtDateTimeFormatted: log?.redeemedAt ? formatDateBySettings(log.redeemedAt, dtSettings, true) : "",
        }))
        : plain.redemptionLogs;

    let qrCodeDataUrl = "";
    if (plain.memberCode) {
        try {
            qrCodeDataUrl = await QRCode.toDataURL(String(plain.memberCode), {
                width: 220,
                margin: 1,
                color: { dark: "#0f172a", light: "#ffffff" },
            });
        } catch {
            qrCodeDataUrl = "";
        }
    }

    return {
        ...plain,
        paymentHistory,
        redemptionLogs,
        businessname: business?.businessname || plain.businessname || "",
        businessImageUrl: business?.imageUrl || "",
        currency: plain.currency || currencyMeta?.currency || "USD",
        currencysymbol: plain.currencysymbol || currencyMeta?.currencysymbol || "$",
        currencyposition: plain.currencyposition || currencyMeta?.currencyposition || "before",
        decimal: plain.decimal ?? currencyMeta?.decimal ?? 2,
        thousandseparator: plain.thousandseparator || currencyMeta?.thousandseparator || ",",
        decimalseparator: plain.decimalseparator || currencyMeta?.decimalseparator || ".",
        dateTimeSettings: dtSettings,
        startDateFormatted: plain.startDate ? formatDateBySettings(plain.startDate, dtSettings, false) : "",
        startDateTimeFormatted: plain.startDate ? formatDateBySettings(plain.startDate, dtSettings, true) : "",
        endDateFormatted: plain.endDate ? formatDateBySettings(plain.endDate, dtSettings, false) : "",
        endDateTimeFormatted: plain.endDate ? formatDateBySettings(plain.endDate, dtSettings, true) : "",
        pausedAtFormatted: plain.pausedAt ? formatDateBySettings(plain.pausedAt, dtSettings, false) : "",
        pausedAtDateTimeFormatted: plain.pausedAt ? formatDateBySettings(plain.pausedAt, dtSettings, true) : "",
        cancelledAtFormatted: plain.cancelledAt ? formatDateBySettings(plain.cancelledAt, dtSettings, false) : "",
        cancelledAtDateTimeFormatted: plain.cancelledAt ? formatDateBySettings(plain.cancelledAt, dtSettings, true) : "",
        qrCodeDataUrl,
        remainingAllowances: computeRemainingAllowances(plain, timeZone),
        isCurrencyCompatible: isPlanCurrencyCompatible(
            plain.currency || currencyMeta?.currency,
            currencyMeta?.currency || ""
        ),
        activeBranchCurrency: currencyMeta?.currency || "",
    };
};

const filterFrontendPlans = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    branchId = null,
    branchCurrency = "",
}) => {
    const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
    const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);

    const [plans, branches, memberCounts, taxMap] = await Promise.all([
        MembershipPlanModel.find({
            ownerid: Number(ownerId),
            businessid: Number(businessId),
            status: true,
        })
            .sort({ sortOrder: 1, tierRank: 1, planid: 1 })
            .lean(),
        BranchModel.find({ ownerid: Number(ownerId), businessid: Number(businessId), status: true })
            .select("branchid branchname address cityname currency")
            .lean(),
        CustomerMembershipModel.aggregate([
            { $match: { ownerid: Number(ownerId), businessid: Number(businessId), status: "active" } },
            { $group: { _id: "$planid", count: { $sum: 1 } } },
        ]),
        buildOwnerTaxMap(ownerDbConnection, ownerId),
    ]);

    const branchMap = new Map(branches.map((b) => [Number(b.branchid), b.branchname]));
    const countMap = new Map(memberCounts.map((c) => [Number(c._id), c.count]));
    const branchIdNum = branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null;
    const cleanBranchCurr = String(branchCurrency || "").trim().toUpperCase();

    return plans
        .filter((plan) => {
            if (cleanBranchCurr && !isPlanCurrencyCompatible(plan.currency, cleanBranchCurr)) {
                return false;
            }
            if (
                branchIdNum != null &&
                plan.planLevel === "branch" &&
                Array.isArray(plan.branchids) &&
                plan.branchids.length > 0 &&
                !plan.branchids.map(Number).includes(branchIdNum)
            ) {
                return false;
            }
            return true;
        })
        .map((plan) => {
            const matchingCurrencyBranches = branches.filter((b) =>
                isPlanCurrencyCompatible(plan.currency, b.currency)
            );
            return {
                ...plan,
                taxes: resolvePlanTaxesList({ plan, taxMap }),
                activeMemberCount: countMap.get(Number(plan.planid)) || 0,
                eligibleBranches:
                    plan.planLevel === "branch" && Array.isArray(plan.branchids) && plan.branchids.length > 0
                        ? plan.branchids.map((id) => ({ branchid: Number(id), branchname: branchMap.get(Number(id)) || "" }))
                        : matchingCurrencyBranches.map((b) => ({ branchid: Number(b.branchid), branchname: b.branchname })),
            };
        });
};

const findCustomerMembershipForBusiness = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    customerId = null,
    customerPhone = "",
    statuses = ["active", "expired"],
}) => {
    const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
    await syncMembershipLifecycleStates(CustomerMembershipModel, ownerId);

    const orConditions = [];
    if (customerId != null && Number.isFinite(Number(customerId))) {
        orConditions.push({ customerid: Number(customerId) });
    }
    const digits = normalizePhoneDigits(customerPhone);
    if (digits.length >= 6) {
        const tail = digits.slice(-10);
        orConditions.push({ customerphone: { $regex: new RegExp(`${tail}$`) } });
    }
    if (orConditions.length === 0) return [];

    return CustomerMembershipModel.find({
        ownerid: Number(ownerId),
        businessid: Number(businessId),
        status: { $in: statuses },
        $or: orConditions,
    })
        .sort({ createdAt: -1, membershipid: -1 })
        .lean();
};

const resolveWebsiteContext = async (req, branchIdParam = null) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const subdomain = String(req.headers["x-subdomain"] || req.query.subdomain || "").trim().toLowerCase();
    if (!subdomain) return { errorStatus: 400, errorMessage: "Subdomain is required (x-subdomain header)." };

    const business = await Business_Admin(adminDb).findOne({ subdomain }).lean();
    if (!business) return { errorStatus: 404, errorMessage: "Business not found for this subdomain." };

    const owner = await Owner(adminDb).findOne({ ownerid: business.ownerid }).lean();
    if (!owner || !owner.dbName) return { errorStatus: 404, errorMessage: "Owner database not found." };

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const { modules } = await getOwnerActiveModules(adminDb, owner.ownerid);
    const enabled = modules?.membership === true;

    const currencyMeta = await resolveBranchCurrencyMeta(
        ownerDbConnection,
        owner.ownerid,
        business.businessid,
        branchIdParam,
        adminDb
    );

    const MiscSettingModel = getModel(ownerDbConnection, "MiscSetting", MiscSettingSchema);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).lean();

    return {
        adminDb,
        owner,
        business,
        ownerDbConnection,
        enabled,
        modules,
        currencyMeta,
        timeZone: miscSetting?.timeZone || "UTC",
    };
};

const resolveCustomerContext = async (req, { ownerIdParam = null, businessIdParam = null, branchIdParam = null } = {}) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    let owner = null;
    let resolvedBusinessId = businessIdParam != null && Number.isFinite(Number(businessIdParam))
        ? Number(businessIdParam)
        : null;
    let resolvedBranchDoc = null;

    if (branchIdParam) {
        const branchQuery = isValidObjectIdString(branchIdParam)
            ? { _id: String(branchIdParam).trim() }
            : Number.isFinite(Number(branchIdParam))
                ? { branchid: Number(branchIdParam) }
                : null;
        if (branchQuery) {
            const adminBranch = await Branch_Admin(adminDb).findOne(branchQuery).lean();
            if (adminBranch) {
                owner = await Owner(adminDb).findOne({ ownerid: adminBranch.ownerid }).lean();
                resolvedBusinessId = resolvedBusinessId ?? Number(adminBranch.businessid);
                resolvedBranchDoc = adminBranch;
            }
        }
    }

    if (!owner && ownerIdParam != null) {
        const ownerQuery = isValidObjectIdString(ownerIdParam)
            ? { _id: String(ownerIdParam).trim() }
            : Number.isFinite(Number(ownerIdParam))
                ? { ownerid: Number(ownerIdParam) }
                : null;
        if (ownerQuery) owner = await Owner(adminDb).findOne(ownerQuery).lean();
    }

    if (!owner || !owner.dbName) return { errorStatus: 404, errorMessage: "Owner database not found." };
    if (resolvedBusinessId == null) return { errorStatus: 400, errorMessage: "Valid businessId or branchId is required." };

    const [business, modulesRes] = await Promise.all([
        Business_Admin(adminDb).findOne({ ownerid: owner.ownerid, businessid: resolvedBusinessId }).lean(),
        getOwnerActiveModules(adminDb, owner.ownerid),
    ]);

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const enabled = modulesRes?.modules?.membership === true;
    const currencyMeta = await resolveBranchCurrencyMeta(
        ownerDbConnection,
        owner.ownerid,
        resolvedBusinessId,
        resolvedBranchDoc?.branchid || branchIdParam,
        adminDb
    );

    const MiscSettingModel = getModel(ownerDbConnection, "MiscSetting", MiscSettingSchema);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).lean();

    return {
        adminDb,
        owner,
        business: business || { ownerid: owner.ownerid, businessid: resolvedBusinessId },
        ownerDbConnection,
        enabled,
        modules: modulesRes?.modules || {},
        currencyMeta,
        timeZone: miscSetting?.timeZone || "UTC",
    };
};

const formatPlanCurrency = (amount, planDoc = null, currencyMeta = null) => {
    const base = planDoc?.currencysymbol ? planDoc : (currencyMeta || {});
    const rawPos = String(base.currencyposition || "left").trim().toLowerCase();
    const currencyposition = rawPos === "before" ? "left" : rawPos === "after" ? "right" : rawPos;
    return formatCurrencyAmount(amount, {
        currencysymbol: base.currencysymbol || "$",
        currencyposition,
        decimal: base.decimal ?? 2,
        thousandseparator: base.thousandseparator || ",",
        decimalseparator: base.decimalseparator || ".",
    });
};

const verifyCustomerTierPlanEligibility = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    planDoc,
    customer,
    currencyMeta = null,
}) => {
    if (planDoc.planType === "paid") {
        return { eligible: true };
    }
    const digits = normalizePhoneDigits(customer.phone || "");
    const tail = digits.slice(-10);
    const OrderModel = getModel(ownerDbConnection, "Order", OrderSchema);
    const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);

    const lookbackDays = Number(planDoc.lookbackDays || 0);
    const cutoffIso = lookbackDays > 0
        ? new Date(Date.now() - lookbackDays * 86400 * 1000).toISOString()
        : "";

    const customerMatch = [{ customerid: Number(customer.customerid) }];
    if (tail.length >= 6) customerMatch.push({ phone: { $regex: new RegExp(`${tail}$`) } });

    let branchScopeFilter = {};
    if (planDoc.planLevel === "branch" && Array.isArray(planDoc.branchids) && planDoc.branchids.length > 0) {
        branchScopeFilter = { branchid: { $in: planDoc.branchids.map(Number) } };
    } else if (planDoc.currency) {
        const matchingBranches = await BranchModel.find({
            ownerid: Number(ownerId),
            businessid: Number(businessId),
        })
            .select("branchid currency")
            .lean();
        const matchingIds = matchingBranches
            .filter((b) => isPlanCurrencyCompatible(planDoc.currency, b.currency))
            .map((b) => Number(b.branchid))
            .filter(Number.isFinite);
        if (matchingIds.length > 0) {
            branchScopeFilter = { branchid: { $in: matchingIds } };
        }
    }

    const matchQuery = {
        ownerid: Number(ownerId),
        businessid: Number(businessId),
        orderstatus: { $nin: ["Cancelled", "Rejected"] },
        ...branchScopeFilter,
        $or: customerMatch,
        ...(cutoffIso ? { createdAt: { $gte: cutoffIso } } : {}),
    };

    const statsAgg = await OrderModel.aggregate([
        { $match: matchQuery },
        { $group: { _id: null, totalSpend: { $sum: { $ifNull: ["$totalprice", 0] } }, orderCount: { $sum: 1 } } },
    ]);
    const stats = statsAgg[0] || { totalSpend: 0, orderCount: 0 };

    if (planDoc.planType === "tier_spend") {
        const minSpend = Number(planDoc.minSpend || 0);
        if (stats.totalSpend < minSpend) {
            return {
                eligible: false,
                message: `This tier requires ${formatPlanCurrency(minSpend, planDoc, currencyMeta)} in completed orders (your spend: ${formatPlanCurrency(stats.totalSpend, planDoc, currencyMeta)}).`,
            };
        }
    } else if (planDoc.planType === "tier_visits") {
        const minOrders = Number(planDoc.minOrders || 0);
        if (stats.orderCount < minOrders) {
            return {
                eligible: false,
                message: `This tier requires ${minOrders} completed visits (your orders: ${stats.orderCount}).`,
            };
        }
    }
    return { eligible: true };
};

const formatMembershipDateLabel = (iso) => {
    if (!iso) return "";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(iso);
    return dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

/**
 * Expires overdue passes and promotes due scheduled passes first, then determines
 * whether a new purchase activates immediately, renews early, or queues after the active plan.
 */
const resolveCustomerPurchasePolicy = async ({
    CustomerMembershipModel,
    ownerId,
    businessId,
    customerId,
    planDoc,
}) => {
    await syncMembershipLifecycleStates(CustomerMembershipModel, ownerId);

    const [activeCandidates, scheduledCandidates] = await Promise.all([
        CustomerMembershipModel.find({
            ownerid: Number(ownerId),
            businessid: Number(businessId),
            customerid: Number(customerId),
            status: "active",
        }).lean(),
        CustomerMembershipModel.find({
            ownerid: Number(ownerId),
            businessid: Number(businessId),
            customerid: Number(customerId),
            status: "scheduled",
        }).lean(),
    ]);

    const activeDoc =
        activeCandidates.find((m) =>
            isPlanCurrencyCompatible(planDoc?.currency, m.currency || m.planSnapshot?.currency)
        ) || null;
    const scheduledDoc =
        scheduledCandidates.find((m) =>
            isPlanCurrencyCompatible(planDoc?.currency, m.currency || m.planSnapshot?.currency)
        ) || null;

    if (!activeDoc) {
        return { mode: "new", activeDoc: null, scheduledDoc: null };
    }

    const activePlanLabel = activeDoc.planname || activeDoc.planSnapshot?.planname || "your current plan";
    if (!activeDoc.endDate) {
        return {
            errorStatus: 400,
            errorMessage: `You already have an active Lifetime membership (${activePlanLabel}).`,
        };
    }

    const durationDays = computeDurationDays(planDoc.planType, planDoc.billingCycle, planDoc.durationDays);
    if (Number(activeDoc.planid) === Number(planDoc.planid)) {
        if (planDoc.planType !== "paid" || durationDays <= 0) {
            return {
                errorStatus: 400,
                errorMessage: `You already have ${activePlanLabel} active until ${formatMembershipDateLabel(activeDoc.endDate)}.`,
            };
        }
        return { mode: "renew", activeDoc, scheduledDoc };
    }

    if (scheduledDoc) {
        const queuedName = scheduledDoc.planname || scheduledDoc.planSnapshot?.planname || "another plan";
        const startsOn = formatMembershipDateLabel(scheduledDoc.startDate);
        return {
            errorStatus: 400,
            errorMessage: `You already have an upcoming membership (${queuedName} starting on ${startsOn}).`,
        };
    }

    return { mode: "queue", activeDoc, scheduledDoc: null };
};

const activateFreeOrTierMembership = async ({
    adminDb,
    owner,
    ownerDbConnection,
    business,
    branchId,
    customer,
    planDoc,
    channel,
    timeZone = "UTC",
}) => {
    const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
    const nowIso = new Date().toISOString();

    const policy = await resolveCustomerPurchasePolicy({
        CustomerMembershipModel,
        ownerId: owner.ownerid,
        businessId: business.businessid,
        customerId: customer.customerid,
        planDoc,
    });
    if (policy.errorStatus) return policy;

    const isQueued = policy.mode === "queue" && policy.activeDoc?.endDate;
    if (!isQueued) {
        const memberLimit = await getOwnerPlanLimit(adminDb, owner.ownerid, "memberships");
        if (memberLimit != null && Number(memberLimit) >= 0) {
            const activeCount = await CustomerMembershipModel.countDocuments({
                ownerid: Number(owner.ownerid),
                status: "active",
            });
            if (activeCount >= Number(memberLimit)) {
                return { errorStatus: 403, errorMessage: "Active membership capacity reached for this business." };
            }
        }
    }

    const durationDays = computeDurationDays(planDoc.planType, planDoc.billingCycle, planDoc.durationDays);
    const startDate = isQueued ? policy.activeDoc.endDate : nowIso;
    const endDate = durationDays > 0 ? computeEndDateIso(startDate, durationDays) : null;
    const resolvedBusinessName = business.businessname || planDoc.businessname || "";
    const [nextId, memberCode, resolvedBranchDoc, branchMap, taxMap] = await Promise.all([
        getNextNumericId(CustomerMembershipModel, "membershipid"),
        generateUniqueMemberCode(CustomerMembershipModel, resolvedBusinessName),
        resolveDefaultBranchForBusiness(
            ownerDbConnection,
            business.businessid,
            branchId,
            planDoc.currency || null
        ),
        buildBusinessBranchNameMap(ownerDbConnection, business.businessid),
        buildOwnerTaxMap(ownerDbConnection, owner.ownerid),
    ]);
    const resolvedBranchId = resolvedBranchDoc?.branchid != null ? Number(resolvedBranchDoc.branchid) : null;

    const planFields = buildPlanSnapshot(planDoc, branchMap, taxMap);
    const membership = await CustomerMembershipModel.create({
        membershipid: nextId,
        memberCode,
        ownerid: Number(owner.ownerid),
        businessid: Number(business.businessid),
        businessname: business.businessname || planDoc.businessname || "",
        branchid: Number.isFinite(resolvedBranchId) ? resolvedBranchId : null,
        branchname: resolvedBranchDoc?.branchname || "",
        customerid: Number(customer.customerid),
        customername: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || "Member",
        customerphone: normalizePhoneDigits(customer.phone || ""),
        customeremail: customer.email || "",
        ...planFields,
        planid: Number(planDoc.planid),
        status: isQueued ? "scheduled" : "active",
        enrollmentChannel: channel,
        startDate,
        endDate,
        gatewayProvider: "free",
        paymentHistory: [],
        allowanceUsage: buildAllowanceUsageEntries({
            itemAllowances: planFields.itemAllowances,
            timeZone: timeZone || "UTC",
            baseDate: new Date(startDate),
        }),
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    await syncMembershipDocToCustomerDB(membership);

    const message = isQueued
        ? `Your new plan will start automatically on ${formatMembershipDateLabel(startDate)} when your ${policy.activeDoc.planname || policy.activeDoc.planSnapshot?.planname || "current plan"} ends.`
        : "Membership activated successfully.";

    return { membership, message };
};

const createMembershipCheckoutSessionShared = async ({
    req,
    ctx,
    customer,
    planId,
    provider,
    channel,
    branchIdParam = null,
    idempotencyKey = "",
}) => {
    const { owner, business, ownerDbConnection, enabled, currencyMeta } = ctx;
    if (!enabled) {
        return { errorStatus: 403, errorMessage: "Membership module is not active for this restaurant." };
    }

    const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
    const planDoc = await MembershipPlanModel.findOne({
        ownerid: Number(owner.ownerid),
        businessid: Number(business.businessid),
        planid: Number(planId),
        status: true,
    }).lean();
    if (!planDoc) {
        return { errorStatus: 404, errorMessage: "Membership plan not found or inactive." };
    }

    const planCurrCheck = String(planDoc.currency || "").trim().toUpperCase();
    const branchCurrCheck = String(currencyMeta?.currency || "").trim().toUpperCase();
    if (!isPlanCurrencyCompatible(planCurrCheck, branchCurrCheck)) {
        return {
            errorStatus: 400,
            errorMessage: `This membership plan is valid for ${planCurrCheck} branches only (current branch uses ${branchCurrCheck}).`,
        };
    }
    if (
        planDoc.planLevel === "branch" &&
        currencyMeta?.branchId != null &&
        Array.isArray(planDoc.branchids) &&
        planDoc.branchids.length > 0 &&
        !planDoc.branchids.map(Number).includes(Number(currencyMeta.branchId))
    ) {
        return { errorStatus: 400, errorMessage: "This membership plan is not available at the selected branch." };
    }

    const policy = await resolveCustomerPurchasePolicy({
        CustomerMembershipModel,
        ownerId: owner.ownerid,
        businessId: business.businessid,
        customerId: customer.customerid,
        planDoc,
    });
    if (policy.errorStatus) return policy;

    const isRenewal = policy.mode === "renew";
    const isQueued = policy.mode === "queue";

    // Returning customers buying again after expiry skip the one-time signup fee
    // and receive a separate CustomerMembership card upon payment completion.
    const hasPriorMembership = await CustomerMembershipModel.exists({
        ownerid: Number(owner.ownerid),
        businessid: Number(business.businessid),
        customerid: Number(customer.customerid),
        status: { $ne: "pending_payment" },
    });

    const baseAmount = hasPriorMembership
        ? Number(planDoc.price || 0)
        : Number(planDoc.price || 0) + Number(planDoc.signupFee || 0);

    if (baseAmount <= 0 || planDoc.planType !== "paid") {
        return { errorStatus: 400, errorMessage: "Selected plan does not require online payment. Use free enrollment." };
    }

    const resolvedBranchDoc = await resolveDefaultBranchForBusiness(
        ownerDbConnection,
        business.businessid,
        branchIdParam || currencyMeta?.branchId,
        planDoc.currency || null
    );
    const resolvedBranchId = resolvedBranchDoc?.branchid != null ? Number(resolvedBranchDoc.branchid) : null;
    const fiscalYearId = await resolveActiveFiscalYearId(ownerDbConnection, owner.ownerid);
    if (!Number.isFinite(Number(fiscalYearId))) {
        return { errorStatus: 400, errorMessage: "No active fiscal year found for payment." };
    }

    const PaymentTransactionModel = getModel(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);
    const cleanIdempotency = String(idempotencyKey || "").trim();
    if (cleanIdempotency) {
        const existingTxn = await PaymentTransactionModel.findOne({
            businessid: Number(business.businessid),
            idempotencyKey: cleanIdempotency,
        }).lean();
        if (existingTxn && existingTxn.status === "paid" && existingTxn.targetEntityId) {
            return {
                alreadyPaid: true,
                transactionRef: existingTxn.transactionRef,
                targetEntityId: existingTxn.targetEntityId,
            };
        }
    }

    const GatewayModel = getModel(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);
    const gatewayDoc = await GatewayModel.findOne({
        ownerid: Number(owner.ownerid),
        businessid: Number(business.businessid),
    }).lean();

    const selectedProvider = String(provider || "").trim().toLowerCase();
    const creds = resolveGatewayCredentials(gatewayDoc, selectedProvider);
    if (!creds || !creds.status) {
        return { errorStatus: 400, errorMessage: `${selectedProvider || "Selected"} payment gateway is not enabled.` };
    }

    const pricing = await resolveMemberTaxBreakdown({
        ownerDbConnection,
        baseAmount,
        taxIds: planDoc.taxIds || [],
    });

    const transactionRef = generateTransactionRef();
    const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
        req,
        provider: selectedProvider,
        channel,
        rawSuccessUrl:
            req.body?.successUrl ||
            (channel === "website"
                ? `${req.headers.origin || ""}/membership?payment_status=success&provider=${selectedProvider}&txn=${encodeURIComponent(transactionRef)}`
                : undefined),
        rawCancelUrl:
            req.body?.cancelUrl ||
            (channel === "website"
                ? `${req.headers.origin || ""}/membership?payment_status=cancel&provider=${selectedProvider}&txn=${encodeURIComponent(transactionRef)}`
                : undefined),
        transactionRef,
    });

    const currencyCode = String(planDoc.currency || currencyMeta?.currency || "USD").toUpperCase();
    const customerName = `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || "Member";

    const txPurpose = isRenewal ? "membership_renewal" : "membership";

    const session = await createGatewaySession({
        gatewayDoc,
        provider: selectedProvider,
        amount: pricing.totalAmount,
        currency: currencyCode,
        purpose: txPurpose,
        description: `${business.businessname || "SavoryOps"} - ${planDoc.planname} Membership`,
        customer: {
            name: customerName,
            email: customer.email || "",
            phone: customer.phone || "",
        },
        receiptRef: transactionRef,
        successUrl,
        cancelUrl,
        metadata: {
            ownerId: String(owner.ownerid),
            businessId: String(business.businessid),
            branchId: String(resolvedBranchId || ""),
            customerId: String(customer.customerid),
            planId: String(planDoc.planid),
            transactionRef,
            purpose: txPurpose,
        },
    });

    const txnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId: Number.isFinite(resolvedBranchId) ? resolvedBranchId : null,
        businessId: Number(business.businessid),
        currency: session.currency || currencyCode,
        source: resolvedBranchDoc,
    });

    const nowIso = new Date().toISOString();
    await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
    await PaymentTransactionModel.create({
        transactionRef,
        ...(cleanIdempotency ? { idempotencyKey: cleanIdempotency } : {}),
        purpose: txPurpose,
        ownerid: Number(owner.ownerid),
        businessid: Number(business.businessid),
        branchid: Number.isFinite(resolvedBranchId) ? resolvedBranchId : null,
        fiscalyearid: Number(fiscalYearId),
        customerid: Number(customer.customerid),
        customername: customerName,
        customerphone: normalizePhoneDigits(customer.phone || ""),
        channel,
        provider: selectedProvider,
        mode: session.mode || creds.mode || "sandbox",
        providerOrderId: session.providerOrderId || "",
        providerSessionId: session.providerSessionId || "",
        ...txnCurrencyMeta,
        amount: pricing.totalAmount,
        status: "created",
        pendingPayload: {
            planId: Number(planDoc.planid),
            membershipId: isRenewal ? Number(policy.activeDoc.membershipid) : null,
            membershipMongoId: isRenewal ? String(policy.activeDoc._id) : null,
            isRenewal,
            isQueued,
            queuedAfterMembershipId: isQueued ? Number(policy.activeDoc.membershipid) : null,
            scheduledStartDate: isQueued ? policy.activeDoc.endDate : null,
            baseAmount: pricing.baseAmount,
            taxAmount: pricing.taxAmount,
            taxDetails: pricing.taxDetails || [],
            businessname: business.businessname || "",
            branchname: resolvedBranchDoc?.branchname || "",
            customerid: Number(customer.customerid),
            customername: customerName,
            customerphone: normalizePhoneDigits(customer.phone || ""),
            customeremail: customer.email || "",
            collectedByName: channel === "user_app" ? "Customer App" : "Customer Website",
            timeZone: ctx.timeZone || "UTC",
        },
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    let hostedCheckoutUrl = "";
    if (selectedProvider === "razorpay") {
        const base = getRequestBaseUrl(req);
        if (base && resolvedBranchId) {
            hostedCheckoutUrl = `${base}/Customer/Order/RazorpayHostedCheckout/${encodeURIComponent(String(resolvedBranchId))}/${encodeURIComponent(transactionRef)}`;
        }
    }

    return {
        transactionRef,
        provider: selectedProvider,
        mode: session.mode || creds.mode || "sandbox",
        purchaseMode: policy.mode,
        scheduledStartDate: isQueued ? policy.activeDoc.endDate : null,
        branchId: resolvedBranchId,
        amount: pricing.totalAmount,
        baseAmount: pricing.baseAmount,
        taxAmount: pricing.taxAmount,
        currency: session.currency || currencyCode,
        currencysymbol: planDoc.currencysymbol || currencyMeta?.currencysymbol || "$",
        session: {
            ...session,
            ...(hostedCheckoutUrl ? { hostedCheckoutUrl } : {}),
        },
    };
};

const inflightCheckoutVerifications = new Map();

const verifyMembershipCheckoutShared = async ({ ctx, body }) => {
    const { owner, business, ownerDbConnection } = ctx;
    const PaymentTransactionModel = getModel(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);
    const GatewayModel = getModel(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);

    const transactionRef = String(body?.transactionRef || body?.txn || "").trim();
    const providerSessionId = body?.verificationPayload?.sessionId || body?.sessionId || body?.stripe_session_id || "";
    const providerOrderId =
        body?.verificationPayload?.razorpay_order_id ||
        body?.razorpay_order_id ||
        body?.verificationPayload?.orderId ||
        body?.orderId ||
        body?.paypal_order_id ||
        body?.token ||
        "";

    const txnQuery = transactionRef
        ? { transactionRef }
        : providerSessionId
            ? { providerSessionId }
            : providerOrderId
                ? { providerOrderId }
                : null;
    if (!txnQuery) {
        return { errorStatus: 400, errorMessage: "transactionRef or gateway reference is required." };
    }

    const lockKey = `${owner.ownerid}:${transactionRef || providerSessionId || providerOrderId}`;
    if (inflightCheckoutVerifications.has(lockKey)) {
        const firstOut = await inflightCheckoutVerifications.get(lockKey);
        if (firstOut?.errorStatus) return firstOut;
        return { ...firstOut, status: 200, alreadyProcessed: true };
    }

    const runVerification = async () => {
        const txn = await PaymentTransactionModel.findOne({ ownerid: Number(owner.ownerid), ...txnQuery });
        if (!txn) {
            return { errorStatus: 404, errorMessage: "Membership payment transaction not found." };
        }

        if (txn.status === "paid" && txn.targetEntityId) {
            const done = await finalizeMembershipTransaction({ ownerDbConnection, txn });
            return {
                status: 200,
                alreadyProcessed: true,
                transactionRef: txn.transactionRef,
                membership: await buildMemberCardPayload({
                    membership: done.membership,
                    business,
                    currencyMeta: ctx.currencyMeta,
                    timeZone: ctx.timeZone,
                }),
            };
        }

        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(owner.ownerid),
            businessid: Number(txn.businessid),
        }).lean();

        const verificationResult = await verifyAndCapturePayment({
            gatewayDoc,
            provider: txn.provider,
            verificationPayload: body?.verificationPayload || body || {},
            expectedAmount: Number(txn.amount),
            expectedCurrency: String(txn.currency || "USD"),
            txn,
        });

        const finalized = await finalizeMembershipTransaction({
            ownerDbConnection,
            txn,
            verificationResult,
        });
        if (finalized.errorStatus) {
            return { errorStatus: finalized.errorStatus, errorMessage: finalized.errorMessage };
        }

        return {
            status: finalized.alreadyProcessed ? 200 : 201,
            alreadyProcessed: Boolean(finalized.alreadyProcessed),
            transactionRef: txn.transactionRef,
            membership: await buildMemberCardPayload({
                membership: finalized.membership,
                business,
                currencyMeta: ctx.currencyMeta,
                timeZone: ctx.timeZone,
            }),
        };
    };

    const verificationPromise = runVerification().finally(() => {
        inflightCheckoutVerifications.delete(lockKey);
    });
    inflightCheckoutVerifications.set(lockKey, verificationPromise);
    return verificationPromise;
};

// ================================
// WEBSITE ENDPOINTS
// ================================

const get_website_plans = async (req, res) => {
    try {
        const ctx = await resolveWebsiteContext(req, req.params.branchId || req.query.branchId || null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, plans: [] });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, plans: [], business: ctx.business, currencyMeta: ctx.currencyMeta });
        }

        const plans = await filterFrontendPlans({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchCurrency:
                String(req.query.allCurrencies || "") === "1" ? "" : ctx.currencyMeta?.currency || "",
        });

        return res.status(200).json({
            enabled: true,
            plans,
            business: {
                ownerid: ctx.owner.ownerid,
                businessid: ctx.business.businessid,
                businessname: ctx.business.businessname,
                imageUrl: ctx.business.imageUrl || "",
            },
            currencyMeta: ctx.currencyMeta,
        });
    } catch (error) {
        console.error("Error fetching website membership plans:", error);
        return res.status(500).json({ message: "Server error loading membership plans." });
    }
};

const loadWebsiteCustomerMemberships = async (req, res, { statuses = ["active", "expired"] } = {}) => {
    try {
        const ctx = await resolveWebsiteContext(req, req.query.branchId || null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, activeMembership: null, memberships: [] });
        }

        const customerIdParam = req.params.customerId || req.query.customerId || "";
        const customer = customerIdParam ? await resolveCustomerRecord(customerIdParam) : null;
        if (!customer && !req.query.phone) {
            return res.status(200).json({ enabled: true, activeMembership: null, memberships: [] });
        }

        const records = await findCustomerMembershipForBusiness({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            customerId: customer?.customerid ?? null,
            customerPhone: customer?.phone || req.query.phone || "",
            statuses,
        });

        const dateTimeSettings = await resolveCustomerDateTimeSettings(
            customer || { customerid: records[0]?.customerid }
        );

        const enriched = await Promise.all(
            records.map((m) =>
                buildMemberCardPayload({
                    membership: m,
                    business: ctx.business,
                    currencyMeta: ctx.currencyMeta,
                    timeZone: ctx.timeZone,
                    dateTimeSettings,
                })
            )
        );
        const branchCurr = String(ctx.currencyMeta?.currency || "").trim().toUpperCase();
        const activeMembership =
            enriched.find((m) => m.status === "active" && isPlanCurrencyCompatible(m.currency, branchCurr)) ||
            null;
        const scheduledMembership =
            enriched.find((m) => m.status === "scheduled" && isPlanCurrencyCompatible(m.currency, branchCurr)) ||
            null;

        return res.status(200).json({
            enabled: true,
            activeMembership,
            scheduledMembership,
            dateTimeSettings,
            branchCurrency: branchCurr,
            memberships: enriched,
        });
    } catch (error) {
        console.error("Error fetching website membership:", error);
        return res.status(500).json({ message: "Server error loading membership." });
    }
};

const get_website_membership_history = (req, res) =>
    loadWebsiteCustomerMemberships(req, res, { statuses: ["active", "scheduled", "paused", "expired", "cancelled"] });

const computeCartUpsellPlan = async ({ ownerDbConnection, ownerId, businessId, branchId, subtotal, orderType = "", channel = "website", currencyMeta }) => {
    try {
        const sub = Math.max(0, Number(subtotal) || 0);
        if (sub <= 0) return null;
        const plans = await filterFrontendPlans({
            ownerDbConnection,
            ownerId,
            businessId,
            branchId,
            branchCurrency: currencyMeta?.currency || "",
            channel,
        });
        let best = null;
        const branchIdNum = branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null;
        const reqOrderTypeKey = normalizeOrderTypeKey(orderType);
        for (const p of plans) {
            if (
                branchIdNum != null &&
                p.planLevel === "branch" &&
                Array.isArray(p.branchids) &&
                p.branchids.length > 0 &&
                !p.branchids.map(Number).includes(branchIdNum)
            ) {
                continue;
            }
            if (reqOrderTypeKey && Array.isArray(p.ordertypes) && p.ordertypes.length > 0) {
                const allowedTypes = p.ordertypes.map(normalizeOrderTypeKey).filter(Boolean);
                if (allowedTypes.length > 0 && !allowedTypes.includes(reqOrderTypeKey)) {
                    continue;
                }
            }
            const b = p.benefits || {};
            if (Number(b.discountValue || 0) <= 0) continue;
            const minOrder = Number(b.minOrderAmount || 0);
            if (minOrder > 0 && sub < minOrder) continue;
            let savings = 0;
            if (b.discountType === "percentage") {
                savings = (sub * Number(b.discountValue || 0)) / 100;
                const cap = Number(b.maxDiscountAmount || 0);
                if (cap > 0) savings = Math.min(savings, cap);
            } else if (b.discountType === "fixed") {
                savings = Math.min(sub, Number(b.discountValue || 0));
            }
            if (savings > 0 && (!best || savings > best.estimatedSavings)) {
                best = {
                    planid: p.planid,
                    planname: p.planname,
                    price: Number(p.price || 0),
                    billingCycle: p.billingCycle || "monthly",
                    badgeText: p.badgeText || "VIP",
                    badgeColor: p.badgeColor || "#0d9488",
                    estimatedSavings: Math.round(savings * 100) / 100,
                    currency: currencyMeta?.currency || "USD",
                    currencysymbol: currencyMeta?.currencysymbol || "$",
                };
            }
        }
        return best;
    } catch {
        return null;
    }
};

const validate_website_membership_for_cart = async (req, res) => {
    try {
        const branchIdParam = req.params.branchId || req.body?.branchId;
        const ctx = await resolveWebsiteContext(req, branchIdParam);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, valid: false, membership: null, upsellPlan: null });
        }

        const customerIdParam = req.params.customerId || req.body?.customerId || req.body?.customerid || "";
        const customer = customerIdParam ? await resolveCustomerRecord(customerIdParam) : null;
        const phone = customer?.phone || req.body?.phone || "";
        const memberCode = req.body?.memberCode || req.body?.membercode || "";
        const subtotal = Number(req.body?.subtotalprice ?? req.body?.subtotal ?? 0) || 0;

        if (!customer && !phone && !memberCode) {
            const upsellPlan = await computeCartUpsellPlan({
                ownerDbConnection: ctx.ownerDbConnection,
                ownerId: ctx.owner.ownerid,
                businessId: ctx.business.businessid,
                branchId: ctx.currencyMeta.branchId,
                subtotal,
                orderType: req.body?.ordertype || "",
                channel: "website",
                currencyMeta: ctx.currencyMeta,
            });
            return res.status(200).json({ enabled: true, valid: false, membership: null, upsellPlan });
        }

        const BranchSettingModel = getModel(ctx.ownerDbConnection, "BranchSetting", BranchSettingSchema);
        const branchSetting = ctx.currencyMeta.branchId != null
            ? await BranchSettingModel.findOne({ branchid: Number(ctx.currencyMeta.branchId) }).lean()
            : null;

        const validation = await validateAndComputeMembershipBenefits({
            ownerDbConnection: ctx.ownerDbConnection,
            adminDb: ctx.adminDb,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.currencyMeta.branchId,
            orderType: req.body?.ordertype || "",
            channel: "website",
            subtotalprice: subtotal,
            items: Array.isArray(req.body?.items) ? req.body.items : [],
            branchSetting: branchSetting || {},
            reqBody: req.body || {},
            customerId: customer?.customerid ?? null,
            customerPhone: phone,
            memberCode,
            timeZone: ctx.timeZone,
            decimalPlaces: ctx.currencyMeta.decimal,
            skipModuleCheck: true,
        });

        if (!validation.valid) {
            const upsellPlan = validation.hasActiveMembership
                ? null
                : await computeCartUpsellPlan({
                    ownerDbConnection: ctx.ownerDbConnection,
                    ownerId: ctx.owner.ownerid,
                    businessId: ctx.business.businessid,
                    branchId: ctx.currencyMeta.branchId,
                    subtotal,
                    orderType: req.body?.ordertype || "",
                    channel: "website",
                    currencyMeta: ctx.currencyMeta,
                });
            return res.status(200).json({
                enabled: true,
                valid: false,
                hasActiveMembership: Boolean(validation.hasActiveMembership),
                message: validation.message || "",
                membership: null,
                membershipDiscountAmount: 0,
                upsellPlan,
            });
        }

        return res.status(200).json({
            enabled: true,
            valid: true,
            membership: validation.membershipSnapshot,
            membershipDiscountAmount: validation.totalDiscountAmount,
            orderDiscount: validation.orderDiscount,
            allowanceSavings: validation.allowanceSavings,
            totalSavings: validation.totalSavings,
            allowCouponStacking: validation.allowCouponStacking,
            benefits: validation.benefits || {},
            remainingAllowances: computeRemainingAllowances(validation.membership, ctx.timeZone),
        });
    } catch (error) {
        console.error("Error validating website cart membership:", error);
        return res.status(500).json({ message: "Server error validating membership." });
    }
};

const enroll_website_free_or_tier = async (req, res) => {
    try {
        const ctx = await resolveWebsiteContext(req, req.body?.branchId || null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) {
            return res.status(403).json({ message: "Membership module is not active." });
        }

        const customer = await resolveCustomerRecord(req.params.customerId || req.body?.customerId || req.body?.customerid);
        if (!customer) return res.status(404).json({ message: "Customer account not found. Please sign in." });

        const { MembershipPlanModel } = getMembershipModels(ctx.ownerDbConnection);
        const planDoc = await MembershipPlanModel.findOne({
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(ctx.business.businessid),
            planid: Number(req.body?.planId),
            status: true,
        }).lean();
        if (!planDoc) return res.status(404).json({ message: "Membership plan not found." });

        const planCurrCheck = String(planDoc.currency || "").trim().toUpperCase();
        const branchCurrCheck = String(ctx.currencyMeta?.currency || "").trim().toUpperCase();
        if (!isPlanCurrencyCompatible(planCurrCheck, branchCurrCheck)) {
            return res.status(400).json({
                message: `This membership plan is valid for ${planCurrCheck} branches only (current branch uses ${branchCurrCheck}).`,
            });
        }
        if (
            planDoc.planLevel === "branch" &&
            ctx.currencyMeta?.branchId != null &&
            Array.isArray(planDoc.branchids) &&
            planDoc.branchids.length > 0 &&
            !planDoc.branchids.map(Number).includes(Number(ctx.currencyMeta.branchId))
        ) {
            return res.status(400).json({ message: "This membership plan is not available at the selected branch." });
        }

        const totalUpfront = Number(planDoc.price || 0) + Number(planDoc.signupFee || 0);
        if (planDoc.planType === "paid" && totalUpfront > 0) {
            return res.status(400).json({ message: "This plan requires online payment." });
        }

        const elig = await verifyCustomerTierPlanEligibility({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            planDoc,
            customer,
            currencyMeta: ctx.currencyMeta,
        });
        if (!elig.eligible) {
            return res.status(400).json({ message: elig.message });
        }

        const result = await activateFreeOrTierMembership({
            adminDb: ctx.adminDb,
            owner: ctx.owner,
            ownerDbConnection: ctx.ownerDbConnection,
            business: ctx.business,
            branchId: ctx.currencyMeta.branchId,
            customer,
            planDoc,
            channel: "website",
            timeZone: ctx.timeZone,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });

        return res.status(201).json({
            message: result.message,
            membership: await buildMemberCardPayload({
                membership: result.membership,
                business: ctx.business,
                currencyMeta: ctx.currencyMeta,
                timeZone: ctx.timeZone,
            }),
        });
    } catch (error) {
        console.error("Error enrolling website membership:", error);
        return res.status(500).json({ message: "Server error activating membership." });
    }
};

const create_website_membership_payment_session = async (req, res) => {
    try {
        const ctx = await resolveWebsiteContext(req, req.body?.branchId || null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const customer = await resolveCustomerRecord(req.body?.customerId || req.body?.customerid);
        if (!customer) return res.status(404).json({ message: "Customer account not found. Please sign in." });

        const out = await createMembershipCheckoutSessionShared({
            req,
            ctx,
            customer,
            planId: req.body?.planId,
            provider: req.body?.provider,
            channel: "website",
            branchIdParam: ctx.currencyMeta?.branchId ?? req.body?.branchId,
            idempotencyKey: req.body?.idempotencyKey || "",
        });
        if (out.errorStatus) return res.status(out.errorStatus).json({ message: out.errorMessage });
        return res.status(200).json(out);
    } catch (error) {
        console.error("Error creating website membership payment session:", error);
        return res.status(400).json({ message: error.message || "Failed to initialize payment session." });
    }
};

const verify_website_membership_payment = async (req, res) => {
    try {
        const ctx = await resolveWebsiteContext(req, req.body?.branchId || null);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const out = await verifyMembershipCheckoutShared({ ctx, body: req.body || {} });
        if (out.errorStatus) return res.status(out.errorStatus).json({ message: out.errorMessage });
        return res.status(out.status).json(out);
    } catch (error) {
        console.error("Error verifying website membership payment:", error);
        return res.status(400).json({ message: error.message || "Payment verification failed." });
    }
};

// ================================
// CUSTOMER APP ENDPOINTS
// ================================

const get_customer_business_plans = async (req, res) => {
    try {
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.params.ownerId || req.query.ownerId || null,
            businessIdParam: req.params.businessId || req.query.businessId || null,
            branchIdParam: req.params.branchId || req.query.branchId || null,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage, plans: [] });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, plans: [], business: ctx.business, currencyMeta: ctx.currencyMeta });
        }

        const plans = await filterFrontendPlans({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.currencyMeta?.branchId || null,
            branchCurrency: ctx.currencyMeta?.currency || "",
            channel: "user_app",
        });

        let activeMembership = null;
        let scheduledMembership = null;
        let hasPriorMembership = false;
        const customerIdParam = req.query.customerId || "";
        if (customerIdParam) {
            const customer = await resolveCustomerRecord(customerIdParam);
            if (customer) {
                const { CustomerMembershipModel } = getMembershipModels(ctx.ownerDbConnection);
                const [records, priorExists] = await Promise.all([
                    findCustomerMembershipForBusiness({
                        ownerDbConnection: ctx.ownerDbConnection,
                        ownerId: ctx.owner.ownerid,
                        businessId: ctx.business.businessid,
                        customerId: customer.customerid,
                        customerPhone: customer.phone,
                        statuses: ["active", "scheduled", "expired"],
                    }),
                    CustomerMembershipModel.exists({
                        ownerid: Number(ctx.owner.ownerid),
                        businessid: Number(ctx.business.businessid),
                        customerid: Number(customer.customerid),
                        status: { $ne: "pending_payment" },
                    }),
                ]);
                hasPriorMembership = Boolean(priorExists || records.length > 0);
                const branchCurr = String(ctx.currencyMeta?.currency || "").trim().toUpperCase();
                const firstActive =
                    records.find(
                        (m) =>
                            m.status === "active" &&
                            isPlanCurrencyCompatible(m.currency || m.planSnapshot?.currency, branchCurr)
                    ) || null;
                const firstScheduled =
                    records.find(
                        (m) =>
                            m.status === "scheduled" &&
                            isPlanCurrencyCompatible(m.currency || m.planSnapshot?.currency, branchCurr)
                    ) || null;
                const dateTimeSettings = (firstActive || firstScheduled)
                    ? await resolveCustomerDateTimeSettings(customer)
                    : null;
                if (firstActive) {
                    activeMembership = await buildMemberCardPayload({
                        membership: firstActive,
                        business: ctx.business,
                        currencyMeta: ctx.currencyMeta,
                        timeZone: ctx.timeZone,
                        dateTimeSettings,
                    });
                }
                if (firstScheduled) {
                    scheduledMembership = await buildMemberCardPayload({
                        membership: firstScheduled,
                        business: ctx.business,
                        currencyMeta: ctx.currencyMeta,
                        timeZone: ctx.timeZone,
                        dateTimeSettings,
                    });
                }
            }
        }

        return res.status(200).json({
            enabled: true,
            plans,
            activeMembership,
            scheduledMembership,
            hasPriorMembership,
            business: {
                ownerid: ctx.owner.ownerid,
                businessid: ctx.business.businessid,
                businessname: ctx.business.businessname || "",
                imageUrl: ctx.business.imageUrl || "",
            },
            currencyMeta: ctx.currencyMeta,
        });
    } catch (error) {
        console.error("Error fetching customer business plans:", error);
        return res.status(500).json({ message: "Server error loading membership plans." });
    }
};

const get_customer_my_memberships = async (req, res) => {
    try {
        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });

        const customer = await resolveCustomerRecord(req.params.customerId);
        if (!customer) return res.status(404).json({ message: "Customer not found." });

        const digits = normalizePhoneDigits(customer.phone || "");
        const tail = digits.slice(-10);
        const orConditions = [{ customerid: Number(customer.customerid) }];
        if (tail.length >= 6) {
            orConditions.push({ customerphone: { $regex: new RegExp(`${tail}$`) } });
        }

        const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
        if (!CustomerDBMembershipModel) {
            return res.status(500).json({ message: "Customer membership database unavailable." });
        }

        await syncMembershipLifecycleStates(CustomerDBMembershipModel, null);

        const docs = await CustomerDBMembershipModel.find({
            status: { $in: ["active", "scheduled", "expired"] },
            $or: orConditions,
        })
            .sort({ status: 1, updatedAt: -1 })
            .lean();

        if (!docs.length) {
            return res.status(200).json({ memberships: [] });
        }

        const businessIds = [...new Set(docs.map((d) => Number(d.businessid)).filter(Number.isFinite))];
        const ownerIds = [...new Set(docs.map((d) => Number(d.ownerid)).filter(Number.isFinite))];
        const [adminBusinesses, adminBranches, ownerDocs] = await Promise.all([
            Business_Admin(adminDb)
                .find({ businessid: { $in: businessIds }, status: true })
                .select("ownerid businessid businessname imageUrl")
                .lean(),
            Branch_Admin(adminDb)
                .find({ businessid: { $in: businessIds }, status: true })
                .select("ownerid businessid branchid currency currencysymbol currencyposition decimal")
                .sort({ branchid: 1 })
                .lean(),
            ownerIds.length > 0
                ? Owner(adminDb).find({ ownerid: { $in: ownerIds } }).select("ownerid dbName").lean()
                : [],
        ]);

        const ownerTimeZoneMap = new Map();
        await Promise.all(
            (ownerDocs || []).map(async (ow) => {
                if (!ow?.dbName) return;
                try {
                    const conn = await getDatabaseConnection(ow.dbName);
                    const tz = await resolveOwnerTimeZone(conn, ow.ownerid);
                    ownerTimeZoneMap.set(Number(ow.ownerid), tz || "UTC");
                } catch {
                    // ignore per-owner timezone fallback errors
                }
            })
        );

        const businessMap = new Map(
            adminBusinesses.map((b) => [`${b.ownerid}_${b.businessid}`, b])
        );
        const branchByExactKey = new Map();
        const firstBranchByBizKey = new Map();
        for (const b of adminBranches) {
            branchByExactKey.set(`${b.ownerid}_${b.businessid}_${b.branchid}`, b);
            const bizKey = `${b.ownerid}_${b.businessid}`;
            if (!firstBranchByBizKey.has(bizKey)) {
                firstBranchByBizKey.set(bizKey, b);
            }
        }

        const dateTimeSettings = await resolveCustomerDateTimeSettings(customer);

        const memberships = (
            await Promise.all(
                docs.map((doc) => {
                    const bizKey = `${doc.ownerid}_${doc.businessid}`;
                    const biz = businessMap.get(bizKey) || null;
                    const branchDoc =
                        (doc.branchid != null ? branchByExactKey.get(`${bizKey}_${doc.branchid}`) : null) ||
                        firstBranchByBizKey.get(bizKey) ||
                        null;

                    const currencyMeta = branchDoc
                        ? {
                            currency: String(doc.currency || doc.planSnapshot?.currency || branchDoc.currency || "USD").toUpperCase(),
                            currencysymbol: doc.currencysymbol || doc.planSnapshot?.currencysymbol || branchDoc.currencysymbol || "$",
                            currencyposition: doc.currencyposition || doc.planSnapshot?.currencyposition || branchDoc.currencyposition || "before",
                            decimal: Number.isFinite(Number(doc.decimal ?? doc.planSnapshot?.decimal))
                                ? Number(doc.decimal ?? doc.planSnapshot?.decimal)
                                : (branchDoc.decimal ?? 2),
                        }
                        : null;

                    return buildMemberCardPayload({
                        membership: doc,
                        business: biz,
                        currencyMeta,
                        timeZone: ownerTimeZoneMap.get(Number(doc.ownerid)) || "UTC",
                        dateTimeSettings,
                    });
                })
            )
        ).sort((a, b) => {
            if (a.status === "active" && b.status !== "active") return -1;
            if (b.status === "active" && a.status !== "active") return 1;
            return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
        });

        return res.status(200).json({ dateTimeSettings, memberships });
    } catch (error) {
        console.error("Error fetching customer multi-restaurant memberships:", error);
        return res.status(500).json({ message: "Server error loading memberships." });
    }
};

const get_customer_business_membership = async (req, res) => {
    try {
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.params.ownerId || req.query.ownerId || null,
            businessIdParam: req.params.businessId || req.query.businessId || null,
            branchIdParam: req.query.branchId || null,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, membership: null });
        }

        const customer = await resolveCustomerRecord(req.params.customerId);
        if (!customer) return res.status(404).json({ message: "Customer not found." });

        const records = await findCustomerMembershipForBusiness({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            customerId: customer.customerid,
            customerPhone: customer.phone,
        });
        const branchCurr = String(ctx.currencyMeta?.currency || "").trim().toUpperCase();
        const compatibleRecords = records.filter((m) =>
            isPlanCurrencyCompatible(m.currency || m.planSnapshot?.currency, branchCurr)
        );
        const picked =
            compatibleRecords.find((m) => m.status === "active") ||
            compatibleRecords[0] ||
            records.find((m) => m.status === "active") ||
            records[0] ||
            null;

        return res.status(200).json({
            enabled: true,
            membership: picked
                ? await buildMemberCardPayload({
                    membership: picked,
                    business: ctx.business,
                    currencyMeta: ctx.currencyMeta,
                    timeZone: ctx.timeZone,
                })
                : null,
        });
    } catch (error) {
        console.error("Error fetching business membership:", error);
        return res.status(500).json({ message: "Server error fetching membership." });
    }
};

const validate_customer_membership_for_cart = async (req, res) => {
    try {
        const branchIdParam = req.params.branchId || req.body?.branchId;
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.body?.ownerId || null,
            businessIdParam: req.body?.businessId || null,
            branchIdParam,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) {
            return res.status(200).json({ enabled: false, valid: false, membership: null });
        }

        const customer = await resolveCustomerRecord(req.params.customerId);
        const phone = customer?.phone || req.body?.phone || "";
        const memberCode = req.body?.memberCode || req.body?.membercode || "";
        if (!customer && !phone && !memberCode) {
            return res.status(200).json({ enabled: true, valid: false, membership: null });
        }

        const BranchSettingModel = getModel(ctx.ownerDbConnection, "BranchSetting", BranchSettingSchema);
        const branchSetting = ctx.currencyMeta.branchId != null
            ? await BranchSettingModel.findOne({ branchid: Number(ctx.currencyMeta.branchId) }).lean()
            : null;

        const subtotal = Number(req.body?.subtotalprice ?? req.body?.subtotal ?? 0) || 0;
        const validation = await validateAndComputeMembershipBenefits({
            ownerDbConnection: ctx.ownerDbConnection,
            adminDb: ctx.adminDb,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.currencyMeta.branchId,
            orderType: req.body?.ordertype || "",
            channel: "user_app",
            subtotalprice: subtotal,
            items: Array.isArray(req.body?.items) ? req.body.items : [],
            branchSetting: branchSetting || {},
            reqBody: req.body || {},
            customerId: customer?.customerid ?? null,
            customerPhone: phone,
            memberCode,
            timeZone: ctx.timeZone,
            decimalPlaces: ctx.currencyMeta.decimal,
            skipModuleCheck: true,
        });

        if (!validation.valid) {
            const upsellPlan = validation.hasActiveMembership
                ? null
                : await computeCartUpsellPlan({
                    ownerDbConnection: ctx.ownerDbConnection,
                    ownerId: ctx.owner.ownerid,
                    businessId: ctx.business.businessid,
                    branchId: ctx.currencyMeta.branchId,
                    subtotal,
                    orderType: req.body?.ordertype || "",
                    channel: "user_app",
                    currencyMeta: ctx.currencyMeta,
                });
            return res.status(200).json({
                enabled: true,
                valid: false,
                hasActiveMembership: Boolean(validation.hasActiveMembership),
                message: validation.message || "",
                membership: null,
                membershipDiscountAmount: 0,
                upsellPlan,
            });
        }

        return res.status(200).json({
            enabled: true,
            valid: true,
            membership: validation.membershipSnapshot,
            membershipDiscountAmount: validation.totalDiscountAmount,
            orderDiscount: validation.orderDiscount,
            allowanceSavings: validation.allowanceSavings,
            totalSavings: validation.totalSavings,
            allowCouponStacking: validation.allowCouponStacking,
            benefits: validation.benefits || {},
            remainingAllowances: computeRemainingAllowances(validation.membership, ctx.timeZone),
        });
    } catch (error) {
        console.error("Error validating customer app cart membership:", error);
        return res.status(500).json({ message: "Server error validating membership." });
    }
};

const enroll_customer_free_or_tier = async (req, res) => {
    try {
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.body?.ownerId,
            businessIdParam: req.body?.businessId,
            branchIdParam: req.body?.branchId,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.enabled) return res.status(403).json({ message: "Membership module is not active." });

        const customer = await resolveCustomerRecord(req.body?.customerId || req.body?.customerid);
        if (!customer) return res.status(404).json({ message: "Customer account not found." });

        const { MembershipPlanModel } = getMembershipModels(ctx.ownerDbConnection);
        const planDoc = await MembershipPlanModel.findOne({
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(ctx.business.businessid),
            planid: Number(req.body?.planId),
            status: true,
        }).lean();
        if (!planDoc) return res.status(404).json({ message: "Membership plan not found." });

        const planCurrCheck = String(planDoc.currency || "").trim().toUpperCase();
        const branchCurrCheck = String(ctx.currencyMeta?.currency || "").trim().toUpperCase();
        if (!isPlanCurrencyCompatible(planCurrCheck, branchCurrCheck)) {
            return res.status(400).json({
                message: `This membership plan is valid for ${planCurrCheck} branches only (current branch uses ${branchCurrCheck}).`,
            });
        }
        if (
            planDoc.planLevel === "branch" &&
            ctx.currencyMeta?.branchId != null &&
            Array.isArray(planDoc.branchids) &&
            planDoc.branchids.length > 0 &&
            !planDoc.branchids.map(Number).includes(Number(ctx.currencyMeta.branchId))
        ) {
            return res.status(400).json({ message: "This membership plan is not available at the selected branch." });
        }

        const totalUpfront = Number(planDoc.price || 0) + Number(planDoc.signupFee || 0);
        if (planDoc.planType === "paid" && totalUpfront > 0) {
            return res.status(400).json({ message: "This plan requires online payment." });
        }

        const elig = await verifyCustomerTierPlanEligibility({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            planDoc,
            customer,
            currencyMeta: ctx.currencyMeta,
        });
        if (!elig.eligible) return res.status(400).json({ message: elig.message });

        const result = await activateFreeOrTierMembership({
            adminDb: ctx.adminDb,
            owner: ctx.owner,
            ownerDbConnection: ctx.ownerDbConnection,
            business: ctx.business,
            branchId: ctx.currencyMeta.branchId,
            customer,
            planDoc,
            channel: "user_app",
            timeZone: ctx.timeZone,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });

        return res.status(201).json({
            message: result.message,
            membership: await buildMemberCardPayload({
                membership: result.membership,
                business: ctx.business,
                currencyMeta: ctx.currencyMeta,
                timeZone: ctx.timeZone,
            }),
        });
    } catch (error) {
        console.error("Error enrolling customer membership:", error);
        return res.status(500).json({ message: "Server error activating membership." });
    }
};

const create_customer_membership_payment_session = async (req, res) => {
    try {
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.body?.ownerId,
            businessIdParam: req.body?.businessId,
            branchIdParam: req.body?.branchId,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const customer = await resolveCustomerRecord(req.body?.customerId || req.body?.customerid);
        if (!customer) return res.status(404).json({ message: "Customer account not found." });

        const out = await createMembershipCheckoutSessionShared({
            req,
            ctx,
            customer,
            planId: req.body?.planId,
            provider: req.body?.provider,
            channel: "user_app",
            branchIdParam: ctx.currencyMeta?.branchId ?? req.body?.branchId,
            idempotencyKey: req.body?.idempotencyKey || "",
        });
        if (out.errorStatus) return res.status(out.errorStatus).json({ message: out.errorMessage });
        return res.status(200).json(out);
    } catch (error) {
        console.error("Error creating customer app membership payment session:", error);
        return res.status(400).json({ message: error.message || "Failed to initialize payment session." });
    }
};

const verify_customer_membership_payment = async (req, res) => {
    try {
        const ctx = await resolveCustomerContext(req, {
            ownerIdParam: req.body?.ownerId,
            businessIdParam: req.body?.businessId,
            branchIdParam: req.body?.branchId,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const out = await verifyMembershipCheckoutShared({ ctx, body: req.body || {} });
        if (out.errorStatus) return res.status(out.errorStatus).json({ message: out.errorMessage });
        return res.status(out.status).json(out);
    } catch (error) {
        console.error("Error verifying customer app membership payment:", error);
        return res.status(400).json({ message: error.message || "Payment verification failed." });
    }
};

module.exports = {
    get_website_plans,
    get_website_membership_history,
    validate_website_membership_for_cart,
    enroll_website_free_or_tier,
    create_website_membership_payment_session,
    verify_website_membership_payment,
    get_customer_business_plans,
    get_customer_my_memberships,
    get_customer_business_membership,
    validate_customer_membership_for_cart,
    enroll_customer_free_or_tier,
    create_customer_membership_payment_session,
    verify_customer_membership_payment,
};