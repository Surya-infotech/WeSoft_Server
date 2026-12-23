const moment = require("moment-timezone");
const QRCode = require("qrcode");
const Owner = require("../../../models/UserType/owner-model");
const BusinessSchema = require("../../../models/Owner/Main/business-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const BranchSettingSchema = require("../../../models/Owner/Main/branchsetting-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const ItemSchema = require("../../../models/Owner/Menu/item-model");
const TaxSchema = require("../../../models/Owner/System/tax-model");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const {
    resolveAdminConnection,
    isOwnerModuleEnabled,
    getOwnerPlanLimit,
} = require("../../../utils/subscriptionModuleHelper");
const {
    getActivePublicGateways,
    createGatewaySession,
} = require("../../../utils/paymentGatewayService");
const {
    getMembershipModels,
    roundMoney,
    computeDurationDays,
    computeAllowanceBreakdown,
    getNextNumericId,
    resolveActiveFiscalYearId,
    resolveDefaultBranchForBusiness,
    resolveMemberTaxBreakdown,
    syncMembershipLifecycleStates,
} = require("../../../utils/membershipHelpers");
const {
    validateAndComputeMembershipBenefits,
} = require("../../../utils/membershipValidator");
const { resolveTenantCurrencyMeta } = require("../../../utils/currencyMetaHelper");
const {
    ensurePaymentTransactionPartialIndex,
    generateTransactionRef,
    getRequestBaseUrl,
} = require("../../Customer/Payment/payment-checkout-controller");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const buildIdOrNumericQuery = (idParam, numericField) => {
    if (isValidObjectIdString(idParam)) {
        return { _id: String(idParam).trim() };
    }
    const numVal = Number(idParam);
    if (Number.isFinite(numVal)) {
        return { [numericField]: numVal };
    }
    return null;
};

/**
 * Resolves Owner record, verifies `modules.membership`, and opens tenant DB connection.
 */
const resolveOwnerContext = async (req, ownerIdParam, requireModule = true) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }

    const ownerQuery = buildIdOrNumericQuery(ownerIdParam, "ownerid");
    if (!ownerQuery) {
        return { errorStatus: 400, errorMessage: "Invalid owner ID." };
    }

    const owner = await Owner(adminDb).findOne(ownerQuery).lean();
    if (!owner) {
        return { errorStatus: 404, errorMessage: "Owner not found." };
    }
    if (!owner.dbName) {
        return { errorStatus: 400, errorMessage: "Database not found for this owner." };
    }

    if (requireModule) {
        const hasModule = await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership");
        if (!hasModule) {
            return {
                errorStatus: 403,
                errorMessage: "Membership module is not enabled in your active subscription plan.",
            };
        }
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { adminDb, owner, ownerDbConnection };
};

/**
 * Loads the owner's MiscSetting date/time formats and timezone and returns reusable formatters.
 */
const getOwnerDateFormatters = async (ownerDbConnection, ownerId) => {
    const MiscSettingModel = getModel(ownerDbConnection, "MiscSetting", MiscSettingSchema);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: Number(ownerId) }).lean();
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";
    const dateFormat = miscSetting?.dateFormat || "YYYY-MM-DD";
    const timeFormat = miscSetting?.timeFormat || "hh:mm A";

    const formatDateOnly = (dateStr) => {
        if (!dateStr) return "";
        const trimmed = String(dateStr).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            const m = moment.tz(trimmed, "YYYY-MM-DD", true, timeZone);
            return m.isValid() ? m.format(dateFormat) : trimmed;
        }
        const m = moment(trimmed);
        return m.isValid() ? m.tz(timeZone).format(dateFormat) : trimmed;
    };

    const formatDateTime = (dateStr) => {
        if (!dateStr) return "";
        const m = moment(dateStr);
        return m.isValid() ? m.tz(timeZone).format(`${dateFormat} ${timeFormat}`) : String(dateStr);
    };

    return { timeZone, dateFormat, timeFormat, formatDateOnly, formatDateTime };
};

/**
 * Attaches MiscSetting-formatted date fields to a member record and its payment history.
 */
const formatMemberDates = (memberDoc, dateFmt) => {
    const raw = typeof memberDoc?.toObject === "function" ? memberDoc.toObject() : { ...memberDoc };
    const legacySnap = raw.planSnapshot && typeof raw.planSnapshot === "object" ? raw.planSnapshot : null;
    if (legacySnap) {
        for (const [key, val] of Object.entries(legacySnap)) {
            if (raw[key] === undefined) {
                raw[key] = val;
            }
        }
    }
    return {
        ...raw,
        remainingAllowances: computeAllowanceBreakdown({
            membership: raw,
            timeZone: dateFmt?.timeZone || "UTC",
        }),
        startDateFormatted: dateFmt.formatDateOnly(raw.startDate),
        endDateFormatted: dateFmt.formatDateOnly(raw.endDate),
        createdAtFormatted: dateFmt.formatDateTime(raw.createdAt),
        updatedAtFormatted: dateFmt.formatDateTime(raw.updatedAt),
        paymentHistory: Array.isArray(raw.paymentHistory)
            ? raw.paymentHistory.map((p) => ({
                ...p,
                paidAtFormatted: dateFmt.formatDateTime(p.paidAt),
            }))
            : [],
        redemptionLogs: Array.isArray(raw.redemptionLogs)
            ? raw.redemptionLogs.map((log) => ({
                ...log,
                redeemedAtFormatted: dateFmt.formatDateTime(log.redeemedAt),
                releasedAtFormatted: dateFmt.formatDateTime(log.releasedAt),
            }))
            : [],
    };
};

/**
 * Resolves a manager's assigned branchid when authenticated as a branch Manager.
 */
const resolveManagerBranchScope = (req) => {
    if (!req.user) return null;
    const role = String(req.user.role || req.userType || "").toLowerCase();
    const isOwner =
        Boolean(req.user.ownerfirstname != null) ||
        (req.user.employeeid == null && (role === "owner" || role === "admin"));
    if (!isOwner && role.includes("manager") && req.user.branchid != null) {
        return Number(req.user.branchid);
    }
    return null;
};

const getActorDisplayName = (req, fallback = "Owner") => {
    if (req.user?.ownerfirstname) {
        return `${req.user.ownerfirstname} ${req.user.ownerlastname || ""}`.trim();
    }
    if (req.user?.employeefirstname) {
        return `${req.user.employeefirstname} ${req.user.employeelastname || ""}`.trim();
    }
    return req.body?.collectedByName || fallback;
};

