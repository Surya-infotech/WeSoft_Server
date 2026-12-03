const crypto = require("crypto");
const moment = require("moment-timezone");
const MembershipPlanSchema = require("../models/Owner/Marketing/membership-plan-model");
const CustomerMembershipSchema = require("../models/Owner/Marketing/customer-membership-model");
const TaxSchema = require("../models/Owner/System/tax-model");
const FiscalYearSchema = require("../models/Owner/System/Setting/fiscalyear-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../models/Owner/System/Setting/miscsetting-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const CustomerDBMembership = require("../models/Customer/Profile/customer-membership-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const CustomerModel = require("../models/UserType/customer-model");
const { notifyCustomerOnMembershipEvent } = require("./fcmNotificationService");
const { sendMembershipEventEmail } = require("./membershipEmailService");

const DURATION_DEFAULTS = {
    monthly: 30,
    quarterly: 90,
    yearly: 365,
    lifetime: 0,
    none: 0,
};

const getMembershipModels = (ownerDbConnection) => {
    const MembershipPlanModel =
        ownerDbConnection.models.MembershipPlan ||
        ownerDbConnection.model("MembershipPlan", MembershipPlanSchema);
    const CustomerMembershipModel =
        ownerDbConnection.models.CustomerMembership ||
        ownerDbConnection.model("CustomerMembership", CustomerMembershipSchema);
    return { MembershipPlanModel, CustomerMembershipModel };
};

const getCustomerDBMembershipModel = async () => {
    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    if (!customerDbConnection) return null;
    return CustomerDBMembership(customerDbConnection);
};

const toCustomerDBPayload = (membershipDoc) => {
    if (!membershipDoc) return null;
    const plain = typeof membershipDoc.toObject === "function" ? membershipDoc.toObject() : { ...membershipDoc };
    delete plain._id;
    delete plain.__v;
    if (plain.planSnapshot && typeof plain.planSnapshot === "object") {
        const snap = plain.planSnapshot;
        delete plain.planSnapshot;
        for (const [key, val] of Object.entries(snap)) {
            if (plain[key] === undefined) {
                plain[key] = val;
            }
        }
    }
    delete plain.tierRank;
    delete plain.currencyid;
    delete plain.gatewaySubscriptionId;
    delete plain.taxIds;
    const ownerid = Number(plain.ownerid);
    const membershipid = Number(plain.membershipid);
    if (!Number.isFinite(ownerid) || !Number.isFinite(membershipid)) return null;
    return {
        ...plain,
        ownerid,
        membershipid,
    };
};

/**
 * Mirrors a single tenant CustomerMembership document into CustomerDB (`customermemberships`).
 */
const syncMembershipDocToCustomerDB = async (membershipDoc) => {
    try {
        const payload = toCustomerDBPayload(membershipDoc);
        if (!payload) return null;
        const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
        if (!CustomerDBMembershipModel) return null;
        return await CustomerDBMembershipModel.findOneAndUpdate(
            { ownerid: payload.ownerid, membershipid: payload.membershipid },
            {
                $set: payload,
                $unset: { planSnapshot: "", tierRank: "", currencyid: "", gatewaySubscriptionId: "", taxIds: "" },
            },
            { upsert: true, new: true }
        ).lean();
    } catch (error) {
        console.error("Failed syncing membership to CustomerDB:", error);
        return null;
    }
};

const normalizePhoneDigits = (val) => String(val || "").replace(/\D/g, "");

const roundMoney = (num) => Math.round((Number(num || 0) + Number.EPSILON) * 100) / 100;

const computeDurationDays = (planType, billingCycle, rawDurationDays) => {
    if (planType !== "paid" || billingCycle === "lifetime" || billingCycle === "none") {
        return 0;
    }
    const parsed = Number(rawDurationDays);
    if (Number.isFinite(parsed) && parsed > 0) {
        return Math.round(parsed);
    }
    return DURATION_DEFAULTS[billingCycle] ?? 30;
};

const computeEndDateIso = (baseDateInput, durationDays) => {
    const days = Number(durationDays || 0);
    if (!Number.isFinite(days) || days <= 0) return null;
    const baseMs = baseDateInput ? new Date(baseDateInput).getTime() : Date.now();
    const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
    return new Date(safeBase + days * 24 * 60 * 60 * 1000).toISOString();
};

const buildBusinessBranchNameMap = async (ownerDbConnection, businessId) => {
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);
    const branches = await BranchModel.find({
        ...(businessId != null ? { businessid: Number(businessId) } : {}),
    })
        .select("branchid branchname")
        .lean();
    return new Map(branches.map((b) => [Number(b.branchid), b.branchname || ""]));
};

const buildOwnerTaxMap = async (ownerDbConnection, ownerId = null) => {
    const TaxModel = ownerDbConnection.models.Tax || ownerDbConnection.model("Tax", TaxSchema);
    const taxes = await TaxModel.find({
        ...(ownerId != null ? { ownerid: Number(ownerId) } : {}),
    })
        .select("taxid taxname taxtype taxcomputation price status")
        .lean();
    return new Map(taxes.map((t) => [Number(t.taxid), t]));
};

const buildTaxDetailEntry = (taxDoc, baseAmount = 0) => {
    const taxtype = String(taxDoc?.taxtype || "percentage").toLowerCase() === "fixed" ? "fixed" : "percentage";
    const taxcomputation = String(taxDoc?.taxcomputation || "exclusive").toLowerCase() === "inclusive"
        ? "inclusive"
        : "exclusive";
    const price = Math.max(0, Number(taxDoc?.price || 0));
    const base = Math.max(0, Number(baseAmount || 0));

    let calculatedAmount = 0;
    if (base > 0 && price > 0) {
        if (taxcomputation === "inclusive") {
            calculatedAmount = taxtype === "percentage"
                ? roundMoney((base * price) / (100 + price))
                : roundMoney(Math.min(base, price));
        } else {
            calculatedAmount = taxtype === "percentage"
                ? roundMoney((base * price) / 100)
                : roundMoney(price);
        }
    }

    return {
        taxid: Number(taxDoc.taxid),
        taxname: taxDoc.taxname || "",
        taxtype,
        taxcomputation,
        price,
        calculatedAmount,
    };
};

