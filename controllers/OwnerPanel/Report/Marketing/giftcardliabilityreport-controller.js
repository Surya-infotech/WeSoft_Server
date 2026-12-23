"use strict";

const { getGiftCardModels, roundMoney } = require("../../../../utils/giftCardHelpers");
const {
    resolveMarketingReportContext,
    paginateArray,
    sortRecords,
} = require("../../../../utils/marketingReportHelper");

/**
 * GET /Owner/Report/GetGiftCardLiabilityReport/:ownerId/:selectedFiscalYear/:selectedBranch
 * Aggregates Gift Card Deferred Liability, Cross-Branch Matrix, Inter-Branch Settlement Transfers,
 * and paginated/sorted Gift Card Ledger entries strictly scoped to fiscal year & business.
 */
const getGiftCardLiabilityReport = async (req, res) => {
    try {
        const ctx = await resolveMarketingReportContext(req, res, {
            moduleKey: "giftcards",
            lockedMessage: "Gift Cards module is not included in your active subscription plan.",
            permissionKeys: ["view_gift_card_liability_report", "view_gift_card_cashback_report"],
        });
        if (!ctx) return;

        const {
            owner,
            ownerDbConnection,
            branchIdNum,
            branch,
            targetBusinessId,
            allBranches,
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

        const { GiftCardModel, GiftCardLedgerModel } = getGiftCardModels(ownerDbConnection);

        const branchCurrency = String(currencyDetails?.currency || "").trim().toUpperCase();
        const cardCurrencyFilter = branchCurrency
            ? { $or: [{ currency: branchCurrency }, { currency: "" }, { currency: null }, { currency: { $exists: false } }] }
            : {};

        const [allBusinessCards, periodGcLedgers] = await Promise.all([
            GiftCardModel.find({ ...bizScopedFilter, ...cardCurrencyFilter }).select("-cardCodeHash -pinHash").lean(),
            GiftCardLedgerModel.find({ ...bizScopedFilter, ...createdAtWindow })
                .sort({ createdAt: -1, ledgerId: -1 })
                .lean(),
        ]);

        const cardById = new Map(allBusinessCards.map((c) => [Number(c.giftCardId), c]));
        const matchingCurrencyLedgers = branchCurrency
            ? periodGcLedgers.filter((r) => cardById.has(Number(r.giftCardId)))
            : periodGcLedgers;

        let gcIssuedAtBranch = 0;
        let gcRedeemedAtBranch = 0;
        let gcRefundedAtBranch = 0;
        let gcExpiredInPeriod = 0;

        const matrixMap = new Map();
        const ensureBranchMatrixRow = (bId) => {
            const numId = Number(bId);
            if (!Number.isFinite(numId)) return null;
            if (!matrixMap.has(numId)) {
                matrixMap.set(numId, {
                    branchid: numId,
                    branchname: branchMap.get(numId) || `Branch #${numId}`,
                    issuedAmount: 0,
                    redeemedAmount: 0,
                    crossRedemptionsReceived: 0,
                    crossRedemptionsSent: 0,
                    netSettlement: 0,
                });
            }
            return matrixMap.get(numId);
        };

        for (const b of allBranches) {
            const bCurr = String(b.currency || "").trim().toUpperCase();
            if ((targetBusinessId == null || Number(b.businessid) === targetBusinessId) && (!branchCurrency || !bCurr || bCurr === branchCurrency)) {
                ensureBranchMatrixRow(b.branchid);
            }
        }

        const transferPairMap = new Map();

        for (const row of matchingCurrencyLedgers) {
            const amt = roundMoney(row.amount || 0);
            const rowBranchId = row.branchid != null ? Number(row.branchid) : null;
            const parentCard = cardById.get(Number(row.giftCardId));
            const issuingBranchId = parentCard?.issuedBranchId != null ? Number(parentCard.issuedBranchId) : null;
            const tType = row.transactionType;

            if (rowBranchId === branchIdNum) {
                if (tType === "issue") gcIssuedAtBranch = roundMoney(gcIssuedAtBranch + amt);
                else if (tType === "redeem") gcRedeemedAtBranch = roundMoney(gcRedeemedAtBranch + amt);
                else if (tType === "refund_credit") gcRefundedAtBranch = roundMoney(gcRefundedAtBranch + amt);
                else if (tType === "expire") gcExpiredInPeriod = roundMoney(gcExpiredInPeriod + amt);
            }

            if (rowBranchId != null) {
                const mRow = ensureBranchMatrixRow(rowBranchId);
                if (mRow) {
                    if (tType === "issue") mRow.issuedAmount = roundMoney(mRow.issuedAmount + amt);
                    else if (tType === "redeem") mRow.redeemedAmount = roundMoney(mRow.redeemedAmount + amt);
                }
            }

            if (tType === "redeem" && rowBranchId != null && issuingBranchId != null && rowBranchId !== issuingBranchId && amt > 0) {
                const issueRow = ensureBranchMatrixRow(issuingBranchId);
                const redeemRow = ensureBranchMatrixRow(rowBranchId);
                if (issueRow) {
                    issueRow.crossRedemptionsSent = roundMoney(issueRow.crossRedemptionsSent + amt);
                }
                if (redeemRow) {
                    redeemRow.crossRedemptionsReceived = roundMoney(redeemRow.crossRedemptionsReceived + amt);
                }
                const pairKey = `${issuingBranchId}->${rowBranchId}`;
                const pair = transferPairMap.get(pairKey) || {
                    fromBranchId: issuingBranchId,
                    fromBranchName: branchMap.get(issuingBranchId) || `Branch #${issuingBranchId}`,
                    toBranchId: rowBranchId,
                    toBranchName: branchMap.get(rowBranchId) || `Branch #${rowBranchId}`,
                    transferAmount: 0,
                    redemptionsCount: 0,
                };
                pair.transferAmount = roundMoney(pair.transferAmount + amt);
                pair.redemptionsCount += 1;
                transferPairMap.set(pairKey, pair);
            }
        }

        const crossBranchMatrix = Array.from(matrixMap.values()).map((r) => ({
            ...r,
            netSettlement: roundMoney(r.crossRedemptionsReceived - r.crossRedemptionsSent),
        }));
        const crossBranchSettlements = Array.from(transferPairMap.values()).sort(
            (a, b) => b.transferAmount - a.transferAmount
        );

        let businessGiftCardLiability = 0;
        let branchIssuedLiability = 0;
        let activeCardsCount = 0;
        let depletedCardsCount = 0;
        let frozenCardsCount = 0;
        let expiredCardsCount = 0;

        for (const card of allBusinessCards) {
            if (Number(card.ownerid) !== Number(owner.ownerid)) continue;
            const bal = Math.max(0, roundMoney(card.currentBalance || 0));
            if (["active", "frozen"].includes(card.status)) {
                businessGiftCardLiability = roundMoney(businessGiftCardLiability + bal);
                if (Number(card.issuedBranchId) === branchIdNum) {
                    branchIssuedLiability = roundMoney(branchIssuedLiability + bal);
                }
            }
            if (card.status === "active") activeCardsCount += 1;
            else if (card.status === "depleted") depletedCardsCount += 1;
            else if (card.status === "frozen") frozenCardsCount += 1;
            else if (card.status === "expired") expiredCardsCount += 1;
        }

        const searchLower = String(search || "").trim().toLowerCase();
        const filterType = String(type || "all").trim();
        const filterText = (str) => !searchLower || String(str || "").toLowerCase().includes(searchLower);

        const branchScopedLedgers = matchingCurrencyLedgers
            .filter((r) => r.branchid == null || Number(r.branchid) === branchIdNum)
            .map((r) => {
                const card = cardById.get(Number(r.giftCardId));
                return {
                    ...r,
                    rawDate: r.createdAt ? new Date(r.createdAt).getTime() : 0,
                    maskedCode: card?.maskedCode || "",
                    branchname: r.branchid != null ? (branchMap.get(Number(r.branchid)) || "") : "",
                    issuedBranchName: card?.issuedBranchId != null ? (branchMap.get(Number(card.issuedBranchId)) || "") : "",
                    createdAtFormatted: formatLedgerTs(r.createdAt),
                };
            });

        const filteredLedgers = branchScopedLedgers
            .filter((r) => filterType === "all" || r.transactionType === filterType)
            .filter((r) =>
                filterText(r.maskedCode) ||
                filterText(r.reason) ||
                filterText(r.orderno) ||
                filterText(r.employeeName) ||
                filterText(r.branchname) ||
                filterText(r.transactionType)
            );

        const filteredMatrix = crossBranchMatrix.filter((r) => filterText(r.branchname));
        const filteredSettlements = crossBranchSettlements.filter(
            (p) => filterText(p.fromBranchName) || filterText(p.toBranchName)
        );

        const numericSortFields = new Set([
            "rawDate",
            "ledgerId",
            "amount",
            "balanceAfter",
            "issuedAmount",
            "redeemedAmount",
            "crossRedemptionsSent",
            "crossRedemptionsReceived",
            "netSettlement",
            "transferAmount",
            "redemptionsCount",
        ]);

        const activeTab = ["matrix", "settlements"].includes(String(tab).toLowerCase())
            ? String(tab).toLowerCase()
            : "ledger";

        const targetList = activeTab === "matrix"
            ? sortRecords(filteredMatrix, sortBy || "netSettlement", order, numericSortFields)
            : activeTab === "settlements"
                ? sortRecords(filteredSettlements, sortBy || "transferAmount", order, numericSortFields)
                : sortRecords(filteredLedgers, sortBy || "rawDate", order, numericSortFields);

        const paginated = paginateArray(targetList, req.query);

        const summary = {
            totalIssued: gcIssuedAtBranch,
            totalRedeemed: gcRedeemedAtBranch,
            totalRefundCredited: gcRefundedAtBranch,
            totalExpired: gcExpiredInPeriod,
            branchIssuedLiability,
            businessGiftCardLiability,
            activeCardsCount,
            depletedCardsCount,
            frozenCardsCount,
            expiredCardsCount,
            ledgerCount: branchScopedLedgers.length,
            matrixCount: crossBranchMatrix.length,
            settlementsCount: crossBranchSettlements.length,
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
            kpis: summary,
            summary,
            rows: paginated.items,
            totalRecords: paginated.totalRecords,
            totalPages: paginated.totalPages,
            currentPage: paginated.currentPage,
            pageSize: paginated.pageSize,
            isPaginated: paginated.isPaginated,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getGiftCardLiabilityReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getGiftCardLiabilityReport,
};