const getModel = (conn, name, schema, collectionName) =>
    conn.models[name] || conn.model(name, schema, collectionName);

const buildMembershipReturnUrls = (callbackBase, provider, transactionRef) => {
    if (!callbackBase) return { successUrl: "", cancelUrl: "" };
    const encodedTxn = encodeURIComponent(transactionRef);
    const sep = callbackBase.includes("?") ? "&" : "?";
    let successUrl = `${callbackBase}${sep}txn=${encodedTxn}&payment_status=success`;
    if (provider === "stripe") {
        successUrl += "&session_id={CHECKOUT_SESSION_ID}";
    }
    const cancelUrl = `${callbackBase}${sep}txn=${encodedTxn}&payment_status=cancel`;
    return { successUrl, cancelUrl };
};

const resolveNumericLimit = (limitResult) =>
    limitResult && typeof limitResult === "object"
        ? (limitResult.limited && Number.isFinite(Number(limitResult.limit)) ? Number(limitResult.limit) : null)
        : Number.isFinite(Number(limitResult)) ? Number(limitResult) : null;

const checkTierPlanLimit = async ({ adminDb, ownerId, MembershipPlanModel, excludePlanId = null }) => {
    const limit = resolveNumericLimit(await getOwnerPlanLimit(adminDb, ownerId, "membership_tiers"));
    if (limit === null) return { allowed: true, limit: null, currentCount: 0 };

    const countQuery = { ownerid: Number(ownerId), status: true };
    if (excludePlanId != null) {
        countQuery.planid = { $ne: Number(excludePlanId) };
    }
    const currentCount = await MembershipPlanModel.countDocuments(countQuery);
    if (currentCount >= limit) {
        return {
            allowed: false,
            limit,
            currentCount,
            message: `Active membership tier limit reached (${currentCount}/${limit}). Upgrade your subscription to add more tiers.`,
        };
    }
    return { allowed: true, limit, currentCount };
};

const loadPlanValidationContext = async (ownerDbConnection, ownerId, businessid) => {
    const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);
    const TaxModel = getModel(ownerDbConnection, "Tax", TaxSchema, "taxes");
    const [businessBranches, ownerTaxes] = await Promise.all([
        BranchModel.find({ ownerid: Number(ownerId), businessid: Number(businessid), status: true })
            .select("branchid branchname countryname currencyid currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
            .lean(),
        TaxModel.find({ ownerid: Number(ownerId), status: true })
            .select("taxid taxname country")
            .lean(),
    ]);
    return { businessBranches, ownerTaxes };
};

