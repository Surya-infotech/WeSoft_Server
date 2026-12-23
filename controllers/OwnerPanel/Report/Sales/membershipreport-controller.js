"use strict";

const mongoose = require("mongoose");
const moment = require("moment-timezone");
const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const BranchSchema = require("../../../../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const {
    resolveAdminConnection,
    isOwnerModuleEnabled,
} = require("../../../../utils/subscriptionModuleHelper");
const {
    getMembershipModels,
    syncMembershipLifecycleStates,
} = require("../../../../utils/membershipHelpers");
const { resolveOrderFinancialSummary } = require("../../../../utils/orderDiscountSummary");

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

const getMembershipReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const {
        fromDate,
        toDate,
        planId,
        tab = "orders",
        search,
        sortBy,
        order,
        page,
        limit,
        all,
    } = req.query;

    try {
        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable" });
        }

        const ownerQuery = buildOwnerLookup(ownerId);
        if (!ownerQuery) {
            return res.status(400).json({ message: "Invalid owner ID" });
        }

        const owner = await Owner(adminDb).findOne(ownerQuery).lean();
        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }
        if (!owner.dbName) {
            return res.status(400).json({ message: "Database not found for this owner" });
        }

        const fiscalYearNum = parseInt(selectedFiscalYear, 10);
        const branchIdNum = parseInt(selectedBranch, 10);
        if (Number.isNaN(fiscalYearNum) || Number.isNaN(branchIdNum)) {
            return res.status(400).json({ message: "Invalid fiscal year or branch" });
        }

        const membershipEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership");
        if (!membershipEnabled) {
            return res.status(403).json({
                success: false,
                code: "MODULE_LOCKED",
                module: "membership",
                message: "Membership module is not included in your active subscription plan",
            });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", BranchSchema);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSettingSchema);
        const { MembershipPlanModel, CustomerMembershipModel } = getMembershipModels(ownerDbConnection);

        await syncMembershipLifecycleStates(CustomerMembershipModel, owner.ownerid);

        const [generalSettings, branch, allPlans] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ branchid: branchIdNum }).lean(),
            MembershipPlanModel.find({ ownerid: owner.ownerid })
                .select(
                    "planid businessid planname planType planLevel branchids price status sortOrder badgeColor badgeText currencysymbol currencyposition decimal thousandseparator decimalseparator"
                )
                .sort({ sortOrder: 1, planid: 1 })
                .lean(),
        ]);

        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        const gteIso = fromDate ? moment.tz(String(fromDate).trim().slice(0, 10), timeZone).startOf("day").toISOString() : null;
        const lteIso = toDate ? moment.tz(String(toDate).trim().slice(0, 10), timeZone).endOf("day").toISOString() : null;

        const branchBusinessId = branch?.businessid != null ? Number(branch.businessid) : null;
        const planFilterNum = planId && planId !== "all" && Number.isFinite(Number(planId)) ? Number(planId) : null;

        const branchCurrencyCode = String(branch?.currency || "").trim().toUpperCase();
        const isCurrencyMatched = (itemCurrency) => {
            const c = String(itemCurrency || "").trim().toUpperCase();
            return !branchCurrencyCode || !c || c === branchCurrencyCode;
        };

        const branchAvailablePlans = allPlans.filter((p) => {
            if (branchBusinessId != null && Number(p.businessid) !== branchBusinessId) return false;
            if (!isCurrencyMatched(p.currency)) return false;
            if (p.planLevel === "branch" && Array.isArray(p.branchids) && p.branchids.length > 0) {
                return p.branchids.map(Number).includes(branchIdNum);
            }
            return true;
        });

        const memberFilter = { ownerid: owner.ownerid };
        if (branchBusinessId != null) memberFilter.businessid = branchBusinessId;
        if (planFilterNum != null) memberFilter.planid = planFilterNum;

        const orderMatch = {
            ownerid: owner.ownerid,
            fiscalyearid: fiscalYearNum,
            branchid: branchIdNum,
            orderstatus: { $nin: ["Cancelled", "Canceled"] },
            $or: [
                { "membership.memberCode": { $exists: true, $nin: [null, ""] } },
                { membershipDiscountAmount: { $gt: 0 } },
                { "membership.discountamount": { $gt: 0 } },
                { "membership.allowanceSavings": { $gt: 0 } },
            ],
        };
        if (planFilterNum != null) {
            orderMatch["membership.planid"] = planFilterNum;
        }
        if (gteIso || lteIso) {
            orderMatch.createdAt = {};
            if (gteIso) orderMatch.createdAt.$gte = gteIso;
            if (lteIso) orderMatch.createdAt.$lte = lteIso;
        }

        const [members, memberOrders] = await Promise.all([
            CustomerMembershipModel.find(memberFilter).lean(),
            OrderModel.find(orderMatch).sort({ createdAt: -1 }).lean(),
        ]);

        let currencyDetails = {
            currencysymbol: branch?.currencysymbol || "$",
            currencyposition: branch?.currencyposition || "left",
            decimal: branch?.decimal ?? 2,
            thousandseparator: branch?.thousandseparator || ",",
            decimalseparator: branch?.decimalseparator || ".",
        };
        if (memberOrders.length > 0 && memberOrders[0]?.currencysymbol) {
            const first = memberOrders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || currencyDetails.currencysymbol,
                currencyposition: first.currencyposition || currencyDetails.currencyposition,
                decimal: first.decimal ?? currencyDetails.decimal,
                thousandseparator: first.thousandseparator || currencyDetails.thousandseparator,
                decimalseparator: first.decimalseparator || currencyDetails.decimalseparator,
            };
        }
        const dp = Number.isInteger(Number(currencyDetails.decimal)) ? Number(currencyDetails.decimal) : 2;
        const roundVal = (n) => Number((Number(n) || 0).toFixed(dp));

        const inDateRange = (iso) => {
            if (!iso) return !gteIso && !lteIso;
            if (gteIso && iso < gteIso) return false;
            if (lteIso && iso > lteIso) return false;
            return true;
        };

        const isMemberEligibleForBranch = (m) => {
            if (!isCurrencyMatched(m.currency || m.planSnapshot?.currency)) return false;
            if (m.planLevel !== "branch") return true;
            const ids = Array.isArray(m.branchids) ? m.branchids.map(Number) : [];
            return ids.length === 0 || ids.includes(branchIdNum) || Number(m.branchid) === branchIdNum;
        };

        const extractCurrency = (src, fallback) => {
            if (!src || !src.currencysymbol) return fallback;
            return {
                currencysymbol: src.currencysymbol || fallback.currencysymbol,
                currencyposition: src.currencyposition || fallback.currencyposition,
                decimal: src.decimal ?? fallback.decimal,
                thousandseparator: src.thousandseparator || fallback.thousandseparator,
                decimalseparator: src.decimalseparator || fallback.decimalseparator,
            };
        };

        const planStatsMap = new Map();
        const ensurePlanBucket = (pId, pName = "", pType = "paid", pPrice = 0, pCurrency = null) => {
            const key = Number(pId || 0);
            if (!planStatsMap.has(key)) {
                planStatsMap.set(key, {
                    planid: key,
                    planname: pName || `Plan #${key}`,
                    planType: pType || "paid",
                    price: roundVal(pPrice),
                    currencyDetails: pCurrency || currencyDetails,
                    activeMembers: 0,
                    newEnrollments: 0,
                    subscriptionRevenue: 0,
                    memberOrders: 0,
                    memberOrderRevenue: 0,
                    totalSavingsGiven: 0,
                    netValue: 0,
                });
            } else if (pCurrency?.currencysymbol && !planStatsMap.get(key).currencyDetails?.currencysymbol) {
                planStatsMap.get(key).currencyDetails = pCurrency;
            }
            return planStatsMap.get(key);
        };

        branchAvailablePlans.forEach((p) => {
            if (planFilterNum == null || Number(p.planid) === planFilterNum) {
                ensurePlanBucket(p.planid, p.planname, p.planType, p.price, extractCurrency(p, currencyDetails));
            }
        });

        let activeMembers = 0;
        let newEnrollments = 0;
        let membershipRevenue = 0;
        const paymentRows = [];

        members.filter(isMemberEligibleForBranch).forEach((m) => {
            const memberCurrency = extractCurrency(m, currencyDetails);
            const bucket = ensurePlanBucket(m.planid, m.planname, m.planType, m.price, memberCurrency);
            if (m.status === "active") {
                activeMembers += 1;
                bucket.activeMembers += 1;
            }
            if (inDateRange(m.createdAt)) {
                newEnrollments += 1;
                bucket.newEnrollments += 1;
            }

            (m.paymentHistory || []).forEach((p, idx) => {
                if (String(p.paymentStatus || "").toLowerCase() === "refunded") return;
                if (p.fiscalyearid != null && Number(p.fiscalyearid) !== fiscalYearNum) return;
                if (p.branchid != null && Number(p.branchid) !== branchIdNum) return;
                if (!inDateRange(p.paidAt)) return;

                const amt = Number(p.totalAmount ?? p.amount ?? 0) || 0;
                const baseAmt = Number(p.amount ?? amt) || 0;
                const taxAmt = Number(p.taxAmount ?? 0) || 0;
                const rowCurrency = extractCurrency(p, memberCurrency);

                membershipRevenue += amt;
                bucket.subscriptionRevenue += amt;

                const paidFormatted = p.paidAt
                    ? moment.tz(p.paidAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                    : "-";
                paymentRows.push({
                    _id: `${m._id}_pay_${idx}`,
                    transactionRef: p.transactionRef || "",
                    invoiceNo: p.invoiceNo || "",
                    memberCode: m.memberCode || "",
                    customername: m.customername || "Member",
                    planid: Number(m.planid),
                    planname: m.planname || bucket.planname,
                    paymentMethod: p.paymentMethod || "Online",
                    provider: p.provider || "",
                    paymentStatus: p.paymentStatus || "Paid",
                    baseAmount: roundVal(baseAmt),
                    taxAmount: roundVal(taxAmt),
                    totalAmount: roundVal(amt),
                    currencyDetails: rowCurrency,
                    enrollmentChannel: m.enrollmentChannel || "owner_panel",
                    paidAt: paidFormatted,
                    rawDate: p.paidAt ? new Date(p.paidAt).getTime() : 0,
                });
            });
        });

        let totalSavingsGiven = 0;
        let memberOrderRevenue = 0;
        const formattedOrders = memberOrders.map((o) => {
            const fin = resolveOrderFinancialSummary(o);
            const saved = fin.membershipDiscount;
            const totalAmt = Number(o.totalprice || 0);
            const pId = Number(o.membership?.planid || 0);
            const orderCurrency = extractCurrency(o, currencyDetails);
            const bucket = ensurePlanBucket(pId, o.membership?.planname || "Membership", "paid", 0, orderCurrency);

            totalSavingsGiven += saved;
            memberOrderRevenue += totalAmt;
            bucket.memberOrders += 1;
            bucket.memberOrderRevenue += totalAmt;
            bucket.totalSavingsGiven += saved;

            const orderDateFormatted = o.createdAt
                ? moment.tz(o.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "-";

            return {
                _id: o._id,
                orderno: o.orderno,
                memberCode: o.membership?.memberCode || "-",
                planid: pId,
                planname: o.membership?.planname || "-",
                customername: o.customername || "Walk-in Customer",
                ordertype: o.ordertype || "-",
                orderstatus: o.orderstatus || "-",
                paymentstatus: o.paymentstatus || "-",
                subtotalprice: roundVal(o.subtotalprice),
                membershipSavings: roundVal(saved),
                membershipDiscount: roundVal(fin.membershipDiscount),
                membershipPlanDiscount: roundVal(fin.membershipPlanDiscount),
                membershipAllowanceSavings: roundVal(fin.membershipAllowanceSavings),
                couponDiscount: roundVal(fin.couponDiscount),
                loyaltyDiscount: roundVal(fin.loyaltyDiscount),
                totalDiscount: roundVal(fin.totalDiscount),
                membership: o.membership || null,
                coupon: o.coupon || null,
                loyalty: o.loyalty || null,
                totalprice: roundVal(totalAmt),
                currencyDetails: orderCurrency,
                orderdate: orderDateFormatted,
                createdAt: orderDateFormatted,
                rawDate: o.createdAt ? new Date(o.createdAt).getTime() : 0,
            };
        });

        const planBreakdown = Array.from(planStatsMap.values()).map((row) => ({
            ...row,
            subscriptionRevenue: roundVal(row.subscriptionRevenue),
            memberOrderRevenue: roundVal(row.memberOrderRevenue),
            totalSavingsGiven: roundVal(row.totalSavingsGiven),
            netValue: roundVal(row.subscriptionRevenue + row.memberOrderRevenue - row.totalSavingsGiven),
        }));

        const memberOrdersCount = formattedOrders.length;
        const netRoi = membershipRevenue + memberOrderRevenue - totalSavingsGiven;
        const kpisObj = {
            membershipRevenue: roundVal(membershipRevenue),
            activeMembers,
            newEnrollments,
            memberOrdersCount,
            memberOrderRevenue: roundVal(memberOrderRevenue),
            totalSavingsGiven: roundVal(totalSavingsGiven),
            netRoi: roundVal(netRoi),
            averageOrderValue: memberOrdersCount > 0 ? roundVal(memberOrderRevenue / memberOrdersCount) : 0,
            paymentsCount: paymentRows.length,
            planBreakdownCount: planBreakdown.length,
        };

        const activeSourceList =
            tab === "payments"
                ? paymentRows
                : tab === "plans"
                    ? planBreakdown
                    : formattedOrders;

        let filteredList = activeSourceList;
        if (search && String(search).trim() !== "") {
            const q = String(search).trim().toLowerCase();
            filteredList = activeSourceList.filter((item) =>
                [
                    item.orderno,
                    item.transactionRef,
                    item.invoiceNo,
                    item.memberCode,
                    item.customername,
                    item.planname,
                    item.ordertype,
                    item.paymentMethod,
                    item.provider,
                ]
                    .filter((v) => v != null && v !== "")
                    .some((v) => String(v).toLowerCase().includes(q))
            );
        }

        const sortField = sortBy || (tab === "plans" ? "subscriptionRevenue" : "rawDate");
        const isAsc = order === "asc";
        const numericSortFields = new Set([
            "rawDate",
            "orderno",
            "subtotalprice",
            "membershipSavings",
            "totalDiscount",
            "totalprice",
            "baseAmount",
            "taxAmount",
            "totalAmount",
            "price",
            "activeMembers",
            "newEnrollments",
            "subscriptionRevenue",
            "memberOrders",
            "memberOrderRevenue",
            "totalSavingsGiven",
            "netValue",
        ]);
        filteredList.sort((a, b) => {
            if (sortField === "orderdate" || sortField === "paidAt" || sortField === "createdAt" || sortField === "rawDate") {
                return isAsc ? (a.rawDate || 0) - (b.rawDate || 0) : (b.rawDate || 0) - (a.rawDate || 0);
            }
            if (numericSortFields.has(sortField)) {
                return isAsc ? (Number(a[sortField]) || 0) - (Number(b[sortField]) || 0) : (Number(b[sortField]) || 0) - (Number(a[sortField]) || 0);
            }
            return isAsc
                ? String(a[sortField] || "").localeCompare(String(b[sortField] || ""))
                : String(b[sortField] || "").localeCompare(String(a[sortField] || ""));
        });

        const totalRecords = filteredList.length;
        const isAll = all === "true";
        const availablePlansPayload = branchAvailablePlans.map((p) => ({
            planid: Number(p.planid),
            planname: p.planname,
            planType: p.planType,
            status: Boolean(p.status),
        }));

        if (!isAll) {
            const currentPage = Math.max(1, parseInt(page, 10) || 1);
            const pageSize = Math.max(1, Math.min(100, parseInt(limit, 10) || 10));
            const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
            const startIndex = (currentPage - 1) * pageSize;
            const paged = filteredList.slice(startIndex, startIndex + pageSize);

            return res.status(200).json({
                success: true,
                tab,
                kpis: kpisObj,
                summary: kpisObj,
                rows: paged,
                planBreakdown,
                availablePlans: availablePlansPayload,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true,
            });
        }

        return res.status(200).json({
            success: true,
            tab,
            kpis: kpisObj,
            summary: kpisObj,
            rows: filteredList,
            planBreakdown,
            availablePlans: availablePlansPayload,
            currencyDetails,
            totalRecords,
            totalPages: 1,
            currentPage: 1,
            pageSize: totalRecords,
            isPaginated: false,
        });
    } catch (error) {
        console.error("Error in getMembershipReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getMembershipReport,
};
