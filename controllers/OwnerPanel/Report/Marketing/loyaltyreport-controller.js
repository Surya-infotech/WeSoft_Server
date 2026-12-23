"use strict";

const mongoose = require("mongoose");
const moment = require("moment-timezone");
const Owner = require("../../../../models/UserType/owner-model");
const BranchSchema = require("../../../../models/Owner/Main/branch-model");
const BusinessSchema = require("../../../../models/Owner/Main/business-model");
const FiscalYearSchema = require("../../../../models/Owner/System/Setting/fiscalyear-model");
const MiscSettingSchema = require("../../../../models/Owner/System/Setting/miscsetting-model");
const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../../utils/hrmsPermissionHelper");
const {
    getRewardModels,
    resolveEffectiveRewardProgramRates,
    roundMoney,
    normalizePhoneDigits,
} = require("../../../../utils/rewardHelpers");

const buildOwnerLookup = (ownerIdParam) => {
    const str = String(ownerIdParam || "").trim();
    const numericId = Number(str);
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(str)) {
        clauses.push({ _id: str });
    }
    if (str !== "" && Number.isFinite(numericId)) {
        clauses.push({ ownerid: numericId });
    }
    if (clauses.length === 0) return null;
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
};

const ISSUED_LEDGER_TYPES = new Set([
    "earn",
    "signup_bonus",
    "first_order_bonus",
    "birthday_bonus",
    "visit_bonus",
]);

const parseDateMoment = (value, timeZone) => {
    const clean = String(value || "").trim();
    if (!clean) return null;
    const formats = ["YYYY-MM-DD", "DD/MM/YYYY", "DD-MM-YYYY", moment.ISO_8601];
    const parsed = moment.tz(clean, formats, true, timeZone);
    if (parsed.isValid()) return parsed;
    const loose = moment.tz(clean, timeZone);
    return loose.isValid() ? loose : null;
};

/**
 * GET /Owner/Report/GetLoyaltyReport/:ownerId/:selectedFiscalYear/:selectedBranch
 * (Also aliased at /Owner/Report/LoyaltyPointsSummary/:ownerId/:selectedFiscalYear/:selectedBranch)
 * Aggregates points issued, redeemed, expired, liability value, ledger history, and top holders
 * strictly scoped to the selected branch and fiscal year.
 */