const normalizePlanBody = ({ body, existingPlan = null, businessDoc, businessBranches = [], ownerTaxes = [] }) => {
    const planType = ["paid", "tier_spend", "tier_visits"].includes(body.planType)
        ? body.planType
        : existingPlan?.planType || "paid";
    const billingCycle = ["monthly", "quarterly", "yearly", "lifetime", "none"].includes(body.billingCycle)
        ? body.billingCycle
        : planType === "paid"
            ? existingPlan?.billingCycle || "monthly"
            : "none";
    const durationDays = computeDurationDays(planType, billingCycle, body.durationDays ?? existingPlan?.durationDays);

    const rawBenefits = body.benefits && typeof body.benefits === "object" ? body.benefits : {};
    const discountType = ["percentage", "fixed"].includes(rawBenefits.discountType)
        ? rawBenefits.discountType
        : existingPlan?.benefits?.discountType === "fixed"
            ? "fixed"
            : "percentage";
    const rawDiscountVal = Number(rawBenefits.discountValue ?? existingPlan?.benefits?.discountValue ?? 0);
    const discountValue = Math.max(0, roundMoney(rawDiscountVal));
    if (discountType === "percentage" && discountValue > 100) {
        return { error: "Percentage discount cannot exceed 100%." };
    }

    const rawAllowances = Array.isArray(body.itemAllowances)
        ? body.itemAllowances
        : existingPlan?.itemAllowances || [];
    const itemAllowances = rawAllowances
        .filter((a) => Number.isFinite(Number(a.itemid)) && Number(a.maxQtyPerPeriod) > 0)
        .map((a) => ({
            itemid: Number(a.itemid),
            itemname: String(a.itemname || "").trim(),
            maxQtyPerPeriod: Math.max(1, Math.round(Number(a.maxQtyPerPeriod))),
            period: ["daily", "weekly", "monthly", "per_visit"].includes(a.period) ? a.period : "monthly",
        }));

    const rawBranchIds = Array.isArray(body.branchids)
        ? [...new Set(body.branchids.map((id) => Number(id)).filter(Number.isFinite))]
        : existingPlan?.branchids || [];
    const branchMap = new Map(businessBranches.map((b) => [Number(b.branchid), b]));
    const selectedBranchDocs = rawBranchIds.map((id) => branchMap.get(id)).filter(Boolean);
    if (rawBranchIds.length > 0 && selectedBranchDocs.length !== rawBranchIds.length && businessBranches.length > 0) {
        return { error: "One or more selected branches do not belong to the selected business." };
    }

    const branchPairs = new Set(
        selectedBranchDocs.map((b) => `${String(b.countryname || "").trim().toLowerCase()}::${String(b.currency || "").trim().toUpperCase()}`)
    );
    if (branchPairs.size > 1) {
        return { error: "Selected branches must belong to the same country and currency." };
    }

    const reqCurrency = String(body.currency ?? existingPlan?.currency ?? "").trim().toUpperCase();
    const reqCountry = String(body.country ?? existingPlan?.country ?? "").trim();

    let resolvedBranch = selectedBranchDocs[0] || null;
    if (!resolvedBranch && businessBranches.length > 0) {
        if (reqCurrency || reqCountry) {
            resolvedBranch =
                businessBranches.find((b) => {
                    const bCurr = String(b.currency || "").trim().toUpperCase();
                    const bCountry = String(b.countryname || "").trim().toLowerCase();
                    const currMatch = !reqCurrency || bCurr === reqCurrency;
                    const countryMatch = !reqCountry || bCountry === reqCountry.toLowerCase();
                    return currMatch && countryMatch;
                }) || null;
        } else {
            const uniquePairs = new Set(
                businessBranches.map((b) => `${String(b.countryname || "").trim().toLowerCase()}::${String(b.currency || "").trim().toUpperCase()}`)
            );
            if (uniquePairs.size === 1) {
                resolvedBranch = businessBranches[0];
            }
        }
    }

    if (selectedBranchDocs.length > 0 && (reqCurrency || reqCountry)) {
        const branchCurr = String(selectedBranchDocs[0].currency || "").trim().toUpperCase();
        const branchCountry = String(selectedBranchDocs[0].countryname || "").trim().toLowerCase();
        if ((reqCurrency && branchCurr && reqCurrency !== branchCurr) || (reqCountry && branchCountry && reqCountry.toLowerCase() !== branchCountry)) {
            return { error: "Selected currency/country does not match the selected branches." };
        }
    }

    const country = resolvedBranch?.countryname || reqCountry || "";
    const rawCurrencyId = resolvedBranch?.currencyid ?? body.currencyid ?? existingPlan?.currencyid ?? null;
    const currencyid = rawCurrencyId != null && rawCurrencyId !== "" && Number.isFinite(Number(rawCurrencyId))
        ? Number(rawCurrencyId)
        : null;
    const currency = String(resolvedBranch?.currency || reqCurrency || "").trim().toUpperCase();
    const currencysymbol = resolvedBranch?.currencysymbol || String(body.currencysymbol ?? existingPlan?.currencysymbol ?? "").trim();
    const currencyposition = resolvedBranch?.currencyposition || String(body.currencyposition ?? existingPlan?.currencyposition ?? "").trim();
    const rawDecimal = resolvedBranch?.decimal ?? body.decimal ?? existingPlan?.decimal;
    const decimal = rawDecimal != null && rawDecimal !== "" && Number.isFinite(Number(rawDecimal))
        ? Number(rawDecimal)
        : 2;
    const thousandseparator = resolvedBranch?.thousandseparator ?? body.thousandseparator ?? existingPlan?.thousandseparator ?? ",";
    const decimalseparator = resolvedBranch?.decimalseparator ?? body.decimalseparator ?? existingPlan?.decimalseparator ?? ".";

    if (businessBranches.length > 0 && (!currency || !country)) {
        return { error: "Please select a currency for this membership plan." };
    }

    const branchids = rawBranchIds;
    const ordertypes = Array.isArray(body.ordertypes) && body.ordertypes.length > 0
        ? body.ordertypes
        : existingPlan?.ordertypes || ["Quick Order", "Takeaway", "Pickup", "Delivery", "Dine-in"];
    const taxIds = Array.isArray(body.taxIds)
        ? [...new Set(body.taxIds.map((id) => Number(id)).filter(Number.isFinite))]
        : existingPlan?.taxIds || [];

    if (country && taxIds.length > 0 && ownerTaxes.length > 0) {
        const taxMap = new Map(ownerTaxes.map((t) => [Number(t.taxid), t]));
        const mismatchedTax = taxIds
            .map((id) => taxMap.get(id))
            .find((t) => t && t.country && String(t.country).trim().toLowerCase() !== country.trim().toLowerCase());
        if (mismatchedTax) {
            return { error: `Tax "${mismatchedTax.taxname}" belongs to ${mismatchedTax.country}, which does not match plan country ${country}.` };
        }
    }

    return {
        payload: {
            businessid: Number(businessDoc.businessid),
            businessname: businessDoc.businessname || "",
            country,
            currencyid,
            currency,
            currencysymbol,
            currencyposition,
            decimal,
            thousandseparator,
            decimalseparator,
            planname: String(body.planname ?? existingPlan?.planname ?? "").trim(),
            tagline: String(body.tagline ?? existingPlan?.tagline ?? "").trim(),
            badgeText: String(body.badgeText ?? existingPlan?.badgeText ?? "VIP").trim() || "VIP",
            badgeColor: String(body.badgeColor ?? existingPlan?.badgeColor ?? "#0d9488").trim() || "#0d9488",
            icon: String(body.icon ?? existingPlan?.icon ?? "crown").trim() || "crown",
            sortOrder: Math.max(0, Number(body.sortOrder ?? existingPlan?.sortOrder ?? 1) || 0),
            planLevel: branchids.length > 0 ? "branch" : "business",
            branchids,
            ordertypes,
            planType,
            billingCycle,
            durationDays,
            price: planType === "paid" ? Math.max(0, roundMoney(body.price ?? existingPlan?.price ?? 0)) : 0,
            signupFee: planType === "paid" ? Math.max(0, roundMoney(body.signupFee ?? existingPlan?.signupFee ?? 0)) : 0,
            taxIds,
            minSpend: planType === "tier_spend" ? Math.max(0, roundMoney(body.minSpend ?? existingPlan?.minSpend ?? 0)) : 0,
            minOrders: planType === "tier_visits" ? Math.max(0, Math.round(Number(body.minOrders ?? existingPlan?.minOrders ?? 0))) : 0,
            lookbackDays: Math.max(1, Math.round(Number(body.lookbackDays ?? existingPlan?.lookbackDays ?? 365))),
            tierRank: Math.max(1, Math.round(Number(body.tierRank ?? existingPlan?.tierRank ?? 1))),
            benefits: {
                discountType,
                discountValue,
                maxDiscountAmount:
                    discountType === "percentage" && rawBenefits.maxDiscountAmount != null && rawBenefits.maxDiscountAmount !== ""
                        ? Math.max(0, roundMoney(rawBenefits.maxDiscountAmount))
                        : discountType === "fixed"
                            ? 0
                            : null,
                minOrderAmount: Math.max(0, roundMoney(rawBenefits.minOrderAmount ?? existingPlan?.benefits?.minOrderAmount ?? 0)),
                priorityReservation: Boolean(rawBenefits.priorityReservation ?? existingPlan?.benefits?.priorityReservation ?? false),
                allowCouponStacking: Boolean(rawBenefits.allowCouponStacking ?? existingPlan?.benefits?.allowCouponStacking ?? false),
                monthlyDiscountLimit: rawBenefits.monthlyDiscountLimit != null && rawBenefits.monthlyDiscountLimit !== ""
                    ? Math.max(0, roundMoney(rawBenefits.monthlyDiscountLimit))
                    : null,
            },
            itemAllowances,
            status: body.status !== undefined ? Boolean(body.status) : (existingPlan?.status ?? true),
            termsAndConditions: String(body.termsAndConditions ?? existingPlan?.termsAndConditions ?? "").trim(),
        },
    };
};