const resolvePlanTaxesList = ({ plan, taxMap = null, resolvedTaxDetails = null }) => {
    if (Array.isArray(resolvedTaxDetails) && resolvedTaxDetails.length > 0) {
        return resolvedTaxDetails.map((t) => ({
            taxid: Number(t.taxid),
            taxname: t.taxname || "",
            taxtype: String(t.taxtype || "percentage").toLowerCase() === "fixed" ? "fixed" : "percentage",
            taxcomputation: String(t.taxcomputation || "exclusive").toLowerCase() === "inclusive" ? "inclusive" : "exclusive",
            price: Math.max(0, Number(t.price || 0)),
            calculatedAmount: Math.max(0, Number(t.calculatedAmount || 0)),
        }));
    }

    const baseAmount = Number(plan?.price || 0);
    if (Array.isArray(plan?.taxes) && plan.taxes.length > 0) {
        return plan.taxes
            .filter((t) => Number.isFinite(Number(t?.taxid)))
            .map((t) => buildTaxDetailEntry(t, baseAmount));
    }

    const rawIds = Array.isArray(plan?.taxIds)
        ? plan.taxIds.map(Number).filter(Number.isFinite)
        : [];
    if (rawIds.length === 0 || !taxMap) return [];

    return rawIds
        .map((id) => (taxMap instanceof Map ? taxMap.get(id) : taxMap?.[id]))
        .filter(Boolean)
        .map((taxDoc) => buildTaxDetailEntry(taxDoc, baseAmount));
};

const buildPlanSnapshot = (plan, branchMap = null, taxMap = null, resolvedTaxDetails = null) => {
    const branchids = Array.isArray(plan?.branchids)
        ? plan.branchids.map(Number).filter(Number.isFinite)
        : [];
    const eligibleBranches =
        plan?.planLevel === "branch" && branchids.length > 0
            ? branchids.map((id) => ({
                  branchid: id,
                  branchname:
                      (branchMap instanceof Map ? branchMap.get(id) : branchMap?.[id]) ||
                      (Array.isArray(plan?.eligibleBranches)
                          ? plan.eligibleBranches.find((b) => Number(b.branchid) === id)?.branchname
                          : "") ||
                      "",
              }))
            : [];

    return {
        planid: Number(plan.planid),
        planname: plan.planname || "",
        tagline: plan.tagline || "",
        planType: plan.planType || "paid",
        planLevel: plan.planLevel || "business",
        branchids,
        eligibleBranches,
        ordertypes: Array.isArray(plan.ordertypes) ? [...plan.ordertypes] : [],
        billingCycle: plan.billingCycle || "monthly",
        durationDays: Number(plan.durationDays || 0),
        price: Number(plan.price || 0),
        signupFee: Number(plan.signupFee || 0),
        taxes: resolvePlanTaxesList({ plan, taxMap, resolvedTaxDetails }),
        minSpend: Number(plan.minSpend || 0),
        minOrders: Number(plan.minOrders || 0),
        lookbackDays: Number(plan.lookbackDays || 0),
        badgeText: plan.badgeText || "VIP",
        badgeColor: plan.badgeColor || "#0d9488",
        icon: plan.icon || "crown",
        country: plan.country || "",
        currency: plan.currency || "",
        currencysymbol: plan.currencysymbol || "",
        currencyposition: plan.currencyposition || "",
        decimal: plan.decimal ?? 2,
        thousandseparator: plan.thousandseparator ?? ",",
        decimalseparator: plan.decimalseparator ?? ".",
        benefits: plan.benefits || {},
        itemAllowances: Array.isArray(plan.itemAllowances)
            ? plan.itemAllowances.map((a) => ({
                  itemid: Number(a.itemid),
                  itemname: a.itemname || "",
                  maxQtyPerPeriod: Math.max(1, Number(a.maxQtyPerPeriod || 1)),
                  period: a.period || "monthly",
              }))
            : [],
        termsAndConditions: plan.termsAndConditions || "",
    };
};

/**
 * Resolves the quota reset period key for an item allowance in the branch timezone.
 * @param {"daily"|"weekly"|"monthly"|"per_visit"} period
 * @param {string} [timeZone]
 * @param {Date} [nowDate]
 * @returns {string}
 */
const buildAllowancePeriodKey = (period, timeZone = "UTC", nowDate = new Date()) => {
    const normalized = String(period || "monthly").trim().toLowerCase();
    if (normalized === "per_visit") return "per_visit";
    const tz = timeZone && moment.tz.zone(timeZone) ? timeZone : "UTC";
    const m = moment(nowDate).tz(tz);
    if (normalized === "daily") return m.format("YYYY-MM-DD");
    if (normalized === "weekly") return m.format("GGGG-[W]WW");
    return m.format("YYYY-MM");
};

const resolveOwnerTimeZone = async (ownerDbConnection, ownerId) => {
    try {
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSettingSchema);
        const setting = await MiscSettingModel.findOne({ ownerid: Number(ownerId) })
            .select("timeZone")
            .lean();
        return setting?.timeZone || "UTC";
    } catch {
        return "UTC";
    }
};

/**
 * Resolves the highest tracked `usedQty` across any entries matching `(itemid, periodKey)`,
 * guarding against duplicate period rows created for repeated item allowance rules.
 */
const getBucketUsedQty = (usageList = [], itemid, periodKey) => {
    if (!Array.isArray(usageList) || usageList.length === 0) return 0;
    const targetId = Number(itemid);
    const targetKey = String(periodKey || "");
    let maxUsed = 0;
    for (const u of usageList) {
        if (Number(u?.itemid) === targetId && String(u?.periodKey || "") === targetKey) {
            maxUsed = Math.max(maxUsed, Math.max(0, Number(u?.usedQty || 0)));
        }
    }
    return maxUsed;
};