const getLoyaltyPointsSummary = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const {
        fromDate,
        toDate,
        tab = "ledger",
        type = "all",
        search = "",
        sortBy,
        order,
        page = 1,
        limit = 10,
        all = "false",
    } = req.query;

    try {
        const adminDb = (await resolveAdminConnection(req)) || req.db;
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable" });
        }

        const ownerQuery = buildOwnerLookup(ownerId);
        if (!ownerQuery) {
            return res.status(400).json({ message: "Invalid owner ID" });
        }

        const owner = await Owner(adminDb).findOne(ownerQuery).lean();
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const fiscalYearNum = parseInt(selectedFiscalYear, 10);
        const branchIdNum = parseInt(selectedBranch, 10);
        if (
            Number.isNaN(fiscalYearNum) ||
            Number.isNaN(branchIdNum) ||
            fiscalYearNum <= 0 ||
            branchIdNum <= 0
        ) {
            return res.status(400).json({ message: "Invalid fiscal year or branch" });
        }

        const rewardsEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "rewards");
        if (!rewardsEnabled) {
            return res.status(403).json({
                success: false,
                code: "MODULE_LOCKED",
                module: "rewards",
                message: "Loyalty rewards module is not included in your active subscription plan",
            });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_loyalty_report");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", BranchSchema);
        const BusinessModel =
            ownerDbConnection.models.Business ||
            ownerDbConnection.model("Business", BusinessSchema);
        const FiscalYearModel =
            ownerDbConnection.models.FiscalYear ||
            ownerDbConnection.model("FiscalYear", FiscalYearSchema);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSettingSchema);
        const OrderModel =
            ownerDbConnection.models.Order ||
            ownerDbConnection.model("Order", OrderSchema);
        const { RewardProgramModel, CustomerRewardAccountModel, RewardLedgerModel } =
            getRewardModels(ownerDbConnection);

        const [generalSettings, branchDoc, fallbackBranchDoc, businesses, fiscalYearDoc, programs] =
            await Promise.all([
                MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
                BranchModel.findOne({ ownerid: owner.ownerid, branchid: branchIdNum }).lean(),
                BranchModel.findOne({ branchid: branchIdNum }).lean(),
                BusinessModel.find({ ownerid: owner.ownerid }).select("businessid businessname").lean(),
                FiscalYearModel.findOne({ ownerid: owner.ownerid, fiscalyearid: fiscalYearNum }).lean(),
                RewardProgramModel.find({ ownerid: owner.ownerid }).lean(),
            ]);

        const branch = branchDoc || fallbackBranchDoc;
        if (!branch) {
            return res.status(404).json({ message: "Branch not found" });
        }

        const rawTz = String(generalSettings?.timeZone || "UTC").trim();
        const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";
        const dateFormat = generalSettings?.dateFormat || "DD/MM/YYYY";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";

        const fyStartMoment = parseDateMoment(fiscalYearDoc?.startdate, timeZone);
        const fyEndMoment = parseDateMoment(fiscalYearDoc?.enddate, timeZone);
        const fyStartIso = fyStartMoment ? fyStartMoment.startOf("day").toISOString() : null;
        const fyEndIso = fyEndMoment ? fyEndMoment.endOf("day").toISOString() : null;

        const reqStartMoment = parseDateMoment(fromDate, timeZone);
        const reqEndMoment = parseDateMoment(toDate, timeZone);
        const reqStartIso = reqStartMoment ? reqStartMoment.startOf("day").toISOString() : null;
        const reqEndIso = reqEndMoment ? reqEndMoment.endOf("day").toISOString() : null;

        // Intersect selected fiscal year dates with optional ReportDateFilter range
        let gteIso = fyStartIso;
        if (reqStartIso && (!gteIso || reqStartIso > gteIso)) {
            gteIso = reqStartIso;
        }
        let lteIso = fyEndIso;
        if (reqEndIso && (!lteIso || reqEndIso < lteIso)) {
            lteIso = reqEndIso;
        }

        const targetBusinessId = branch.businessid != null ? Number(branch.businessid) : null;
        const bizMap = new Map(businesses.map((b) => [Number(b.businessid), b.businessname || ""]));
        const programMap = new Map(programs.map((p) => [Number(p.businessid), p]));

        const createdAtWindow =
            gteIso || lteIso
                ? {
                    createdAt: {
                        ...(gteIso ? { $gte: gteIso } : {}),
                        ...(lteIso ? { $lte: lteIso } : {}),
                    },
                }
                : {};

        const baseLedgerFilter = {
            ownerid: owner.ownerid,
            $or: [{ branchid: branchIdNum }, { branchid: null }],
            ...(targetBusinessId != null ? { businessid: targetBusinessId } : {}),
            ...createdAtWindow,
        };

        const orderFilter = {
            ownerid: owner.ownerid,
            fiscalyearid: fiscalYearNum,
            branchid: branchIdNum,
            orderstatus: { $nin: ["Cancelled", "Canceled", "Rejected"] },
            $or: [
                { loyaltyPointsDiscount: { $gt: 0 } },
                { "loyalty.pointsRedeemed": { $gt: 0 } },
            ],
            ...createdAtWindow,
        };

        const accountFilter = {
            ownerid: owner.ownerid,
            ...(targetBusinessId != null ? { businessid: targetBusinessId } : {}),
        };

        const [rawPeriodLedger, allAccounts, discountedOrders] = await Promise.all([
            RewardLedgerModel.find(baseLedgerFilter).sort({ createdAt: -1, ledgerId: -1 }).lean(),
            CustomerRewardAccountModel.find(accountFilter).lean(),
            OrderModel.find(orderFilter)
                .select(
                    "_id orderno customername customerphone loyaltyPointsDiscount loyalty createdAt currencysymbol currencyposition decimal thousandseparator decimalseparator"
                )
                .lean(),
        ]);

        // Cross-check order-linked ledger entries so order fiscalyearid stays consistent
        const linkedOrderObjectIds = Array.from(
            new Set(
                rawPeriodLedger
                    .map((r) => String(r.orderId || "").trim())
                    .filter((id) => mongoose.Types.ObjectId.isValid(id))
            )
        );
        const linkedOrdersDocs = linkedOrderObjectIds.length > 0
            ? await OrderModel.find({
                ownerid: owner.ownerid,
                _id: { $in: linkedOrderObjectIds },
            })
                .select("_id fiscalyearid branchid")
                .lean()
            : [];
        const linkedOrderMap = new Map(linkedOrdersDocs.map((o) => [String(o._id), o]));

        const periodLedger = rawPeriodLedger.filter((row) => {
            const ordId = String(row.orderId || "").trim();
            if (!ordId || !linkedOrderMap.has(ordId)) return true;
            const ord = linkedOrderMap.get(ordId);
            if (ord.fiscalyearid != null && Number(ord.fiscalyearid) !== fiscalYearNum) return false;
            if (ord.branchid != null && Number(ord.branchid) !== branchIdNum) return false;
            return true;
        });

        let currencyDetails = {
            currencysymbol: branch.currencysymbol || "$",
            currencyposition: branch.currencyposition || "left",
            decimal: branch.decimal ?? 2,
            thousandseparator: branch.thousandseparator || ",",
            decimalseparator: branch.decimalseparator || ".",
        };
        if (discountedOrders.length > 0 && discountedOrders[0]?.currencysymbol) {
            const first = discountedOrders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || currencyDetails.currencysymbol,
                currencyposition: first.currencyposition || currencyDetails.currencyposition,
                decimal: first.decimal ?? currencyDetails.decimal,
                thousandseparator: first.thousandseparator || currencyDetails.thousandseparator,
                decimalseparator: first.decimalseparator || currencyDetails.decimalseparator,
            };
        }

        const acctByPhone = new Map();
        const acctByBusinessAndPhone = new Map();
        for (const acc of allAccounts) {
            const phone = normalizePhoneDigits(acc.customerphone) || String(acc.customerphone || "").trim();
            if (!phone) continue;
            acctByBusinessAndPhone.set(`${acc.businessid}_${phone}`, acc);
            if (!acctByPhone.has(phone)) acctByPhone.set(phone, acc);
        }

        let pointsIssued = 0;
        let pointsRedeemed = 0;
        let pointsReleased = 0;
        let pointsExpired = 0;
        const typeBreakdownMap = new Map();
        const holderStatsMap = new Map();

        const rawProg = targetBusinessId != null ? programMap.get(targetBusinessId) : null;
        const effectiveProg = resolveEffectiveRewardProgramRates(rawProg, branchIdNum);
        const unitPts = Math.max(1, Number(effectiveProg?.pointsPerDiscountUnit || 100));
        const unitVal = Math.max(0, Number(effectiveProg?.discountValuePerUnit || 0));

        const ensureHolderBucket = (phoneRaw, fallbackName = "", bizId = targetBusinessId) => {
            const normalizedPhone = normalizePhoneDigits(phoneRaw) || String(phoneRaw || "").trim();
            if (!normalizedPhone) return null;
            if (!holderStatsMap.has(normalizedPhone)) {
                const matchedAcc =
                    (bizId != null ? acctByBusinessAndPhone.get(`${bizId}_${normalizedPhone}`) : null) ||
                    acctByPhone.get(normalizedPhone) ||
                    null;
                const availPts = matchedAcc ? Math.max(0, Math.round(Number(matchedAcc.availablePoints || 0))) : 0;
                const estLiability = roundMoney((availPts / unitPts) * unitVal);
                holderStatsMap.set(normalizedPhone, {
                    _id: matchedAcc?._id || normalizedPhone,
                    accountId: matchedAcc?.accountId ?? null,
                    businessid: matchedAcc?.businessid ?? bizId ?? null,
                    businessname:
                        bizMap.get(Number(matchedAcc?.businessid ?? bizId)) || branch.businessname || "",
                    customerid: matchedAcc?.customerid ?? null,
                    customername: matchedAcc?.customername || fallbackName || normalizedPhone,
                    customerphone: matchedAcc?.customerphone || normalizedPhone,
                    availablePoints: availPts,
                    periodEarned: 0,
                    periodRedeemed: 0,
                    periodExpired: 0,
                    lifetimeEarned: Math.max(0, Math.round(Number(matchedAcc?.lifetimeEarned || 0))),
                    lifetimeRedeemed: Math.max(0, Math.round(Number(matchedAcc?.lifetimeRedeemed || 0))),
                    estimatedLiabilityValue: estLiability,
                    lastActivityRaw: 0,
                    lastActivity: "-",
                    rawDate: 0,
                });
            }
            return holderStatsMap.get(normalizedPhone);
        };

        const formattedLedger = periodLedger.map((row) => {
            const delta = Math.round(Number(row.pointsDelta || 0));
            const rowType = String(row.type || "");
            const stat = typeBreakdownMap.get(rowType) || { type: rowType, count: 0, pointsDelta: 0 };
            stat.count += 1;
            stat.pointsDelta += delta;
            typeBreakdownMap.set(rowType, stat);

            if (ISSUED_LEDGER_TYPES.has(rowType) && delta > 0) {
                pointsIssued += delta;
            } else if (rowType === "redeem") {
                pointsRedeemed += Math.abs(delta);
            } else if (rowType === "release") {
                pointsReleased += Math.max(0, delta);
            } else if (rowType === "expire") {
                pointsExpired += Math.abs(delta);
            }

            const phoneKey = normalizePhoneDigits(row.customerphone) || String(row.customerphone || "").trim();
            const matchedAcc =
                acctByBusinessAndPhone.get(`${row.businessid}_${phoneKey}`) ||
                acctByPhone.get(phoneKey) ||
                null;
            const holderBucket = ensureHolderBucket(
                row.customerphone,
                matchedAcc?.customername || row.customerphone,
                row.businessid
            );
            const ts = row.createdAt ? new Date(row.createdAt).getTime() : 0;
            const createdAtFormatted = row.createdAt
                ? moment.tz(row.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "-";

            if (holderBucket) {
                if (ISSUED_LEDGER_TYPES.has(rowType) && delta > 0) {
                    holderBucket.periodEarned += delta;
                } else if (rowType === "redeem") {
                    holderBucket.periodRedeemed += Math.abs(delta);
                } else if (rowType === "release") {
                    holderBucket.periodRedeemed = Math.max(0, holderBucket.periodRedeemed - Math.max(0, delta));
                } else if (rowType === "expire") {
                    holderBucket.periodExpired += Math.abs(delta);
                }
                if (ts > holderBucket.rawDate) {
                    holderBucket.rawDate = ts;
                    holderBucket.lastActivityRaw = ts;
                    holderBucket.lastActivity = createdAtFormatted;
                }
            }

            return {
                _id: row._id,
                ledgerId: row.ledgerId,
                businessid: row.businessid,
                branchid: row.branchid ?? branchIdNum,
                branchname: branch.branchname || "",
                businessname: bizMap.get(Number(row.businessid)) || branch.businessname || "",
                customerid: row.customerid ?? matchedAcc?.customerid ?? null,
                customername: matchedAcc?.customername || row.customerphone || "-",
                customerphone: row.customerphone || "-",
                type: rowType,
                pointsDelta: delta,
                balanceAfter: row.balanceAfter ?? 0,
                orderId: row.orderId || "",
                orderno: row.orderno ?? null,
                reason: row.reason || "",
                createdAt: createdAtFormatted,
                createdAtFormatted,
                rawDate: ts,
            };
        });

        // Include customers from discounted orders in this branch+FY if they don't already have a bucket
        for (const ord of discountedOrders) {
            const bucket = ensureHolderBucket(ord.customerphone, ord.customername, targetBusinessId);
            const ts = ord.createdAt ? new Date(ord.createdAt).getTime() : 0;
            if (bucket && ts > bucket.rawDate) {
                bucket.rawDate = ts;
                bucket.lastActivityRaw = ts;
                bucket.lastActivity = moment.tz(ord.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`);
            }
        }

        const holdersList = Array.from(holderStatsMap.values());
        let activeOutstandingPoints = 0;
        let activeLiabilityValue = 0;
        for (const h of holdersList) {
            activeOutstandingPoints += h.availablePoints;
            activeLiabilityValue += h.estimatedLiabilityValue;
        }

        const netRedeemed = Math.max(0, pointsRedeemed - pointsReleased);
        const totalLoyaltyDiscountGiven = roundMoney(
            discountedOrders.reduce(
                (sum, o) => sum + Math.max(0, Number(o.loyaltyPointsDiscount ?? o.loyalty?.discountAmount ?? 0)),
                0
            )
        );

        const activeTab = String(tab || "ledger").toLowerCase() === "holders" ? "holders" : "ledger";
        const cleanType = String(type || "all").trim();
        const cleanSearch = String(search || "").trim().toLowerCase();

        let filteredList =
            activeTab === "holders"
                ? holdersList
                : formattedLedger.filter((row) => cleanType === "all" || row.type === cleanType);

        if (cleanSearch) {
            const digits = normalizePhoneDigits(cleanSearch);
            filteredList = filteredList.filter((item) => {
                const haystacks =
                    activeTab === "holders"
                        ? [item.customername, item.customerphone]
                        : [
                            item.customername,
                            item.customerphone,
                            item.orderno != null ? String(item.orderno) : "",
                            item.reason,
                            item.type,
                        ];
                return haystacks.some((v) => {
                    const str = String(v || "").toLowerCase();
                    if (str.includes(cleanSearch)) return true;
                    if (digits && normalizePhoneDigits(str).includes(digits)) return true;
                    return false;
                });
            });
        }

        const defaultSort = activeTab === "holders" ? "availablePoints" : "rawDate";
        const sortField = String(sortBy || defaultSort).trim();
        const isAsc = String(order || "desc").toLowerCase() === "asc";
        const numericSortFields = new Set([
            "rawDate",
            "lastActivityRaw",
            "ledgerId",
            "pointsDelta",
            "balanceAfter",
            "orderno",
            "availablePoints",
            "periodEarned",
            "periodRedeemed",
            "periodExpired",
            "lifetimeEarned",
            "lifetimeRedeemed",
            "estimatedLiabilityValue",
        ]);

        filteredList.sort((a, b) => {
            if (sortField === "createdAt" || sortField === "createdAtFormatted" || sortField === "rawDate") {
                return isAsc ? (a.rawDate || 0) - (b.rawDate || 0) : (b.rawDate || 0) - (a.rawDate || 0);
            }
            if (sortField === "lastActivity" || sortField === "lastActivityRaw") {
                return isAsc
                    ? (a.lastActivityRaw || 0) - (b.lastActivityRaw || 0)
                    : (b.lastActivityRaw || 0) - (a.lastActivityRaw || 0);
            }
            if (numericSortFields.has(sortField)) {
                return isAsc
                    ? (Number(a[sortField]) || 0) - (Number(b[sortField]) || 0)
                    : (Number(b[sortField]) || 0) - (Number(a[sortField]) || 0);
            }
            return isAsc
                ? String(a[sortField] || "").localeCompare(String(b[sortField]) || "")
                : String(b[sortField] || "").localeCompare(String(a[sortField]) || "");
        });

        const totalRecords = filteredList.length;
        const fetchAll = String(all).toLowerCase() === "true";
        const pageSize = fetchAll ? totalRecords : Math.max(1, Math.min(200, parseInt(limit, 10) || 10));
        const totalPages = fetchAll ? 1 : Math.max(1, Math.ceil(totalRecords / pageSize));
        const currentPage = fetchAll ? 1 : Math.max(1, Math.min(totalPages, parseInt(page, 10) || 1));
        const rows = fetchAll
            ? filteredList
            : filteredList.slice((currentPage - 1) * pageSize, currentPage * pageSize);

        const kpisObj = {
            pointsIssued,
            pointsRedeemed: netRedeemed,
            grossPointsRedeemed: pointsRedeemed,
            pointsReleased,
            pointsExpired,
            netPointsDelta: pointsIssued - netRedeemed - pointsExpired,
            activeAccountsCount: holdersList.length,
            activeOutstandingPoints,
            activeLiabilityValue: roundMoney(activeLiabilityValue),
            ordersWithLoyaltyDiscount: discountedOrders.length,
            totalLoyaltyDiscountGiven,
            ledgerCount: formattedLedger.length,
            holdersCount: holdersList.length,
        };

        return res.status(200).json({
            success: true,
            tab: activeTab,
            kpis: kpisObj,
            summary: kpisObj,
            rows,
            typeBreakdown: Array.from(typeBreakdownMap.values()),
            currencyDetails,
            totalRecords,
            totalPages,
            currentPage,
            pageSize,
            isPaginated: !fetchAll,
        });
    } catch (error) {
        console.error("Error in getLoyaltyPointsSummary:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getLoyaltyPointsSummary,
};