/**
 * Creates a `PaymentTransaction` (`purpose: "membership" | "membership_renewal"`) and Pay-by-QR link
 * against the Business's configured `OwnerPaymentGateway` ({ ownerid, businessid }).
 */
const createMembershipGatewaySession = async ({
    req,
    owner,
    ownerDbConnection,
    membership,
    planDoc,
    requestedProvider = "",
    preferredBranchId = null,
    purpose = "membership",
    baseAmount = 0,
    taxAmount = 0,
    totalAmount = 0,
    collectedByName = "Owner",
    isRenewal = false,
}) => {
    const BusinessModel = getModel(ownerDbConnection, "Business", BusinessSchema);
    const GatewayModel = getModel(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);
    const PaymentTransactionModel = getModel(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);

    const [businessDoc, branchDoc, gatewayDoc, fiscalyearid] = await Promise.all([
        BusinessModel.findOne({ businessid: Number(membership.businessid) }).lean(),
        resolveDefaultBranchForBusiness(
            ownerDbConnection,
            membership.businessid,
            preferredBranchId || membership.branchid,
            planDoc?.currency || membership?.currency || null
        ),
        GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: Number(membership.businessid) }).lean(),
        resolveActiveFiscalYearId(ownerDbConnection, owner.ownerid),
    ]);

    if (!branchDoc?.branchid) {
        return { errorStatus: 400, errorMessage: "At least one branch must exist for this business to generate a payment QR/link." };
    }
    if (!Number.isFinite(fiscalyearid)) {
        return { errorStatus: 400, errorMessage: "An active Fiscal Year is required before creating online membership transactions." };
    }

    const currencyCode = String(planDoc.currency || branchDoc.currency || "USD").toUpperCase();
    const currencySymbol = planDoc.currencysymbol || branchDoc.currencysymbol || "$";
    const capability = getActivePublicGateways(gatewayDoc, currencyCode);
    if (!capability.onlineEnabled || capability.gateways.length === 0) {
        return {
            errorStatus: 400,
            errorMessage: "No active online payment gateway is configured for this business.",
        };
    }

    const normProvider = String(requestedProvider || "").trim().toLowerCase();
    const selectedGw = normProvider && normProvider !== "auto"
        ? capability.gateways.find((g) => g.id === normProvider)
        : capability.gateways[0];

    if (!selectedGw) {
        return {
            errorStatus: 400,
            errorMessage: `${normProvider || "Selected"} payment gateway is not enabled or supported for ${currencyCode}.`,
        };
    }

    const payableAmount = roundMoney(totalAmount);
    if (payableAmount <= 0) {
        return { errorStatus: 400, errorMessage: "Payable membership total must be greater than zero." };
    }

    const transactionRef = generateTransactionRef();
    const base = getRequestBaseUrl(req);
    const callbackBase = base
        ? `${base}/Customer/Order/PayLinkCallback?ownerId=${encodeURIComponent(String(owner.ownerid))}`
        : "";
    const { successUrl, cancelUrl } = buildMembershipReturnUrls(callbackBase, selectedGw.id, transactionRef);

    const session = await createGatewaySession({
        gatewayDoc,
        provider: selectedGw.id,
        amount: payableAmount,
        currency: currencyCode,
        purpose,
        description: `${businessDoc?.businessname || branchDoc.businessname || "SavoryOps"} - ${planDoc.planname} (${membership.memberCode})`,
        customer: {
            name: membership.customername || "",
            email: membership.customeremail || "",
            phone: membership.customerphone || "",
        },
        receiptRef: transactionRef,
        successUrl,
        cancelUrl,
        metadata: {
            ownerId: String(owner.ownerid),
            businessId: String(membership.businessid),
            branchId: String(branchDoc.branchid),
            transactionRef,
            membershipId: String(membership.membershipid),
            memberCode: membership.memberCode,
            planId: String(planDoc.planid),
            purpose,
        },
    });

    const txnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId: Number(branchDoc.branchid),
        businessId: Number(membership.businessid),
        currency: session.currency || currencyCode,
        source: branchDoc,
    });

    const nowIso = new Date().toISOString();
    await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
    await PaymentTransactionModel.create({
        transactionRef,
        purpose,
        ownerid: Number(owner.ownerid),
        businessid: Number(membership.businessid),
        branchid: Number(branchDoc.branchid),
        fiscalyearid,
        customerid: membership.customerid ?? null,
        customername: membership.customername || "",
        customerphone: membership.customerphone || "",
        channel: "owner_panel",
        provider: selectedGw.id,
        mode: session.mode || selectedGw.mode || "sandbox",
        providerOrderId: session.providerOrderId || "",
        providerSessionId: session.providerSessionId || "",
        ...txnCurrencyMeta,
        amount: payableAmount,
        status: "created",
        pendingPayload: {
            membershipMongoId: String(membership._id),
            membershipId: Number(membership.membershipid),
            memberCode: membership.memberCode,
            planId: Number(planDoc.planid),
            planName: planDoc.planname,
            durationDays: Number(planDoc.durationDays || 0),
            baseAmount: roundMoney(baseAmount),
            taxAmount: roundMoney(taxAmount),
            totalAmount: payableAmount,
            isRenewal: Boolean(isRenewal),
            businessname: businessDoc?.businessname || branchDoc.businessname || "",
            branchname: branchDoc.branchname || "",
            customerid: membership.customerid ?? null,
            customername: membership.customername || "",
            customerphone: membership.customerphone || "",
            customeremail: membership.customeremail || "",
            checkoutUrl: session.checkoutUrl || "",
            approvalUrl: session.approvalUrl || "",
            collectedByName,
        },
        targetEntityId: String(membership.membershipid),
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    const paymentUrl = base
        ? `${base}/Customer/Order/PayLink/${encodeURIComponent(String(branchDoc.branchid))}/${encodeURIComponent(transactionRef)}`
        : (session.checkoutUrl || session.approvalUrl || "");
    const qrCodeDataUrl = paymentUrl
        ? await QRCode.toDataURL(paymentUrl, { width: 320, margin: 2 })
        : "";

    return {
        transactionRef,
        provider: selectedGw.id,
        mode: session.mode || selectedGw.mode || "sandbox",
        amount: payableAmount,
        currency: session.currency || currencyCode,
        currencySymbol,
        branchid: Number(branchDoc.branchid),
        paymentUrl,
        qrCodeDataUrl,
        availableGateways: capability.gateways,
    };
};

// GET /Owner/Marketing/GetMembershipFormDependencies/:ownerId
const get_membership_form_dependencies = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { adminDb, owner, ownerDbConnection } = ctx;
        const managerBranchId = resolveManagerBranchScope(req);

        const BusinessModel = getModel(ownerDbConnection, "Business", BusinessSchema);
        const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);
        const TaxModel = getModel(ownerDbConnection, "Tax", TaxSchema, "taxes");
        const ItemModel = getModel(ownerDbConnection, "Item", ItemSchema);
        const GatewayModel = getModel(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

        const branchQuery = managerBranchId != null
            ? { ownerid: owner.ownerid, branchid: managerBranchId, status: true }
            : { ownerid: owner.ownerid, status: true };

        const [
            businesses,
            branches,
            taxes,
            items,
            gatewayDocs,
            tierLimit,
            memberLimit,
            activeTiersCount,
            activeMembersCount,
        ] = await Promise.all([
            BusinessModel.find({ ownerid: owner.ownerid, status: true })
                .select("businessid businessname")
                .sort({ businessname: 1 })
                .lean(),
            BranchModel.find(branchQuery)
                .select("branchid branchname businessid currencyid currency currencysymbol currencyposition decimal thousandseparator decimalseparator countryname")
                .sort({ branchname: 1 })
                .lean(),
            TaxModel.find({ ownerid: owner.ownerid, status: true })
                .select("taxid taxname taxtype taxcomputation price country currency currencysymbol currencyposition thousandseparator decimalseparator decimal")
                .sort({ taxname: 1 })
                .lean(),
            ItemModel.find({ ownerid: owner.ownerid })
                .select("itemid itemname itemcategoryid itemcategoryname branches.businessid branches.branchid")
                .sort({ itemname: 1 })
                .lean(),
            GatewayModel.find({ ownerid: owner.ownerid }).lean(),
            getOwnerPlanLimit(adminDb, owner.ownerid, "membership_tiers"),
            getOwnerPlanLimit(adminDb, owner.ownerid, "memberships"),
            MembershipPlanModel.countDocuments({ ownerid: owner.ownerid, status: true }),
            CustomerMembershipModel.countDocuments({ ownerid: owner.ownerid, status: "active" }),
        ]);

        const branchCurrencyByBusiness = new Map();
        branches.forEach((b) => {
            if (!branchCurrencyByBusiness.has(Number(b.businessid))) {
                branchCurrencyByBusiness.set(Number(b.businessid), {
                    currency: String(b.currency || "USD").toUpperCase(),
                    currencysymbol: b.currencysymbol || "$",
                    branchid: Number(b.branchid),
                });
            }
        });

        const gatewaySummaries = businesses.map((biz) => {
            const doc = gatewayDocs.find((g) => Number(g.businessid) === Number(biz.businessid)) || null;
            const info = branchCurrencyByBusiness.get(Number(biz.businessid)) || {
                currency: "USD",
                currencysymbol: "$",
                branchid: null,
            };
            const capability = getActivePublicGateways(doc, info.currency);
            return {
                businessid: Number(biz.businessid),
                defaultBranchId: info.branchid,
                currency: info.currency,
                currencysymbol: info.currencysymbol,
                onlineEnabled: capability.onlineEnabled,
                gateways: capability.gateways,
            };
        });

        return res.status(200).json({
            businesses,
            branches,
            taxes,
            items,
            gatewaySummaries,
            planLimits: {
                membershipTiers: { limit: resolveNumericLimit(tierLimit), used: activeTiersCount },
                memberships: { limit: resolveNumericLimit(memberLimit), used: activeMembersCount },
            },
        });
    } catch (error) {
        console.error("Error fetching membership form dependencies:", error);
        return res.status(500).json({ message: "Server error fetching membership form dependencies." });
    }
};