/**
 * Computes per-rule allowance usage and remaining counts with sequential allocation
 * across rules sharing the same `(itemid, periodKey)` bucket so displayed `usedQty`
 * never exceeds a rule's `maxQtyPerPeriod` or double-counts shared redemptions.
 */
const computeAllowanceBreakdown = ({
    membership = null,
    itemAllowances = null,
    allowanceUsage = null,
    timeZone = "UTC",
    baseDate = new Date(),
} = {}) => {
    const rules = Array.isArray(itemAllowances)
        ? itemAllowances
        : Array.isArray(membership?.itemAllowances)
            ? membership.itemAllowances
            : Array.isArray(membership?.planSnapshot?.itemAllowances)
                ? membership.planSnapshot.itemAllowances
                : [];
    const usageArr = Array.isArray(allowanceUsage)
        ? allowanceUsage
        : Array.isArray(membership?.allowanceUsage)
            ? membership.allowanceUsage
            : [];

    const bucketRemainingToAllocate = new Map();

    return rules
        .filter((rule) => Number.isFinite(Number(rule?.itemid)))
        .map((rule) => {
            const itemid = Number(rule.itemid);
            const period = String(rule.period || "monthly").trim().toLowerCase() || "monthly";
            const maxQtyPerPeriod = Math.max(1, Number(rule.maxQtyPerPeriod || 1));
            const periodKey = period === "per_visit" ? "per_visit" : buildAllowancePeriodKey(period, timeZone, baseDate);

            if (period === "per_visit") {
                return {
                    itemid,
                    itemname: rule.itemname || "",
                    period,
                    periodKey,
                    maxQtyPerPeriod,
                    usedQty: 0,
                    remainingQty: maxQtyPerPeriod,
                };
            }

            const bucketKey = `${itemid}::${periodKey}`;
            if (!bucketRemainingToAllocate.has(bucketKey)) {
                bucketRemainingToAllocate.set(bucketKey, getBucketUsedQty(usageArr, itemid, periodKey));
            }
            const unallocatedUsed = bucketRemainingToAllocate.get(bucketKey) || 0;
            const usedQty = Math.min(maxQtyPerPeriod, unallocatedUsed);
            bucketRemainingToAllocate.set(bucketKey, Math.max(0, unallocatedUsed - usedQty));

            return {
                itemid,
                itemname: rule.itemname || "",
                period,
                periodKey,
                maxQtyPerPeriod,
                usedQty,
                remainingQty: Math.max(0, maxQtyPerPeriod - usedQty),
            };
        });
};

/**
 * Initializes `allowanceUsage` rows consolidated per `(itemid, periodKey)`,
 * preserving any already-tracked `usedQty` for the matching item and periodKey.
 */
const buildAllowanceUsageEntries = ({
    itemAllowances = [],
    timeZone = "UTC",
    baseDate = new Date(),
    existingUsage = [],
}) => {
    if (!Array.isArray(itemAllowances) || itemAllowances.length === 0) return [];
    const existingList = Array.isArray(existingUsage) ? existingUsage : [];
    const consolidated = new Map();

    for (const rule of itemAllowances) {
        if (!Number.isFinite(Number(rule?.itemid))) continue;
        const itemid = Number(rule.itemid);
        const period = String(rule.period || "monthly").trim().toLowerCase() || "monthly";
        const ruleMax = Math.max(1, Number(rule.maxQtyPerPeriod || 1));
        const periodKey = buildAllowancePeriodKey(period, timeZone, baseDate);
        const bucketKey = `${itemid}::${periodKey}`;

        const existingEntry = consolidated.get(bucketKey);
        if (existingEntry) {
            existingEntry.maxQtyPerPeriod += ruleMax;
            existingEntry.remainingQty =
                period === "per_visit"
                    ? existingEntry.maxQtyPerPeriod
                    : Math.max(0, existingEntry.maxQtyPerPeriod - existingEntry.usedQty);
        } else {
            const usedQty = period === "per_visit" ? 0 : getBucketUsedQty(existingList, itemid, periodKey);
            consolidated.set(bucketKey, {
                itemid,
                itemname: rule.itemname || "",
                period,
                periodKey,
                maxQtyPerPeriod: ruleMax,
                usedQty,
                remainingQty: period === "per_visit" ? ruleMax : Math.max(0, ruleMax - usedQty),
            });
        }
    }

    return Array.from(consolidated.values());
};

const getNextNumericId = async (Model, fieldName) => {
    const latest = await Model.findOne().sort({ [fieldName]: -1 }).select(fieldName).lean();
    const current = Number(latest?.[fieldName]);
    return Number.isFinite(current) && current > 0 ? current + 1 : 1;
};

