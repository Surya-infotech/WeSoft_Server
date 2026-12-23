"use strict";

const moment = require("moment-timezone");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getCashbackModels,
    normalizeCurrencyCode,
    reconcileRefundedWalletAccounts,
} = require("../../../utils/cashbackHelpers");
const { resolveAuthenticatedCustomer } = require("../../Customer/GiftCards/customer-giftcard-controller");
const { resolveWebsiteGiftCardContext } = require("../GiftCards/website-giftcard-controller");
const { handleGetCashbackConfig } = require("../../Customer/Cashback/customer-cashback-controller");
const {
    pickCurrencyFields,
    hasCompleteCurrencyMeta,
    BRANCH_CURRENCY_PROJECTION,
} = require("../../../utils/currencyMetaHelper");

const get_cashback_config = (req, res) =>
    handleGetCashbackConfig(req, res, resolveWebsiteGiftCardContext);

/**
 * GET /Website/Cashback/MyWallet
 */
const get_my_wallet = async (req, res) => {
    try {
        const ctx = await resolveWebsiteGiftCardContext(req, {
            businessIdParam: req.query?.businessId ?? req.params?.businessId ?? null,
            branchIdParam: req.query?.branchId ?? req.params?.branchId ?? null,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const resolved = await resolveAuthenticatedCustomer(req);
        if (resolved.authError) return res.status(401).json({ message: "Unauthorized customer session." });
        const customer = resolved.customer;
        if (!customer) return res.status(401).json({ message: "Customer authentication is required." });

        const { owner, ownerDbConnection, business, cashbackEnabled, currencyDetails, timeZone, dateFormat, timeFormat } = ctx;
        const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
        const digits = normalizePhoneDigits(customer.phone || "");

        const page = Math.max(1, Number(req.query?.page) || 1);
        const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 50));
        let walletAccount = null;
        let walletLedger = [];
        let walletAccounts = [];
        let pagination = { totalRecords: 0, currentPage: page, totalPages: 1, pageSize: limit };
        const phoneQ = digits.length >= 6 ? buildPhoneLookupQuery(digits, "customerphone") : null;
        const acctOr = [];
        if (phoneQ) acctOr.push(phoneQ);
        if (customer.customerid != null) acctOr.push({ customerid: Number(customer.customerid) });
        if (acctOr.length > 0) {
            const acctScope = {
                businessid: Number(business.businessid),
                ...(acctOr.length === 1 ? acctOr[0] : { $or: acctOr }),
            };
            await reconcileRefundedWalletAccounts(ownerDbConnection, acctScope).catch(() => { });
            const allAccounts = await CustomerWalletAccountModel.find(acctScope)
                .sort({ availableBalance: -1, updatedAt: -1 })
                .lean();

            const activeCurr = normalizeCurrencyCode(currencyDetails?.currency);
            walletAccount =
                (activeCurr
                    ? allAccounts.find((a) => normalizeCurrencyCode(a.currency) === activeCurr) ||
                    allAccounts.find((a) => !normalizeCurrencyCode(a.currency))
                    : allAccounts[0]) || null;

            const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
            const bizBranches = await BranchModel.find({
                ownerid: owner.ownerid,
                businessid: business.businessid,
            })
                .select(BRANCH_CURRENCY_PROJECTION)
                .lean();
            const branchByCurr = new Map();
            for (const b of bizBranches) {
                const c = normalizeCurrencyCode(b.currency);
                if (c && !branchByCurr.has(c)) branchByCurr.set(c, b);
            }

            const targetLedgerAccount = walletAccount || allAccounts[0] || null;
            let totalLedgerRecords = 0;

            walletAccounts = await Promise.all(
                allAccounts.map(async (acc) => {
                    const accCurr = normalizeCurrencyCode(acc.currency);
                    const brMatch = accCurr ? branchByCurr.get(accCurr) : null;
                    const accCurrDetails = pickCurrencyFields(
                        hasCompleteCurrencyMeta(acc) ? acc : brMatch,
                        brMatch || currencyDetails
                    );
                    const ledgerFilter = {
                        businessid: Number(business.businessid),
                        accountId: acc.accountId,
                    };
                    const isTargetAccount = targetLedgerAccount && Number(acc.accountId) === Number(targetLedgerAccount.accountId);
                    const [countForAcc, rows] = await Promise.all([
                        isTargetAccount ? WalletLedgerModel.countDocuments(ledgerFilter) : Promise.resolve(0),
                        WalletLedgerModel.find(ledgerFilter)
                            .sort({ createdAt: -1, ledgerId: -1 })
                            .skip(isTargetAccount ? (page - 1) * limit : 0)
                            .limit(limit)
                            .lean(),
                    ]);
                    if (isTargetAccount) {
                        totalLedgerRecords = countForAcc;
                    }
                    return {
                        ...acc,
                        ...accCurrDetails,
                        currency: accCurr || accCurrDetails.currency || "",
                        currencyDetails: accCurrDetails,
                        recentLedger: rows.map((r) => ({
                            ...r,
                            currencyDetails: pickCurrencyFields(
                                hasCompleteCurrencyMeta(r) ? r : accCurrDetails,
                                accCurrDetails
                            ),
                            createdAtFormatted: r.createdAt
                                ? moment.tz(r.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                                : "-",
                            expiresAtFormatted: r.expiresAt
                                ? moment.tz(r.expiresAt, timeZone).format(dateFormat)
                                : "",
                        })),
                    };
                })
            );

            pagination = {
                totalRecords: totalLedgerRecords,
                currentPage: page,
                totalPages: Math.max(1, Math.ceil(totalLedgerRecords / limit)),
                pageSize: limit,
            };

            if (walletAccount) {
                const matchedWithLedger = walletAccounts.find((w) => Number(w.accountId) === Number(walletAccount.accountId));
                if (matchedWithLedger) {
                    walletAccount = matchedWithLedger;
                    walletLedger = matchedWithLedger.recentLedger || [];
                }
            } else if (walletAccounts.length > 0) {
                walletLedger = walletAccounts[0].recentLedger || [];
            }
        }

        return res.status(200).json({
            cashbackEnabled: Boolean(cashbackEnabled || walletAccounts.length > 0),
            walletAccount: walletAccount || null,
            walletAccounts,
            walletLedger,
            pagination,
            currencyDetails: pickCurrencyFields(currencyDetails),
        });
    } catch (error) {
        console.error("Error in website get_my_wallet:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_cashback_config,
    get_my_wallet,
};