// GET /Owner/Marketing/GetMembershipPlans/:ownerId
const get_membership_plans = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { adminDb, owner, ownerDbConnection } = ctx;
        const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

        const query = { ownerid: Number(owner.ownerid) };
        if (req.query.businessid && req.query.businessid !== "all") {
            const bizId = Number(req.query.businessid);
            if (Number.isFinite(bizId)) query.businessid = bizId;
        }
        if (req.query.planType && req.query.planType !== "all") {
            query.planType = String(req.query.planType);
        }
        if (req.query.search) {
            const safeRegex = new RegExp(String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            query.$or = [{ planname: safeRegex }, { tagline: safeRegex }, { businessname: safeRegex }];
        }

        const [plans, memberCountsAgg, tierLimit, memberLimit, activeTiersCount, activeMembersCount, dateFmt] = await Promise.all([
            MembershipPlanModel.find(query).sort({ sortOrder: 1, tierRank: 1, planid: -1 }).lean(),
            CustomerMembershipModel.aggregate([
                { $match: { ownerid: Number(owner.ownerid), status: "active" } },
                { $group: { _id: "$planid", activeCount: { $sum: 1 }, totalCount: { $sum: 1 } } },
            ]),
            getOwnerPlanLimit(adminDb, owner.ownerid, "membership_tiers"),
            getOwnerPlanLimit(adminDb, owner.ownerid, "memberships"),
            MembershipPlanModel.countDocuments({ ownerid: Number(owner.ownerid), status: true }),
            CustomerMembershipModel.countDocuments({ ownerid: Number(owner.ownerid), status: "active" }),
            getOwnerDateFormatters(ownerDbConnection, owner.ownerid),
        ]);

        const countMap = new Map(memberCountsAgg.map((row) => [Number(row._id), row]));
        const enrichedPlans = plans.map((plan) => ({
            ...plan,
            activeMemberCount: countMap.get(Number(plan.planid))?.activeCount || 0,
            totalMemberCount: countMap.get(Number(plan.planid))?.totalCount || 0,
            createdAtFormatted: dateFmt.formatDateTime(plan.createdAt),
            updatedAtFormatted: dateFmt.formatDateTime(plan.updatedAt),
        }));

        return res.status(200).json({
            plans: enrichedPlans,
            planLimits: {
                membershipTiers: { limit: resolveNumericLimit(tierLimit), used: activeTiersCount },
                memberships: { limit: resolveNumericLimit(memberLimit), used: activeMembersCount },
            },
        });
    } catch (error) {
        console.error("Error fetching membership plans:", error);
        return res.status(500).json({ message: "Server error fetching membership plans." });
    }
};