const buildMemberCodePrefix = (businessName = "") => {
    const words = String(businessName || "")
        .replace(/[^a-zA-Z0-9\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);

    if (words.length >= 2) {
        const initials = words
            .slice(0, 3)
            .map((w) => w[0])
            .join("")
            .toUpperCase();
        if (initials.length >= 2) return initials;
    } else if (words.length === 1 && words[0].length >= 2) {
        return words[0].slice(0, 3).toUpperCase();
    }

    return "MEM";
};

const generateUniqueMemberCode = async (CustomerMembershipModel, businessName = "") => {
    const prefix = buildMemberCodePrefix(businessName);
    for (let attempt = 0; attempt < 8; attempt++) {
        const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
        const candidate = `${prefix}-${suffix}`;
        const exists = await CustomerMembershipModel.exists({ memberCode: candidate });
        if (!exists) return candidate;
    }
    return `${prefix}-${Date.now().toString(36).slice(-6).toUpperCase()}`;
};

const resolveActiveFiscalYearId = async (ownerDbConnection, ownerId) => {
    const FiscalYearModel =
        ownerDbConnection.models.FiscalYear ||
        ownerDbConnection.model("FiscalYear", FiscalYearSchema, "fiscalyears");
    const activeFy = await FiscalYearModel.findOne({
        ownerid: Number(ownerId),
        status: { $regex: /^active$/i },
    })
        .select("fiscalyearid")
        .lean();
    if (activeFy?.fiscalyearid != null) return Number(activeFy.fiscalyearid);

    const latestFy = await FiscalYearModel.findOne({ ownerid: Number(ownerId) })
        .sort({ fiscalyearid: -1 })
        .select("fiscalyearid")
        .lean();
    return latestFy?.fiscalyearid != null ? Number(latestFy.fiscalyearid) : null;
};

const isPlanCurrencyCompatible = (planCurrency, branchCurrency) => {
    const pCur = String(planCurrency || "").trim().toUpperCase();
    const bCur = String(branchCurrency || "").trim().toUpperCase();
    return !pCur || !bCur || pCur === bCur;
};

const resolveDefaultBranchForBusiness = async (
    ownerDbConnection,
    businessId,
    preferredBranchId = null,
    requiredCurrency = null
) => {
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);

    const cleanCurrency = String(requiredCurrency || "").trim().toUpperCase();

    if (preferredBranchId != null && Number.isFinite(Number(preferredBranchId))) {
        const matched = await BranchModel.findOne({
            businessid: Number(businessId),
            branchid: Number(preferredBranchId),
        }).lean();
        if (matched && (!cleanCurrency || isPlanCurrencyCompatible(cleanCurrency, matched.currency))) {
            return matched;
        }
    }

    const branches = await BranchModel.find({ businessid: Number(businessId) })
        .sort({ branchid: 1 })
        .lean();

    if (cleanCurrency) {
        const activeCurrMatch = branches.find(
            (b) => b.status !== false && isPlanCurrencyCompatible(cleanCurrency, b.currency)
        );
        if (activeCurrMatch) return activeCurrMatch;

        const anyCurrMatch = branches.find((b) => isPlanCurrencyCompatible(cleanCurrency, b.currency));
        if (anyCurrMatch) return anyCurrMatch;
    }

    return branches.find((b) => b.status !== false) || branches[0] || null;
};

const resolveMemberTaxBreakdown = async ({ ownerDbConnection, baseAmount, taxIds = [] }) => {
    const base = Math.max(0, roundMoney(baseAmount));
    const cleanIds = Array.isArray(taxIds)
        ? taxIds.map((id) => Number(id)).filter(Number.isFinite)
        : [];
    if (cleanIds.length === 0) {
        return { baseAmount: base, taxAmount: 0, totalAmount: base, taxDetails: [] };
    }

    const TaxModel = ownerDbConnection.models.Tax || ownerDbConnection.model("Tax", TaxSchema);
    const taxes = await TaxModel.find({ taxid: { $in: cleanIds }, status: true }).lean();

    const taxDetails = taxes.map((tax) => buildTaxDetailEntry(tax, base));
    const exclusiveTax = taxDetails
        .filter((t) => t.taxcomputation !== "inclusive")
        .reduce((sum, t) => sum + Number(t.calculatedAmount || 0), 0);

    const taxAmount = base > 0 ? roundMoney(exclusiveTax) : 0;
    return {
        baseAmount: base,
        taxAmount,
        totalAmount: roundMoney(base + taxAmount),
        taxDetails,
    };
};

/**
 * Lazily expires overdue active memberships and promotes due scheduled memberships.
 */
const syncMembershipLifecycleStates = async (CustomerMembershipModel, ownerId) => {
    const nowIso = new Date().toISOString();
    const ownerFilter = ownerId != null ? { ownerid: Number(ownerId) } : {};

    const expiredFilter = {
        ...ownerFilter,
        status: "active",
        endDate: { $ne: null, $lt: nowIso },
    };
    const expiredUpdate = { $set: { status: "expired", updatedAt: nowIso } };

    await CustomerMembershipModel.updateMany(expiredFilter, expiredUpdate);

    try {
        const CustomerDBMembershipModel = await getCustomerDBMembershipModel();
        if (CustomerDBMembershipModel && CustomerDBMembershipModel.db !== CustomerMembershipModel.db) {
            await CustomerDBMembershipModel.updateMany(expiredFilter, expiredUpdate);
        }
    } catch (error) {
        console.error("Failed syncing lifecycle states to CustomerDB:", error);
    }

    const dueScheduled = await CustomerMembershipModel.find({
        ...ownerFilter,
        status: "scheduled",
        startDate: { $ne: null, $lte: nowIso },
    }).sort({ startDate: 1, membershipid: 1 });

    if (dueScheduled.length > 0) {
        for (const doc of dueScheduled) {
            const hasBlockingActive = await CustomerMembershipModel.exists({
                ownerid: Number(doc.ownerid),
                businessid: Number(doc.businessid),
                customerid: Number(doc.customerid),
                status: "active",
                membershipid: { $ne: Number(doc.membershipid) },
            });
            if (hasBlockingActive) continue;

            doc.status = "active";
            doc.updatedAt = nowIso;
            await doc.save();
            await syncMembershipDocToCustomerDB(doc);
        }
    }
};

const inflightFinalizations = new Map();

/**
 * Idempotently activates or renews a `CustomerMembership` after verified online gateway payment.
 */
