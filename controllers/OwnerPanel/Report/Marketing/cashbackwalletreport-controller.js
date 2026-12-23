"use strict";

const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const { getCashbackModels, normalizePhoneDigits, roundMoney, reconcileRefundedWalletAccounts } = require("../../../../utils/cashbackHelpers");
const {
    resolveMarketingReportContext,
    paginateArray,
    sortRecords,
} = require("../../../../utils/marketingReportHelper");

/**
 * GET /Owner/Report/GetCashbackWalletReport/:ownerId/:selectedFiscalYear/:selectedBranch
 * Aggregates Cashback Earned, Wallet Redeemed, Active Wallet Liability, Split-Tender Orders,
 * and paginated/sorted Wallet Ledger & Customer Wallets strictly scoped to fiscal year & business.
 */
const getCashbackWalletReport = async (req, res) => {
    try {
        const ctx = await resolveMarketingReportContext(req, res, {
            moduleKey: "cashback",
            lockedMessage: "Cashback & Wallet module is not included in your active subscription plan.",
            permissionKeys: ["view_cashback_wallet_report", "view_gift_card_cashback_report"],
        });
        if (!ctx) return;

        const {
            owner,
            ownerDbConnection,
            fiscalYearNum,
            branchIdNum,
            branch,
            targetBusinessId,
            branchMap,
            bizMap,
            createdAtWindow,
            bizScopedFilter,
            formatLedgerTs,
            currencyDetails,
        } = ctx;

        const {
            tab = "ledger",
            type = "all",
            search = "",
            sortBy,
            order = "desc",
        } = req.query;

        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);

        const branchCurrency = String(currencyDetails?.currency || "").trim().toUpperCase();
        const walletCurrencyFilter = branchCurrency
            ? { $or: [{ currency: branchCurrency }, { currency: "" }, { currency: null }, { currency: { $exists: false } }] }
            : {};

        await reconcileRefundedWalletAccounts(ownerDbConnection, bizScopedFilter).catch(() => {});

        const [allWalletAccounts, periodWalletLedgers, periodSplitOrders] = await Promise.all([
            CustomerWalletAccountModel.find({ ...bizScopedFilter, ...walletCurrencyFilter }).sort({ availableBalance: -1 }).lean(),
            WalletLedgerModel.find({ ...bizScopedFilter, ...walletCurrencyFilter, ...createdAtWindow })
                .sort({ createdAt: -1, ledgerId: -1 })
                .lean(),
            OrderModel.find({
                ownerid: owner.ownerid,
                fiscalyearid: fiscalYearNum,
                branchid: branchIdNum,
                orderstatus: { $nin: ["Cancelled", "Canceled", "Rejected"] },
                $or: [
                    { walletPaidAmount: { $gt: 0 } },
                    { "cashback.credited": true },
                ],
                ...createdAtWindow,
            })
                .select("walletPaidAmount cashback createdAt")
                .lean(),
        ]);

        const accountById = new Map(allWalletAccounts.map((a) => [Number(a.accountId), a]));
        const accountByPhone = new Map(allWalletAccounts.map((a) => [String(a.customerphone || "").trim(), a]));

        let cashbackEarnedInBranch = 0;
        let walletRedeemedInBranch = 0;
        let walletRefundedInBranch = 0;
        let orderRefundsCreditedInBranch = 0;
        let depositRefundsCreditedInBranch = 0;
        let walletReleasedInBranch = 0;
        let cashbackClawedBackInBranch = 0;
        let walletExpiredInPeriod = 0;

        const branchScopedWalletLedgers = periodWalletLedgers.filter(
            (w) => w.branchid == null || Number(w.branchid) === branchIdNum
        );

        for (const w of branchScopedWalletLedgers) {
            const delta = Number(w.amountDelta || 0);
            if (w.type === "cashback_earn") cashbackEarnedInBranch = roundMoney(cashbackEarnedInBranch + Math.max(0, delta));
            else if (w.type === "redeem") walletRedeemedInBranch = roundMoney(walletRedeemedInBranch + Math.abs(delta));
            else if (w.type === "refund_credit") walletRefundedInBranch = roundMoney(walletRefundedInBranch + Math.max(0, delta));
            else if (w.type === "order_refund") orderRefundsCreditedInBranch = roundMoney(orderRefundsCreditedInBranch + Math.max(0, delta));
            else if (w.type === "deposit_refund") depositRefundsCreditedInBranch = roundMoney(depositRefundsCreditedInBranch + Math.max(0, delta));
            else if (w.type === "release") walletReleasedInBranch = roundMoney(walletReleasedInBranch + Math.max(0, delta));
            else if (w.type === "clawback") cashbackClawedBackInBranch = roundMoney(cashbackClawedBackInBranch + Math.abs(delta));
            else if (w.type === "expire") walletExpiredInPeriod = roundMoney(walletExpiredInPeriod + Math.abs(delta));
        }

        const netWalletRedeemedInBranch = Math.max(
            0,
            roundMoney(walletRedeemedInBranch - walletRefundedInBranch - walletReleasedInBranch)
        );

        const activeWalletLiability = roundMoney(
            allWalletAccounts.reduce((s, acc) => s + Math.max(0, Number(acc.availableBalance || 0)), 0)
        );

        let splitOrderCount = 0;
        let splitOrderWalletTotal = 0;
        for (const ord of periodSplitOrders) {
            const walletAmt = Number(ord.walletPaidAmount || 0);
            if (walletAmt > 0) {
                splitOrderCount += 1;
                splitOrderWalletTotal = roundMoney(splitOrderWalletTotal + walletAmt);
            }
        }

        const searchLower = String(search || "").trim().toLowerCase();
        const searchDigits = normalizePhoneDigits(searchLower);
        const filterType = String(type || "all").trim();
        const matchesSearch = (values) => {
            if (!searchLower) return true;
            return values.some((v) => {
                const s = String(v || "").toLowerCase();
                if (s.includes(searchLower)) return true;
                if (searchDigits && normalizePhoneDigits(s).includes(searchDigits)) return true;
                return false;
            });
        };

        const enrichedLedgers = branchScopedWalletLedgers.map((w) => {
            const acct =
                accountById.get(Number(w.accountId)) ||
                accountByPhone.get(String(w.customerphone || "").trim()) ||
                null;
            const delta = Number(w.amountDelta || 0);
            return {
                ...w,
                rawDate: w.createdAt ? new Date(w.createdAt).getTime() : 0,
                customername: acct?.customername || "",
                customerphone: w.customerphone || acct?.customerphone || "",
                transactionType: w.type || "",
                amount: delta,
                branchname: w.branchid != null ? (branchMap.get(Number(w.branchid)) || "") : "",
                createdAtFormatted: formatLedgerTs(w.createdAt),
            };
        });

        const filteredLedgers = enrichedLedgers
            .filter((w) => filterType === "all" || w.type === filterType)
            .filter((w) =>
                matchesSearch([w.customername, w.customerphone, w.ruleTitle, w.reason, w.orderno, w.reservationno, w.channel, w.type])
            );

        const enrichedHolders = allWalletAccounts
            .map((a) => ({
                ...a,
                businessname: bizMap.get(Number(a.businessid)) || bizMap.get(targetBusinessId) || branch.businessname || "",
                lastActivityRaw: a.lastActivityAt ? new Date(a.lastActivityAt).getTime() : 0,
                lastActivityFormatted: formatLedgerTs(a.lastActivityAt),
            }))
            .filter((a) => matchesSearch([a.customername, a.customerphone]));

        const numericSortFields = new Set([
            "rawDate",
            "lastActivityRaw",
            "ledgerId",
            "amount",
            "amountDelta",
            "balanceAfter",
            "availableBalance",
            "lifetimeCashbackEarned",
            "lifetimeRedeemed",
            "lifetimeExpired",
        ]);

        const activeTab = String(tab).toLowerCase() === "holders" ? "holders" : "ledger";
        const targetList = activeTab === "holders"
            ? sortRecords(enrichedHolders, sortBy || "availableBalance", order, numericSortFields)
            : sortRecords(filteredLedgers, sortBy || "rawDate", order, numericSortFields);

        const paginated = paginateArray(targetList, req.query);

        const cashbackSummary = {
            totalCashbackEarned: cashbackEarnedInBranch,
            totalWalletRedeemed: netWalletRedeemedInBranch,
            totalWalletRefundCredited: walletRefundedInBranch,
            totalOrderRefundsCredited: orderRefundsCreditedInBranch,
            totalDepositRefundsCredited: depositRefundsCreditedInBranch,
            totalOrderAndDepositRefundsCredited: roundMoney(orderRefundsCreditedInBranch + depositRefundsCreditedInBranch),
            totalCashbackClawedBack: cashbackClawedBackInBranch,
            totalWalletExpired: walletExpiredInPeriod,
            activeWalletLiability,
            walletHoldersCount: allWalletAccounts.length,
            ledgerCount: enrichedLedgers.length,
        };

        const splitOrderSummary = {
            splitOrderCount,
            splitOrderWalletTotal,
        };

        return res.status(200).json({
            success: true,
            tab: activeTab,
            business: {
                businessid: targetBusinessId,
                businessname: bizMap.get(targetBusinessId) || branch.businessname || "",
            },
            branch: {
                branchid: branchIdNum,
                branchname: branch.branchname || "",
            },
            kpis: { ...cashbackSummary, ...splitOrderSummary },
            summary: { ...cashbackSummary, ...splitOrderSummary },
            cashbackSummary,
            splitOrderSummary,
            rows: paginated.items,
            totalRecords: paginated.totalRecords,
            totalPages: paginated.totalPages,
            currentPage: paginated.currentPage,
            pageSize: paginated.pageSize,
            isPaginated: paginated.isPaginated,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getCashbackWalletReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getCashbackWalletReport,
};