// GET /Owner/Marketing/GetMembershipPlan/:ownerId/:planId
const get_membership_plan_by_id = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { MembershipPlanModel } = getMembershipModels(ctx.ownerDbConnection);
        const query = buildIdOrNumericQuery(req.params.planId, "planid");
        if (!query) return res.status(400).json({ message: "Invalid membership plan ID." });

        const [plan, dateFmt] = await Promise.all([
            MembershipPlanModel.findOne({ ownerid: Number(ctx.owner.ownerid), ...query }).lean(),
            getOwnerDateFormatters(ctx.ownerDbConnection, ctx.owner.ownerid),
        ]);
        if (!plan) return res.status(404).json({ message: "Membership plan not found." });

        return res.status(200).json({
            plan: {
                ...plan,
                createdAtFormatted: dateFmt.formatDateTime(plan.createdAt),
                updatedAtFormatted: dateFmt.formatDateTime(plan.updatedAt),
            },
        });
    } catch (error) {
        console.error("Error fetching membership plan:", error);
        return res.status(500).json({ message: "Server error fetching membership plan." });
    }
};

// POST /Owner/Marketing/AddMembershipPlan/:ownerId
const add_membership_plan = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { adminDb, owner, ownerDbConnection } = ctx;
        const BusinessModel = getModel(ownerDbConnection, "Business", BusinessSchema);
        const { MembershipPlanModel } = getMembershipModels(ownerDbConnection);

        const businessid = Number(req.body.businessid);
        if (!Number.isFinite(businessid)) {
            return res.status(400).json({ message: "Business selection is required." });
        }
        const businessDoc = await BusinessModel.findOne({ ownerid: Number(owner.ownerid), businessid }).lean();
        if (!businessDoc) {
            return res.status(404).json({ message: "Selected business not found." });
        }

        const limitCheck = await checkTierPlanLimit({ adminDb, ownerId: owner.ownerid, MembershipPlanModel });
        if (!limitCheck.allowed) {
            return res.status(403).json({ message: limitCheck.message });
        }

        const { businessBranches, ownerTaxes } = await loadPlanValidationContext(ownerDbConnection, owner.ownerid, businessid);
        const normalized = normalizePlanBody({ body: req.body, businessDoc, businessBranches, ownerTaxes });
        if (normalized.error) {
            return res.status(400).json({ message: normalized.error });
        }
        if (!normalized.payload.planname) {
            return res.status(400).json({ message: "Plan name is required." });
        }

        const nowIso = new Date().toISOString();
        const planid = await getNextNumericId(MembershipPlanModel, "planid");
        const created = await MembershipPlanModel.create({
            planid,
            ownerid: Number(owner.ownerid),
            ...normalized.payload,
            status: true,
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        return res.status(201).json({ message: "Membership plan created successfully.", plan: created });
    } catch (error) {
        console.error("Error creating membership plan:", error);
        return res.status(500).json({ message: "Server error creating membership plan." });
    }
};

// PUT /Owner/Marketing/UpdateMembershipPlan/:ownerId/:planId
const update_membership_plan = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { adminDb, owner, ownerDbConnection } = ctx;
        const BusinessModel = getModel(ownerDbConnection, "Business", BusinessSchema);
        const { MembershipPlanModel } = getMembershipModels(ownerDbConnection);

        const planQuery = buildIdOrNumericQuery(req.params.planId, "planid");
        if (!planQuery) return res.status(400).json({ message: "Invalid membership plan ID." });

        const existingPlan = await MembershipPlanModel.findOne({ ownerid: Number(owner.ownerid), ...planQuery });
        if (!existingPlan) return res.status(404).json({ message: "Membership plan not found." });

        const businessid = Number(req.body.businessid ?? existingPlan.businessid);
        const businessDoc = await BusinessModel.findOne({ ownerid: Number(owner.ownerid), businessid }).lean();
        if (!businessDoc) {
            return res.status(404).json({ message: "Selected business not found." });
        }

        const nextStatus = req.body.status !== undefined ? Boolean(req.body.status) : existingPlan.status;
        if (nextStatus && !existingPlan.status) {
            const limitCheck = await checkTierPlanLimit({
                adminDb,
                ownerId: owner.ownerid,
                MembershipPlanModel,
                excludePlanId: existingPlan.planid,
            });
            if (!limitCheck.allowed) {
                return res.status(403).json({ message: limitCheck.message });
            }
        }

        const { businessBranches, ownerTaxes } = await loadPlanValidationContext(ownerDbConnection, owner.ownerid, businessid);
        const normalized = normalizePlanBody({ body: req.body, existingPlan, businessDoc, businessBranches, ownerTaxes });
        if (normalized.error) {
            return res.status(400).json({ message: normalized.error });
        }
        if (!normalized.payload.planname) {
            return res.status(400).json({ message: "Plan name is required." });
        }

        Object.assign(existingPlan, normalized.payload, { updatedAt: new Date().toISOString() });
        await existingPlan.save();

        return res.status(200).json({ message: "Membership plan updated successfully.", plan: existingPlan });
    } catch (error) {
        console.error("Error updating membership plan:", error);
        return res.status(500).json({ message: "Server error updating membership plan." });
    }
};

// PATCH /Owner/Marketing/ToggleMembershipPlanStatus/:ownerId/:planId
const toggle_membership_plan_status = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { adminDb, owner, ownerDbConnection } = ctx;
        const { MembershipPlanModel } = getMembershipModels(ownerDbConnection);
        const planQuery = buildIdOrNumericQuery(req.params.planId, "planid");
        if (!planQuery) return res.status(400).json({ message: "Invalid membership plan ID." });

        const plan = await MembershipPlanModel.findOne({ ownerid: Number(owner.ownerid), ...planQuery });
        if (!plan) return res.status(404).json({ message: "Membership plan not found." });

        const nextStatus = req.body?.status !== undefined ? Boolean(req.body.status) : !plan.status;
        if (nextStatus && !plan.status) {
            const limitCheck = await checkTierPlanLimit({
                adminDb,
                ownerId: owner.ownerid,
                MembershipPlanModel,
                excludePlanId: plan.planid,
            });
            if (!limitCheck.allowed) {
                return res.status(403).json({ message: limitCheck.message });
            }
        }

        plan.status = nextStatus;
        plan.updatedAt = new Date().toISOString();
        await plan.save();

        return res.status(200).json({ message: "Membership plan status updated.", plan });
    } catch (error) {
        console.error("Error toggling membership plan status:", error);
        return res.status(500).json({ message: "Server error toggling membership plan status." });
    }
};