const finalizeMembershipTransactionInner = async ({
    ownerDbConnection,
    txn,
    verificationResult = {},
}) => {
    const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

    if (txn.status === "paid" && txn.targetEntityId) {
        const existingMembership = await CustomerMembershipModel.findOne({
            membershipid: Number(txn.targetEntityId),
        });
        return {
            alreadyProcessed: true,
            membership: existingMembership,
            transaction: txn,
        };
    }

    const existingForTxn = await CustomerMembershipModel.findOne({
        ownerid: Number(txn.ownerid),
        "paymentHistory.transactionRef": txn.transactionRef,
    });
    if (existingForTxn) {
        const providerPaymentId = verificationResult.providerPaymentId || txn.providerPaymentId || "";
        const providerOrderId = verificationResult.providerOrderId || txn.providerOrderId || "";
        const providerSessionId = verificationResult.providerSessionId || txn.providerSessionId || "";
        txn.status = "paid";
        txn.providerOrderId = providerOrderId;
        txn.providerSessionId = providerSessionId;
        txn.providerPaymentId = providerPaymentId;
        txn.targetEntityId = String(existingForTxn.membershipid);
        txn.failureReason = "";
        txn.updatedAt = new Date().toISOString();
        await txn.save();
        return {
            alreadyProcessed: true,
            membership: existingForTxn,
            transaction: txn,
        };
    }

    const pending = txn.pendingPayload || {};
    const nowIso = new Date().toISOString();
    const providerPaymentId = verificationResult.providerPaymentId || txn.providerPaymentId || "";
    const providerOrderId = verificationResult.providerOrderId || txn.providerOrderId || "";
    const providerSessionId = verificationResult.providerSessionId || txn.providerSessionId || "";

    let membership = null;
    if (pending.membershipMongoId) {
        membership = await CustomerMembershipModel.findById(pending.membershipMongoId);
    } else if (pending.membershipId != null || txn.targetEntityId) {
        const targetId = Number(pending.membershipId ?? txn.targetEntityId);
        if (Number.isFinite(targetId)) {
            membership = await CustomerMembershipModel.findOne({ membershipid: targetId });
        }
    }

    const planIdToLoad = Number(pending.planId ?? membership?.planid);
    const planDoc = Number.isFinite(planIdToLoad)
        ? await MembershipPlanModel.findOne({ planid: planIdToLoad }).lean()
        : null;
    const [branchMap, taxMap] = planDoc
        ? await Promise.all([
              buildBusinessBranchNameMap(ownerDbConnection, planDoc.businessid),
              Array.isArray(pending.taxDetails) && pending.taxDetails.length > 0
                  ? Promise.resolve(null)
                  : buildOwnerTaxMap(ownerDbConnection, txn.ownerid),
          ])
        : [null, null];

    const durationDays = computeDurationDays(
        planDoc?.planType || membership?.planType || membership?.planSnapshot?.planType || "paid",
        planDoc?.billingCycle || membership?.billingCycle || membership?.planSnapshot?.billingCycle || "monthly",
        pending.durationDays ?? planDoc?.durationDays ?? membership?.durationDays ?? membership?.planSnapshot?.durationDays
    );

    const paymentEntry = {
        transactionRef: txn.transactionRef,
        fiscalyearid: txn.fiscalyearid ?? null,
        branchid: txn.branchid ?? membership?.branchid ?? null,
        invoiceNo: `MEM-${txn.transactionRef.slice(-8)}`,
        amount: Number(pending.baseAmount ?? txn.amount),
        taxAmount: Number(pending.taxAmount ?? 0),
        totalAmount: Number(txn.amount),
        paymentMethod: "Online",
        provider: txn.provider,
        providerPaymentId,
        paymentStatus: "Paid",
        paidAt: nowIso,
        collectedByEmployeeName: pending.collectedByName || "Online Payment",
    };

    const resolvedTimeZone = pending.timeZone || (await resolveOwnerTimeZone(ownerDbConnection, txn.ownerid));

    if (membership) {
        const isRenewal =
            txn.purpose === "membership_renewal" ||
            (membership.status !== "pending_payment" && Boolean(pending.isRenewal));

        if (isRenewal) {
            const existingEndMs = membership.endDate ? new Date(membership.endDate).getTime() : 0;
            const extendBase = existingEndMs > Date.now() ? new Date(existingEndMs) : new Date();
            membership.endDate = durationDays > 0 ? computeEndDateIso(extendBase, durationDays) : null;
        } else {
            membership.startDate = nowIso;
            membership.endDate = durationDays > 0 ? computeEndDateIso(nowIso, durationDays) : null;
        }

        if (planDoc) {
            Object.assign(
                membership,
                buildPlanSnapshot(planDoc, branchMap, taxMap, pending.taxDetails || null)
            );
            membership.planid = Number(planDoc.planid);
        }

        membership.allowanceUsage = buildAllowanceUsageEntries({
            itemAllowances: planDoc?.itemAllowances || membership.itemAllowances || [],
            timeZone: resolvedTimeZone,
            baseDate: new Date(membership.startDate || nowIso),
            existingUsage: membership.allowanceUsage,
        });

        membership.status = "active";
        membership.gatewayProvider = txn.provider;
        membership.paymentHistory = Array.isArray(membership.paymentHistory)
            ? membership.paymentHistory
            : [];
        if (!membership.paymentHistory.some((h) => h.transactionRef === txn.transactionRef)) {
            membership.paymentHistory.push(paymentEntry);
        }
        membership.updatedAt = nowIso;
        await membership.save();
    } else {
        if (!planDoc) {
            return {
                errorStatus: 404,
                errorMessage: "Membership plan not found while finalizing payment.",
            };
        }
        const resolvedBusinessName = pending.businessname || planDoc.businessname || "";
        const [nextId, memberCode] = await Promise.all([
            getNextNumericId(CustomerMembershipModel, "membershipid"),
            generateUniqueMemberCode(CustomerMembershipModel, resolvedBusinessName),
        ]);

        const resolvedCustomerId = txn.customerid ?? pending.customerid ?? null;
        let resolvedStatus = "active";
        let resolvedStartDate = nowIso;
        let resolvedEndDate = durationDays > 0 ? computeEndDateIso(nowIso, durationDays) : null;

        if (resolvedCustomerId != null) {
            await syncMembershipLifecycleStates(CustomerMembershipModel, txn.ownerid);
            const currentActive = await CustomerMembershipModel.findOne({
                ownerid: Number(txn.ownerid),
                businessid: Number(txn.businessid),
                customerid: Number(resolvedCustomerId),
                status: "active",
            })
                .select("membershipid endDate")
                .lean();

            if (currentActive?.endDate && new Date(currentActive.endDate).getTime() > Date.now()) {
                resolvedStatus = "scheduled";
                resolvedStartDate = currentActive.endDate;
                resolvedEndDate = durationDays > 0 ? computeEndDateIso(currentActive.endDate, durationDays) : null;
            }
        }

        const planFields = buildPlanSnapshot(planDoc, branchMap, taxMap, pending.taxDetails || null);
        membership = await CustomerMembershipModel.create({
            membershipid: nextId,
            memberCode,
            ownerid: Number(txn.ownerid),
            businessid: Number(txn.businessid),
            businessname: pending.businessname || planDoc.businessname || "",
            branchid: txn.branchid ?? null,
            branchname: pending.branchname || "",
            customerid: resolvedCustomerId,
            customername: txn.customername || pending.customername || "Member",
            customerphone: txn.customerphone || pending.customerphone || "",
            customeremail: pending.customeremail || "",
            ...planFields,
            planid: Number(planDoc.planid),
            status: resolvedStatus,
            enrollmentChannel: txn.channel || "website",
            startDate: resolvedStartDate,
            endDate: resolvedEndDate,
            gatewayProvider: txn.provider,
            paymentHistory: [paymentEntry],
            allowanceUsage: buildAllowanceUsageEntries({
                itemAllowances: planFields.itemAllowances,
                timeZone: resolvedTimeZone,
                baseDate: new Date(resolvedStartDate),
            }),
            createdAt: nowIso,
            updatedAt: nowIso,
        });
    }

    txn.status = "paid";
    txn.providerOrderId = providerOrderId;
    txn.providerSessionId = providerSessionId;
    txn.providerPaymentId = providerPaymentId;
    txn.targetEntityId = String(membership.membershipid);
    txn.failureReason = "";
    txn.updatedAt = nowIso;
    await txn.save();

    await syncMembershipDocToCustomerDB(membership);

    const resolvedEventType = isRenewalEvent(txn, membership)
        ? "renewed"
        : membership.status === "scheduled"
            ? "scheduled"
            : "activated";
    dispatchMembershipNotificationAndEmail({
        membership,
        eventType: resolvedEventType,
        amountLabel: membership.currencysymbol
            ? `${membership.currencysymbol}${Number(txn.amount || 0).toFixed(2)}`
            : `${Number(txn.amount || 0).toFixed(2)}`,
        ownerDbConnection,
    }).catch((notifyErr) => {
        console.error("[MembershipNotify] Post-payment notification error:", notifyErr.message || notifyErr);
    });

    return {
        alreadyProcessed: false,
        membership,
        transaction: txn,
    };
};

