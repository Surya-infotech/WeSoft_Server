"use strict";

const moment = require("moment-timezone");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const Owner = require("../../../models/UserType/owner-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const BranchHoursSchema = require("../../../models/Owner/Main/branchours-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const {
    resolveAdminConnection,
    getOwnerActiveModules,
} = require("../../../utils/subscriptionModuleHelper");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getCashbackModels,
    normalizeCurrencyCode,
    resolveEffectiveCashbackRule,
    isRuleActiveInSchedule,
    reconcileRefundedWalletAccounts,
} = require("../../../utils/cashbackHelpers");
const {
    resolveAuthenticatedCustomer,
    resolveCustomerBusinessTenantContext,
} = require("../GiftCards/customer-giftcard-controller");
const {
    pickCurrencyFields,
    hasCompleteCurrencyMeta,
} = require("../../../utils/currencyMetaHelper");

/**
 * Shared handler: GET /GetCashbackConfig
 */
const handleGetCashbackConfig = async (req, res, contextResolver) => {
    try {
        const businessId = req.params.businessId ?? req.query.businessId ?? null;
        const branchId = req.params.branchId ?? req.query.branchId ?? null;

        const ctx = await contextResolver(req, { businessIdParam: businessId, branchIdParam: branchId });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, business, cashbackEnabled, branchId: resolvedBranchId, currencyDetails } = ctx;
        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);

        let timeZone = "UTC";
        if (cashbackEnabled && ownerDbConnection) {
            const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);
            const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHoursSchema);
            const [miscSetting, branchHours] = await Promise.all([
                owner?.ownerid != null
                    ? MiscSettingModel.findOne({ ownerid: Number(owner.ownerid) }).select("timeZone").lean().catch(() => null)
                    : Promise.resolve(null),
                resolvedBranchId != null
                    ? BranchHoursModel.findOne({ branchid: Number(resolvedBranchId) }).select("timezone").lean().catch(() => null)
                    : Promise.resolve(null),
            ]);
            timeZone = miscSetting?.timeZone || branchHours?.timezone || "UTC";
        }

        const rules = cashbackEnabled
            ? await CashbackRuleModel.find({ businessid: business.businessid, status: true })
                .sort({ priority: -1, ruleId: 1 })
                .select("ruleId title level branchids rewardType rewardValue maxCashbackPerOrder minOrderAmount currencyConfigs firstOrderOnly maxUsesPerCustomer validFromUtc validUntilUtc happyHours cashbackExpiryDays priority")
                .lean()
            : [];

        const nowDate = new Date();
        const activeCashbackRules = (rules || [])
            .filter((r) =>
                r.level !== "branch" ||
                resolvedBranchId == null ||
                !Array.isArray(r.branchids) ||
                r.branchids.map(Number).includes(resolvedBranchId)
            )
            .filter((r) => isRuleActiveInSchedule(r, nowDate, timeZone))
            .map((r) => resolveEffectiveCashbackRule(r, currencyDetails.currency));

        return res.status(200).json({
            businessId: business.businessid,
            businessName: business.businessname || "",
            branchId: resolvedBranchId,
            cashbackEnabled: Boolean(cashbackEnabled),
            activeCashbackRules,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in handleGetCashbackConfig:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_cashback_config = (req, res) =>
    handleGetCashbackConfig(req, res, resolveCustomerBusinessTenantContext);

/**
 * GET /Customer/Cashback/MyWallet (and /:customerId)
 * Returns only Cashback Wallet balances & ledger across visited restaurants.
 */
const get_my_wallet = async (req, res) => {
    try {
        const adminDb = (await resolveAdminConnection(req)) || req.db;
        if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });

        const resolved = await resolveAuthenticatedCustomer(req);
        if (resolved.authError) return res.status(401).json({ message: "Unauthorized customer session." });
        const customer = resolved.customer;
        if (!customer) return res.status(401).json({ message: "Customer authentication is required." });

        const digits = normalizePhoneDigits(customer.phone || "");
        const filterBusinessId = req.query?.businessId ? Number(req.query.businessId) : null;
        const rawFilterOwnerId = req.query?.ownerId ?? req.query?.ownerid ?? null;
        const filterOwnerId = rawFilterOwnerId != null && String(rawFilterOwnerId).trim() !== "" && Number.isFinite(Number(rawFilterOwnerId))
            ? Number(rawFilterOwnerId)
            : null;
        const filterBranchIdRaw = req.query?.branchId ?? null;
        const filterCurrencyRaw = String(req.query?.currency || "").trim().toUpperCase();

        const SubHistModel = adminDb.models?.SubscriptionHistory || SubscriptionHistory(adminDb);
        const activeSubOwnerIds = await SubHistModel.distinct("ownerid", {
            status: { $regex: /^active$/i },
        });
        const numericOwnerIds = activeSubOwnerIds
            .map(Number)
            .filter(Number.isFinite)
            .filter((oid) => filterOwnerId == null || oid === filterOwnerId);
        if (numericOwnerIds.length === 0) {
            return res.status(200).json({ wallets: [], walletAccount: null });
        }

        const [owners, businesses, branches] = await Promise.all([
            Owner(adminDb).find({ ownerid: { $in: numericOwnerIds } }).select("ownerid dbName").lean(),
            Business_Admin(adminDb)
                .find({
                    ownerid: { $in: numericOwnerIds },
                    status: true,
                    ...(Number.isFinite(filterBusinessId) ? { businessid: filterBusinessId } : {}),
                })
                .select("ownerid businessid businessname imageUrl")
                .lean(),
            Branch_Admin(adminDb)
                .find({ ownerid: { $in: numericOwnerIds }, status: true })
                .select("ownerid businessid branchid branchname currencyid currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
        ]);

        const businessesByOwner = new Map();
        for (const b of businesses) {
            const list = businessesByOwner.get(Number(b.ownerid)) || [];
            list.push(b);
            businessesByOwner.set(Number(b.ownerid), list);
        }
        const branchByBiz = new Map();
        const branchByBizCurr = new Map();
        for (const br of branches) {
            if (!branchByBiz.has(Number(br.businessid))) branchByBiz.set(Number(br.businessid), br);
            const code = String(br.currency || "").trim().toUpperCase();
            if (code && !branchByBizCurr.has(`${br.businessid}::${code}`)) {
                branchByBizCurr.set(`${br.businessid}::${code}`, br);
            }
        }

        const allWallets = [];
        let hasCashbackModule = false;

        await Promise.all(
            owners.map(async (own) => {
                if (!own.dbName) return;
                const ownerBizList = businessesByOwner.get(Number(own.ownerid)) || [];
                if (ownerBizList.length === 0) return;

                const mods = await getOwnerActiveModules(adminDb, own.ownerid);
                const moduleActive = Boolean(mods?.modules?.cashback);
                if (moduleActive) hasCashbackModule = true;

                const conn = await getDatabaseConnection(own.dbName);
                const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(conn);
                const MiscSettingModel = conn.models.MiscSetting || conn.model("MiscSetting", MiscSettingSchema);
                const miscSetting = await MiscSettingModel.findOne({ ownerid: Number(own.ownerid) })
                    .select("timeZone dateFormat timeFormat")
                    .lean()
                    .catch(() => null);
                const rawTz = String(miscSetting?.timeZone || "UTC").trim();
                const tz = moment.tz.zone(rawTz) ? rawTz : "UTC";
                const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
                const dateTimeFormat = `${dateFormat} ${miscSetting?.timeFormat || "hh:mm A"}`;

                for (const biz of ownerBizList) {
                    const brMeta = branchByBiz.get(Number(biz.businessid)) || {};
                    const currencyDetails = pickCurrencyFields(brMeta, { currency: "USD" });

                    const phoneQ = digits.length >= 6 ? buildPhoneLookupQuery(digits, "customerphone") : null;
                    const acctOr = [];
                    if (phoneQ) acctOr.push(phoneQ);
                    if (customer.customerid != null) acctOr.push({ customerid: Number(customer.customerid) });
                    if (acctOr.length > 0) {
                        const acctScope = {
                            businessid: Number(biz.businessid),
                            ...(acctOr.length === 1 ? acctOr[0] : { $or: acctOr }),
                        };
                        await reconcileRefundedWalletAccounts(conn, acctScope).catch(() => {});
                        const accounts = await CustomerWalletAccountModel.find(acctScope)
                            .sort({ availableBalance: -1, updatedAt: -1 })
                            .lean();

                        for (const account of accounts) {
                            const accCurr = String(account.currency || "").trim().toUpperCase();
                            const matchedBr =
                                (accCurr ? branchByBizCurr.get(`${biz.businessid}::${accCurr}`) : null) || brMeta;
                            const walletCurrDetails = pickCurrencyFields(
                                hasCompleteCurrencyMeta(account) ? account : matchedBr,
                                matchedBr || currencyDetails
                            );
                            const recentLedger = await WalletLedgerModel.find({
                                businessid: Number(biz.businessid),
                                accountId: account.accountId,
                            })
                                .sort({ createdAt: -1, ledgerId: -1 })
                                .limit(20)
                                .lean();

                            const formattedLedger = recentLedger.map((r) => ({
                                ...r,
                                currencyDetails: pickCurrencyFields(
                                    hasCompleteCurrencyMeta(r) ? r : walletCurrDetails,
                                    walletCurrDetails
                                ),
                                createdAtFormatted: r.createdAt
                                    ? moment.tz(r.createdAt, tz).format(dateTimeFormat)
                                    : "-",
                                expiresAtFormatted: r.expiresAt
                                    ? moment.tz(r.expiresAt, tz).format(dateFormat)
                                    : "",
                            }));

                            allWallets.push({
                                ...account,
                                ...walletCurrDetails,
                                currency: accCurr || walletCurrDetails.currency,
                                businessname: biz.businessname || "",
                                businessImageUrl: biz.imageUrl || "",
                                currencyDetails: walletCurrDetails,
                                recentLedger: formattedLedger,
                            });
                        }
                    }
                }
            })
        );

        const matchedBranchForCurr = filterBranchIdRaw != null && String(filterBranchIdRaw).trim() !== ""
            ? branches.find((br) => {
                if (Number.isFinite(filterBusinessId) && Number(br.businessid) !== filterBusinessId) {
                    return false;
                }
                return (
                    String(br._id) === String(filterBranchIdRaw).trim() ||
                    (Number.isFinite(Number(filterBranchIdRaw)) && Number(br.branchid) === Number(filterBranchIdRaw))
                );
            })
            : null;
        const requestedCurr =
            String(matchedBranchForCurr?.currency || filterCurrencyRaw || "").trim().toUpperCase();
        const businessWallets = Number.isFinite(filterBusinessId)
            ? allWallets.filter((w) => Number(w.businessid) === filterBusinessId)
            : allWallets;
        const walletAccount = requestedCurr
            ? (businessWallets.find((w) => String(w.currency || "").trim().toUpperCase() === requestedCurr) ||
                businessWallets.find((w) => !String(w.currency || "").trim()) ||
                null)
            : (businessWallets[0] || null);
        const fallbackBranchCurrency = matchedBranchForCurr
            ? pickCurrencyFields(matchedBranchForCurr)
            : (Number.isFinite(filterBusinessId) && branchByBiz.has(filterBusinessId)
                ? pickCurrencyFields(branchByBiz.get(filterBusinessId))
                : null);

        return res.status(200).json({
            cashbackEnabled: hasCashbackModule || allWallets.length > 0,
            wallets: allWallets,
            walletAccount,
            walletLedger: walletAccount?.recentLedger || [],
            currencyDetails: walletAccount?.currencyDetails || fallbackBranchCurrency || null,
        });
    } catch (error) {
        console.error("Error in get_my_wallet:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    handleGetCashbackConfig,
    get_cashback_config,
    get_my_wallet,
    // Helper re-exports for website cashback controller
    moment,
    BranchSchema,
    normalizeCurrencyCode,
};