// DELETE /Owner/Marketing/DeleteMembershipPlan/:ownerId/:planId
const delete_membership_plan = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ctx.ownerDbConnection);
        const planQuery = buildIdOrNumericQuery(req.params.planId, "planid");
        if (!planQuery) return res.status(400).json({ message: "Invalid membership plan ID." });

        const plan = await MembershipPlanModel.findOne({ ownerid: Number(ctx.owner.ownerid), ...planQuery }).lean();
        if (!plan) return res.status(404).json({ message: "Membership plan not found." });

        const hasOpenMembers = await CustomerMembershipModel.exists({
            ownerid: Number(ctx.owner.ownerid),
            planid: Number(plan.planid),
            status: { $in: ["active", "pending_payment"] },
        });
        if (hasOpenMembers) {
            return res.status(400).json({
                message: "Cannot delete a plan with active or pending members. Disable it instead.",
            });
        }

        await MembershipPlanModel.deleteOne({ _id: plan._id });
        return res.status(200).json({ message: "Membership plan deleted successfully." });
    } catch (error) {
        console.error("Error deleting membership plan:", error);
        return res.status(500).json({ message: "Server error deleting membership plan." });
    }
};

// GET /Owner/Marketing/GetMembers/:ownerId
const get_members = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection } = ctx;
        const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
        await syncMembershipLifecycleStates(CustomerMembershipModel, owner.ownerid);

        const managerBranchId = resolveManagerBranchScope(req);
        const query = { ownerid: Number(owner.ownerid) };
        if (managerBranchId != null) {
            query.branchid = managerBranchId;
        } else if (req.query.branchid && req.query.branchid !== "all") {
            const bId = Number(req.query.branchid);
            if (Number.isFinite(bId)) query.branchid = bId;
        }
        if (req.query.businessid && req.query.businessid !== "all") {
            const bizId = Number(req.query.businessid);
            if (Number.isFinite(bizId)) query.businessid = bizId;
        }
        if (req.query.planid && req.query.planid !== "all") {
            const pId = Number(req.query.planid);
            if (Number.isFinite(pId)) query.planid = pId;
        }
        if (req.query.search) {
            const safeRegex = new RegExp(String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            query.$or = [
                { customername: safeRegex },
                { customerphone: safeRegex },
                { customeremail: safeRegex },
                { memberCode: safeRegex },
                { planname: safeRegex },
                { "planSnapshot.planname": safeRegex },
            ];
        }

        const [membersRaw, dateFmt] = await Promise.all([
            CustomerMembershipModel.find(query).sort({ membershipid: -1 }).lean(),
            getOwnerDateFormatters(ownerDbConnection, owner.ownerid),
        ]);

        const nowMs = Date.now();
        const inSevenDaysMs = nowMs + 7 * 24 * 60 * 60 * 1000;

        let totalActive = 0;
        let expiringSoon = 0;
        let totalOrders = 0;

        const members = membersRaw.map((m) => {
            if (m.status === "active") {
                totalActive += 1;
                if (m.endDate) {
                    const endMs = new Date(m.endDate).getTime();
                    if (Number.isFinite(endMs) && endMs >= nowMs && endMs <= inSevenDaysMs) {
                        expiringSoon += 1;
                    }
                }
            }
            totalOrders += Number(m.memberOrdersCount || 0);
            return formatMemberDates(m, dateFmt);
        });

        return res.status(200).json({
            members,
            kpis: {
                totalMembers: members.length,
                totalActive,
                expiringSoon,
                totalOrders,
            },
        });
    } catch (error) {
        console.error("Error fetching members:", error);
        return res.status(500).json({ message: "Server error fetching members." });
    }
};

// GET /Owner/Marketing/GetMemberDetails/:ownerId/:membershipId
const get_member_details = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection } = ctx;
        const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
        await syncMembershipLifecycleStates(CustomerMembershipModel, owner.ownerid);

        const memberQuery = buildIdOrNumericQuery(req.params.membershipId, "membershipid");
        if (!memberQuery) return res.status(400).json({ message: "Invalid membership ID." });

        const [member, dateFmt] = await Promise.all([
            CustomerMembershipModel.findOne({ ownerid: Number(owner.ownerid), ...memberQuery }).lean(),
            getOwnerDateFormatters(ownerDbConnection, owner.ownerid),
        ]);
        if (!member) return res.status(404).json({ message: "Member record not found." });

        const PaymentTransactionModel = getModel(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);
        const transactions = await PaymentTransactionModel.find({
            ownerid: Number(owner.ownerid),
            targetEntityId: String(member.membershipid),
            purpose: { $in: ["membership", "membership_renewal"] },
        })
            .sort({ createdAt: -1 })
            .limit(20)
            .lean();

        const formattedMember = formatMemberDates(member, dateFmt);

        const formattedTransactions = transactions.map((t) => ({
            ...t,
            createdAtFormatted: dateFmt.formatDateTime(t.createdAt),
        }));

        return res.status(200).json({ member: formattedMember, transactions: formattedTransactions });
    } catch (error) {
        console.error("Error fetching member details:", error);
        return res.status(500).json({ message: "Server error fetching member details." });
    }
};