const isRenewalEvent = (txn, membership) =>
    txn?.purpose === "membership_renewal" || Boolean(txn?.pendingPayload?.isRenewal && membership?.paymentHistory?.length > 1);

const formatShortExpiry = (endDate, timeZone = "UTC") => {
    if (!endDate) return "Lifetime";
    const m = moment(endDate);
    return m.isValid() ? m.tz(timeZone || "UTC").format("YYYY-MM-DD") : String(endDate);
};

/**
 * Dispatches both in-app/FCM push notification and SES email for a membership event.
 * Never throws so enrollment/cron/refund execution cannot be blocked by notification failures.
 */
const dispatchMembershipNotificationAndEmail = async ({
    membership,
    eventType = "activated",
    expiryLabel = "",
    amountLabel = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) => {
    if (!membership) return { skipped: true };

    const timeZone = ownerDbConnection
        ? await resolveOwnerTimeZone(ownerDbConnection, membership.ownerid)
        : "UTC";
    const resolvedExpiry = expiryLabel || formatShortExpiry(membership.endDate, timeZone);

    let resolvedCustomerDb = customerDb;
    if (!resolvedCustomerDb) {
        await connectCustomerDB();
        resolvedCustomerDb = getCustomerDBConnection();
    }

    let targetEmail = String(membership.customeremail || "").trim();
    if (!targetEmail && membership.customerid != null && resolvedCustomerDb) {
        try {
            const cust = await CustomerModel(resolvedCustomerDb)
                .findOne({ customerid: Number(membership.customerid) })
                .select("email")
                .lean();
            if (cust?.email) targetEmail = String(cust.email).trim();
        } catch {
            // ignore email lookup failures
        }
    }

    const tasks = [];
    if (membership.customerid != null) {
        tasks.push(
            notifyCustomerOnMembershipEvent({
                membership,
                eventType,
                expiryLabel: resolvedExpiry,
                amountLabel,
                owner,
                ownerDbConnection,
                customerDb: resolvedCustomerDb,
            })
        );
    }
    if (targetEmail) {
        tasks.push(
            sendMembershipEventEmail({
                to: targetEmail,
                customerName: membership.customername || "Member",
                planName: membership.planname || "Membership",
                businessName: membership.businessname || "Restaurant",
                memberCode: membership.memberCode || "",
                expiryLabel: resolvedExpiry,
                amountLabel,
                eventType,
            })
        );
    }
    if (tasks.length === 0) return { skipped: true };
    await Promise.allSettled(tasks);
    return { dispatched: true };
};

const buildCustomerOrderIdentityClauses = (customerId, phoneDigits) => {
    const clauses = [];
    if (customerId != null && Number.isFinite(Number(customerId)) && Number(customerId) > 0) {
        clauses.push({ customerid: Number(customerId) });
    }
    const cleanDigits = normalizePhoneDigits(phoneDigits);
    if (cleanDigits.length >= 6) {
        const tail = cleanDigits.slice(-10);
        clauses.push({ customerphone: { $regex: new RegExp(`${tail}$`) } });
        clauses.push({ customerPhone: { $regex: new RegExp(`${tail}$`) } });
    }
    return clauses;
};

/**
 * Evaluates free auto-tier plans (`tier_spend` and `tier_visits`) after an order completes/delivers.
 * Enrolls or upgrades qualifying customers while preserving any active paid VIP subscription.
 */
const evaluateAutoTierMembershipsForOrder = async ({
    ownerDbConnection,
    owner = null,
    order = null,
    customerDb = null,
} = {}) => {
    if (!ownerDbConnection || !order) return { evaluated: false, reason: "missing_context" };

    const statusLower = String(order.orderstatus || "").trim().toLowerCase();
    if (statusLower === "cancelled" || statusLower === "canceled") {
        return { evaluated: false, reason: "order_cancelled" };
    }

    const ownerIdNum = Number(order.ownerid ?? owner?.ownerid);
    const businessIdNum = Number(order.businessid);
    if (!Number.isFinite(ownerIdNum) || !Number.isFinite(businessIdNum)) {
        return { evaluated: false, reason: "missing_ids" };
    }

    const customerId =
        order.customerid != null && Number.isFinite(Number(order.customerid)) && Number(order.customerid) > 0
            ? Number(order.customerid)
            : null;
    const phoneDigits = normalizePhoneDigits(order.customerphone || order.customerPhone || "");
    const identityClauses = buildCustomerOrderIdentityClauses(customerId, phoneDigits);
    if (identityClauses.length === 0) {
        return { evaluated: false, reason: "anonymous_customer" };
    }

    const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);
    const autoTierPlans = await MembershipPlanModel.find({
        ownerid: ownerIdNum,
        businessid: businessIdNum,
        status: true,
        planType: { $in: ["tier_spend", "tier_visits"] },
    })
        .sort({ tierRank: -1, minSpend: -1, minOrders: -1, planid: -1 })
        .lean();

    if (autoTierPlans.length === 0) {
        return { evaluated: false, reason: "no_auto_tiers" };
    }

    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);
    const businessBranches = await BranchModel.find({
        ownerid: ownerIdNum,
        businessid: businessIdNum,
    })
        .select("branchid currency")
        .lean();

    const orderBranchId = order.branchid != null ? Number(order.branchid) : null;
    const orderBranchDoc =
        orderBranchId != null
            ? businessBranches.find((b) => Number(b.branchid) === orderBranchId)
            : null;
    const orderBranchCurrency = String(orderBranchDoc?.currency || order.currency || "").trim().toUpperCase();

    const eligibleTiers = autoTierPlans.filter((p) => {
        if (p.planLevel === "branch") {
            const ids = Array.isArray(p.branchids) ? p.branchids.map(Number) : [];
            if (orderBranchId == null || !ids.includes(orderBranchId)) return false;
        }
        return isPlanCurrencyCompatible(p.currency, orderBranchCurrency);
    });
    if (eligibleTiers.length === 0) {
        return { evaluated: true, qualifiedPlanId: null };
    }

    await syncMembershipLifecycleStates(CustomerMembershipModel, ownerIdNum);

    const existingMemberFilter = {
        ownerid: ownerIdNum,
        businessid: businessIdNum,
        status: "active",
        $or: [
            ...(customerId ? [{ customerid: customerId }] : []),
            ...(phoneDigits.length >= 6
                ? [{ customerphone: { $regex: new RegExp(`${phoneDigits.slice(-10)}$`) } }]
                : []),
        ],
    };

    const existingActiveMemberships = (
        await CustomerMembershipModel.find(existingMemberFilter)
            .sort({ membershipid: -1 })
            .lean()
    ).filter((m) => isPlanCurrencyCompatible(m.currency || m.planSnapshot?.currency, orderBranchCurrency));

    if (existingActiveMemberships.some((m) => m.planType === "paid")) {
        return { evaluated: true, skippedReason: "active_paid_membership" };
    }

    const existingAutoTier = existingActiveMemberships.find(
        (m) => m.planType === "tier_spend" || m.planType === "tier_visits"
    );

    const OrderModel =
        ownerDbConnection.models.Order ||
        ownerDbConnection.model("Order", OrderSchema);

    const metricsCache = new Map();
    const getCustomerMetricsForPlan = async (plan) => {
        const lookbackDays = Math.max(0, Number(plan.lookbackDays || 0));
        const planCurr = String(plan.currency || "").trim().toUpperCase();
        const branchScopeKey =
            plan.planLevel === "branch" && Array.isArray(plan.branchids) && plan.branchids.length > 0
                ? plan.branchids.map(Number).sort((a, b) => a - b).join(",")
                : `all_${planCurr || "any"}`;
        const cacheKey = `${lookbackDays}:${branchScopeKey}`;
        if (metricsCache.has(cacheKey)) return metricsCache.get(cacheKey);

        const matchStage = {
            ownerid: ownerIdNum,
            businessid: businessIdNum,
            $or: identityClauses,
            $and: [
                {
                    $or: [
                        { orderstatus: { $in: ["Completed", "Complete", "Delivered"] } },
                        { paymentstatus: "Paid", orderstatus: { $nin: ["Cancelled", "Canceled"] } },
                    ],
                },
            ],
        };
        if (plan.planLevel === "branch" && Array.isArray(plan.branchids) && plan.branchids.length > 0) {
            matchStage.branchid = { $in: plan.branchids.map(Number) };
        } else if (planCurr) {
            const matchingCurrBranchIds = businessBranches
                .filter((b) => isPlanCurrencyCompatible(planCurr, b.currency))
                .map((b) => Number(b.branchid))
                .filter(Number.isFinite);
            if (matchingCurrBranchIds.length > 0) {
                matchStage.branchid = { $in: matchingCurrBranchIds };
            }
        }
        if (lookbackDays > 0) {
            const cutoffIso = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000).toISOString();
            matchStage.createdAt = { $gte: cutoffIso };
        }

        const [agg] = await OrderModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: null,
                    totalSpend: { $sum: { $ifNull: ["$totalprice", 0] } },
                    totalOrders: { $sum: 1 },
                },
            },
        ]);

        const metrics = {
            totalSpend: roundMoney(agg?.totalSpend || 0),
            totalOrders: Number(agg?.totalOrders || 0),
        };
        metricsCache.set(cacheKey, metrics);
        return metrics;
    };

    let bestQualifyingPlan = null;
    for (const plan of eligibleTiers) {
        const { totalSpend, totalOrders } = await getCustomerMetricsForPlan(plan);
        const minSpend = Number(plan.minSpend || 0);
        const minOrders = Number(plan.minOrders || 0);
        const qualifies =
            plan.planType === "tier_spend"
                ? totalSpend >= minSpend && (minOrders <= 0 || totalOrders >= minOrders)
                : totalOrders >= minOrders && (minSpend <= 0 || totalSpend >= minSpend);
        if (qualifies) {
            bestQualifyingPlan = plan;
            break; // sorted highest first
        }
    }

    if (!bestQualifyingPlan) {
        return { evaluated: true, qualifiedPlanId: null };
    }

    if (existingAutoTier && Number(existingAutoTier.planid) === Number(bestQualifyingPlan.planid)) {
        return { evaluated: true, alreadyOnTier: true, planid: bestQualifyingPlan.planid };
    }

    // Do not downgrade if customer already holds a higher-ranked auto-tier plan
    if (existingAutoTier) {
        const currentPlan = autoTierPlans.find((p) => Number(p.planid) === Number(existingAutoTier.planid));
        const currScore = currentPlan
            ? Number(currentPlan.tierRank || 0) * 1e6 + Number(currentPlan.minSpend || 0) + Number(currentPlan.minOrders || 0)
            : 0;
        const nextScore =
            Number(bestQualifyingPlan.tierRank || 0) * 1e6 +
            Number(bestQualifyingPlan.minSpend || 0) +
            Number(bestQualifyingPlan.minOrders || 0);
        if (currentPlan && nextScore <= currScore) {
            return { evaluated: true, alreadyOnHigherTier: true };
        }
    }

    const nowIso = new Date().toISOString();
    if (existingAutoTier) {
        const prevDoc = await CustomerMembershipModel.findOne({ _id: existingAutoTier._id });
        if (prevDoc) {
            prevDoc.status = "expired";
            prevDoc.updatedAt = nowIso;
            await prevDoc.save();
            await syncMembershipDocToCustomerDB(prevDoc);
        }
    }

    const [branchMap, taxMap, resolvedTimeZone, nextId, memberCode] = await Promise.all([
        buildBusinessBranchNameMap(ownerDbConnection, businessIdNum),
        buildOwnerTaxMap(ownerDbConnection, ownerIdNum),
        resolveOwnerTimeZone(ownerDbConnection, ownerIdNum),
        getNextNumericId(CustomerMembershipModel, "membershipid"),
        generateUniqueMemberCode(CustomerMembershipModel, bestQualifyingPlan.businessname || order.businessname || ""),
    ]);

    const durationDays = computeDurationDays(bestQualifyingPlan.billingCycle, bestQualifyingPlan.durationDays);
    const endDate = durationDays > 0 ? computeEndDateIso(nowIso, durationDays) : null;
    const planFields = buildPlanSnapshot(bestQualifyingPlan, branchMap, taxMap);

    let customerEmail = "";
    let resolvedCustName = String(order.customername || order.customerName || "").trim();
    if (customerId != null) {
        try {
            let resolvedCustDb = customerDb;
            if (!resolvedCustDb) {
                await connectCustomerDB();
                resolvedCustDb = getCustomerDBConnection();
            }
            if (resolvedCustDb) {
                const cust = await CustomerModel(resolvedCustDb)
                    .findOne({ customerid: customerId })
                    .select("email customerfirstname customerlastname")
                    .lean();
                if (cust?.email) customerEmail = String(cust.email).trim();
                if (!resolvedCustName && cust) {
                    resolvedCustName = `${cust.customerfirstname || ""} ${cust.customerlastname || ""}`.trim();
                }
            }
        } catch {
            // fallback safely
        }
    }

    const createdMembership = await CustomerMembershipModel.create({
        membershipid: nextId,
        memberCode,
        ownerid: ownerIdNum,
        businessid: businessIdNum,
        businessname: bestQualifyingPlan.businessname || order.businessname || "",
        branchid: orderBranchId,
        branchname: (orderBranchId != null && branchMap.get(orderBranchId)) || order.branchname || "",
        customerid: customerId,
        customername: resolvedCustName || "Member",
        customerphone: phoneDigits || String(order.customerphone || ""),
        customeremail: customerEmail,
        ...planFields,
        planid: Number(bestQualifyingPlan.planid),
        status: "active",
        enrollmentChannel: "auto_tier",
        startDate: nowIso,
        endDate,
        gatewayProvider: "free",
        paymentHistory: [],
        allowanceUsage: buildAllowanceUsageEntries({
            itemAllowances: planFields.itemAllowances,
            timeZone: resolvedTimeZone,
            baseDate: new Date(nowIso),
        }),
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    await syncMembershipDocToCustomerDB(createdMembership);

    dispatchMembershipNotificationAndEmail({
        membership: createdMembership,
        eventType: "tier_upgraded",
        owner,
        ownerDbConnection,
        customerDb,
    }).catch((notifyErr) => {
        console.error("[AutoTier] Notification error:", notifyErr.message || notifyErr);
    });

    return {
        evaluated: true,
        upgraded: true,
        membership: createdMembership,
        planid: bestQualifyingPlan.planid,
    };
};

const finalizeMembershipTransaction = async (params) => {
    const ref = String(params?.txn?.transactionRef || "");
    const dbName = params?.ownerDbConnection?.name || "";
    const lockKey = `${dbName}:${ref}`;
    if (!ref) return finalizeMembershipTransactionInner(params);

    if (inflightFinalizations.has(lockKey)) {
        const firstResult = await inflightFinalizations.get(lockKey);
        return { ...firstResult, alreadyProcessed: true };
    }

    const promise = finalizeMembershipTransactionInner(params).finally(() => {
        inflightFinalizations.delete(lockKey);
    });
    inflightFinalizations.set(lockKey, promise);
    return promise;
};

module.exports = {
    getMembershipModels,
    getCustomerDBMembershipModel,
    syncMembershipDocToCustomerDB,
    normalizePhoneDigits,
    roundMoney,
    isPlanCurrencyCompatible,
    computeDurationDays,
    computeEndDateIso,
    buildBusinessBranchNameMap,
    buildOwnerTaxMap,
    resolvePlanTaxesList,
    buildPlanSnapshot,
    buildAllowancePeriodKey,
    getBucketUsedQty,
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
    dispatchMembershipNotificationAndEmail,
    evaluateAutoTierMembershipsForOrder,
};