// POST /Owner/Marketing/CreateMembershipPaymentLink/:ownerId/:membershipId
const create_membership_payment_link = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection } = ctx;
        const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
        const memberQuery = buildIdOrNumericQuery(req.params.membershipId, "membershipid");
        if (!memberQuery) return res.status(400).json({ message: "Invalid membership ID." });

        const member = await CustomerMembershipModel.findOne({ ownerid: Number(owner.ownerid), ...memberQuery });
        if (!member) return res.status(404).json({ message: "Membership record not found." });

        const targetPlanId = req.body.planId != null ? Number(req.body.planId) : Number(member.planid);
        const planDoc = await MembershipPlanModel.findOne({ ownerid: Number(owner.ownerid), planid: targetPlanId }).lean();
        if (!planDoc) return res.status(404).json({ message: "Membership plan not found." });

        const isRenewal = member.status !== "pending_payment";
        const basePrice = isRenewal
            ? Number(planDoc.price || 0)
            : Number(planDoc.price || 0) + Number(planDoc.signupFee || 0);
        const pricing = await resolveMemberTaxBreakdown({
            ownerDbConnection,
            baseAmount: basePrice,
            taxIds: planDoc.taxIds || [],
        });

        const sessionResult = await createMembershipGatewaySession({
            req,
            owner,
            ownerDbConnection,
            membership: member,
            planDoc,
            requestedProvider: req.body.provider || req.body.gateway || "",
            preferredBranchId: req.body.branchId || member.branchid,
            purpose: isRenewal ? "membership_renewal" : "membership",
            baseAmount: pricing.baseAmount,
            taxAmount: pricing.taxAmount,
            totalAmount: pricing.totalAmount,
            collectedByName: getActorDisplayName(req),
            isRenewal,
        });

        if (sessionResult.errorStatus) {
            return res.status(sessionResult.errorStatus).json({ message: sessionResult.errorMessage });
        }

        return res.status(200).json({
            ...sessionResult,
            membershipid: member.membershipid,
            memberCode: member.memberCode,
        });
    } catch (error) {
        console.error("Error creating membership payment link:", error);
        return res.status(400).json({ message: error.message || "Failed to create membership payment link." });
    }
};

// GET /Owner/Marketing/GetMembershipPaymentLinkStatus/:ownerId/:membershipId/:transactionRef
const get_membership_payment_link_status = async (req, res) => {
    try {
        const ctx = await resolveOwnerContext(req, req.params.ownerId, true);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection } = ctx;
        const PaymentTransactionModel = getModel(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);
        const { CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

        const memberQuery = buildIdOrNumericQuery(req.params.membershipId, "membershipid");
        const transactionRef = String(req.params.transactionRef || "").trim();
        if (!memberQuery || !transactionRef) {
            return res.status(400).json({ message: "membershipId and transactionRef are required." });
        }

        const [txn, member] = await Promise.all([
            PaymentTransactionModel.findOne({ ownerid: Number(owner.ownerid), transactionRef }).lean(),
            CustomerMembershipModel.findOne({ ownerid: Number(owner.ownerid), ...memberQuery }).lean(),
        ]);
        if (!txn) return res.status(404).json({ message: "Payment transaction not found." });

        return res.status(200).json({
            transactionRef: txn.transactionRef,
            provider: txn.provider,
            status: txn.status,
            amount: txn.amount,
            currency: txn.currency,
            membershipStatus: member?.status || "pending_payment",
            memberCode: member?.memberCode || "",
            failureReason: txn.failureReason || "",
        });
    } catch (error) {
        console.error("Error polling membership payment link status:", error);
        return res.status(500).json({ message: "Server error polling membership payment status." });
    }
};

// POST /Owner/Home/PosValidateMembership/:ownerId/:branchId
// POST /Employee/Order/.../ValidateMembership/:ownerId/:branchId
const validate_membership_pos = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const defaultChannel = String(req.originalUrl || "").startsWith("/Employee") ? "employee_app" : "pos";
        const {
            ordertype = "",
            customerid = null,
            customerId = null,
            phone = "",
            memberCode = "",
            membercode = "",
            membershipId = null,
            items = [],
            channel = defaultChannel,
            excludeOrderId = null,
        } = req.body || {};
        const subtotalprice = req.body?.subtotalprice ?? req.body?.subtotal ?? req.body?.subTotal ?? 0;

        const ctx = await resolveOwnerContext(req, ownerId, false);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { adminDb, owner, ownerDbConnection } = ctx;

        const enabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership");
        if (!enabled) {
            return res.status(200).json({ enabled: false, valid: false, membership: null });
        }

        const BranchModel = getModel(ownerDbConnection, "Branches", BranchSchema);
        const BranchSettingModel = getModel(ownerDbConnection, "BranchSetting", BranchSettingSchema);
        const MiscSettingModel = getModel(ownerDbConnection, "MiscSetting", MiscSettingSchema);

        const branchQuery = buildIdOrNumericQuery(branchId, "branchid");
        if (!branchQuery) return res.status(400).json({ message: "Invalid branch ID." });

        const branchData = await BranchModel.findOne(branchQuery).lean();
        if (!branchData) return res.status(404).json({ message: "Branch not found." });

        const [branchSetting, miscSetting] = await Promise.all([
            BranchSettingModel.findOne({ branchid: Number(branchData.branchid) }).lean(),
            MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).lean(),
        ]);

        const validation = await validateAndComputeMembershipBenefits({
            ownerDbConnection,
            adminDb,
            ownerId: owner.ownerid,
            businessId: branchData.businessid,
            branchId: branchData.branchid,
            orderType: ordertype,
            channel,
            subtotalprice: Number(subtotalprice) || 0,
            items: Array.isArray(items) ? items : [],
            branchSetting: branchSetting || {},
            reqBody: req.body || {},
            customerId: customerId ?? customerid ?? null,
            customerPhone: phone,
            memberCode: memberCode || membercode,
            membershipId,
            timeZone: miscSetting?.timeZone || "UTC",
            decimalPlaces: branchData.decimal ?? 2,
            excludeOrderId,
            skipModuleCheck: true,
        });

        if (!validation.valid) {
            const explicit = Boolean(String(memberCode || membercode || "").trim() || membershipId != null);
            return res.status(explicit ? (validation.statusCode || 400) : 200).json({
                enabled: true,
                valid: false,
                message: validation.message || "",
                membership: null,
                membershipDiscountAmount: 0,
            });
        }

        return res.status(200).json({
            enabled: true,
            valid: true,
            message: "Membership benefits applied.",
            membership: validation.membershipSnapshot,
            membershipDiscountAmount: validation.totalDiscountAmount,
            orderDiscount: validation.orderDiscount,
            allowanceSavings: validation.allowanceSavings,
            totalSavings: validation.totalSavings,
            allowCouponStacking: validation.allowCouponStacking,
            endDate: validation.membership?.endDate || null,
            benefits: validation.benefits || {},
        });
    } catch (error) {
        console.error("Error validating membership for order:", error);
        return res.status(500).json({ message: "Server error validating membership." });
    }
};

module.exports = {
    get_membership_form_dependencies,
    get_membership_plans,
    get_membership_plan_by_id,
    add_membership_plan,
    update_membership_plan,
    toggle_membership_plan_status,
    delete_membership_plan,
    get_members,
    get_member_details,
    create_membership_payment_link,
    get_membership_payment_link_status,
    validate_membership_pos,
};