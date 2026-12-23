const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const FiscalYear = require("../../../models/AdminPanel/System/Setting/fiscalyear-model");
const Owner = require("../../../models/UserType/owner-model");
const Business = require("../../../models/AdminPanel/Main/business-model");
const Branch = require("../../../models/AdminPanel/Main/branch-model");
const AuditLog = require("../../../models/AdminPanel/System/auditlog-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const moment = require('moment-timezone');

const toNumber = (value) => {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
};

const formatNoPreviousFiscalYearTrend = (currentValue) => {
    return toNumber(currentValue) > 0 ? "+100" : "0";
};

/** Standard YoY %: ((current − previous) / previous) × 100 */
const formatYearOverYearPercentage = (currentValue, previousValue, hasPreviousFiscalYear) => {
    if (!hasPreviousFiscalYear) return formatNoPreviousFiscalYearTrend(currentValue);

    const current = toNumber(currentValue);
    const previous = toNumber(previousValue);

    if (previous === 0) return formatNoPreviousFiscalYearTrend(current);

    const percent = parseFloat((((current - previous) / previous) * 100).toFixed(2));

    if (percent > 0) return `+${percent}`;
    if (percent < 0) return `${percent}`;
    return "0";
};

/** Growth of a component vs previous year total revenue (distinct trend % per KPI). */
const formatGrowthVsPreviousRevenue = (currentValue, previousValue, previousRevenue, hasPreviousFiscalYear) => {
    if (!hasPreviousFiscalYear) return formatNoPreviousFiscalYearTrend(currentValue);

    const previousBase = toNumber(previousRevenue);
    if (previousBase === 0) return formatNoPreviousFiscalYearTrend(currentValue);

    const diff = toNumber(currentValue) - toNumber(previousValue);
    const percent = parseFloat(((diff / previousBase) * 100).toFixed(2));

    if (percent > 0) return `+${percent}`;
    if (percent < 0) return `${percent}`;
    return "0";
};

const getFiscalYearSubscriptionStats = async (SubscriptionHistoryModel, fiscalYearId) => {
    const query = {
        fiscalyearid: parseInt(fiscalYearId, 10),
        plantype: { $regex: /^paid$/i }
    };
    const allSubscriptions = await SubscriptionHistoryModel.find(query);

    let totalTaxSum = 0;
    let totalEarning = 0;
    let totalRevenue = 0;
    const ownerIds = new Set();

    allSubscriptions.forEach(subscription => {
        const price = parseFloat(subscription.price) || 0;
        const discountAmount = parseFloat(subscription.discountamount) || 0;
        const taxesAmount = parseFloat(subscription.taxesamount) || 0;
        const subscriptionTotalAmount = parseFloat(subscription.totalamount) || 0;

        totalTaxSum += taxesAmount;
        totalEarning += price - discountAmount;
        totalRevenue += subscriptionTotalAmount;

        if (subscription.ownerid != null) {
            ownerIds.add(subscription.ownerid);
        }
    });

    return {
        ownerCount: ownerIds.size,
        totalTaxSum: parseFloat(totalTaxSum.toFixed(2)),
        totalEarning: parseFloat(totalEarning.toFixed(2)),
        totalRevenue: parseFloat(totalRevenue.toFixed(2)),
        allSubscriptions,
    };
};

const buildMonthlySummary = (subscriptions) => {
    const monthlyMap = {};

    subscriptions.forEach(subscription => {
        if (!subscription.purchasedAt) return;

        const purchasedDate = moment(subscription.purchasedAt);
        const month = purchasedDate.month() + 1;
        const subscriptionTotalAmount = parseFloat(subscription.totalamount) || 0;

        if (!monthlyMap[month]) {
            monthlyMap[month] = { monthlyRevenue: 0, subscriptionCount: 0 };
        }

        monthlyMap[month].monthlyRevenue += subscriptionTotalAmount;
        monthlyMap[month].subscriptionCount += 1;
    });

    return Object.entries(monthlyMap)
        .map(([month, data]) => ({
            _id: parseInt(month, 10),
            monthlyRevenue: data.monthlyRevenue,
            subscriptionCount: data.subscriptionCount,
        }))
        .sort((a, b) => a._id - b._id);
};

const get_dashboard_statistics = async (req, res) => {
    try {
        const { fiscalYearId } = req.params;

        if (!fiscalYearId) {
            return res.status(400).json({ message: "fiscalyearid is required" });
        }

        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const FiscalYearModel = FiscalYear(req.db);
        const OwnerModel = Owner(req.db);
        const BusinessModel = Business(req.db);

        const currentFiscalYearId = parseInt(fiscalYearId, 10);
        const currentStats = await getFiscalYearSubscriptionStats(SubscriptionHistoryModel, currentFiscalYearId);

        const previousFiscalYear = await FiscalYearModel.findOne({ fiscalyearid: currentFiscalYearId - 1 });
        const hasPreviousFiscalYear = Boolean(previousFiscalYear);
        const previousStats = previousFiscalYear
            ? await getFiscalYearSubscriptionStats(SubscriptionHistoryModel, previousFiscalYear.fiscalyearid)
            : {
                ownerCount: 0,
                totalTaxSum: 0,
                totalEarning: 0,
                totalRevenue: 0,
            };

        const {
            ownerCount: currentFiscalYearOwnerCount,
            totalTaxSum,
            totalEarning,
            totalRevenue,
            allSubscriptions,
        } = currentStats;

        const activeSubscriptionCount = await SubscriptionHistoryModel.countDocuments({
            status: "active",
            plantype: { $regex: /^paid$/i }
        });

        const totalOwnerCount = await OwnerModel.countDocuments();

        const MiscSettingModel = MiscSetting(req.db);
        const miscSetting = await MiscSettingModel.findOne();
        const CurrencyModel = Currency(req.db);
        let currencyDetailsDoc = null;

        if (miscSetting && miscSetting.currencyid) {
            currencyDetailsDoc = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const currencyDetails = currencyDetailsDoc
            ? {
                currencyid: currencyDetailsDoc.currencyid,
                currency: currencyDetailsDoc.currency,
                currencysymbol: currencyDetailsDoc.currencysymbol,
                currencyposition: currencyDetailsDoc.currencyposition,
                thousandseparator: currencyDetailsDoc.thousandseparator,
                decimalseparator: currencyDetailsDoc.decimalseparator,
                decimal: currencyDetailsDoc.decimal,
            }
            : {};

        const recentlyAddedOwners = await OwnerModel.find()
            .sort({ createdAt: -1 })
            .limit(5)
            .select('profileimage ownerfirstname ownerlastname email createdAt')
            .lean();

        const formattedRecentOwners = recentlyAddedOwners.map(owner => ({
            imageUrl: owner.profileimage || '',
            ownerfirstname: owner.ownerfirstname || '',
            ownerlastname: owner.ownerlastname || '',
            email: owner.email || ''
        }));

        const recentlyAddedBusinesses = await BusinessModel.find()
            .sort({ createdAt: -1 })
            .limit(5)
            .select('imageUrl businessname email createdAt')
            .lean();

        const formattedRecentBusinesses = recentlyAddedBusinesses.map(business => ({
            imageUrl: business.imageUrl || '',
            businessname: business.businessname || '',
            email: business.email || ''
        }));

        const monthlySummary = buildMonthlySummary(allSubscriptions);

        const previousRevenue = previousStats.totalRevenue;

        // ----------------------------------------------------
        // Advanced SaaS Financial Metrics (Phase 3, Point 8)
        // ----------------------------------------------------
        const calculateMonthlyNormalizedRate = (sub) => {
            const amount = parseFloat(sub.totalamount || sub.price) || 0;
            const durationStr = (sub.duration || '').toLowerCase();
            const durationVal = Number(sub.durationvalue) || 1;

            if (durationStr.includes('year')) {
                return amount / (durationVal * 12);
            } else if (durationStr.includes('month')) {
                return amount / durationVal;
            } else if (durationStr.includes('week')) {
                return (amount / durationVal) * 4.33;
            } else if (durationStr.includes('day')) {
                return (amount / durationVal) * 30;
            }
            return amount;
        };

        // 1. MRR & ARR from active paid subscriptions
        const activePaidSubscriptions = await SubscriptionHistoryModel.find({
            status: "active",
            plantype: { $regex: /^paid$/i }
        }).lean();

        let mrr = 0;
        activePaidSubscriptions.forEach(sub => {
            mrr += calculateMonthlyNormalizedRate(sub);
        });
        mrr = parseFloat(mrr.toFixed(2));
        const arr = parseFloat((mrr * 12).toFixed(2));

        // 2. ARPU (Average Revenue Per User)
        const activePayingOwnerIds = new Set(
            activePaidSubscriptions
                .map(s => s.ownerid)
                .filter(id => id != null)
        );
        const activePayingOwnerCount = activePayingOwnerIds.size;
        const arpu = activePayingOwnerCount > 0
            ? parseFloat((mrr / activePayingOwnerCount).toFixed(2))
            : 0;

        // 3. Tenant Churn Rate (% of cancellations in current fiscal year)
        const allFiscalYearSubs = await SubscriptionHistoryModel.find({
            fiscalyearid: currentFiscalYearId
        }).lean();

        const paidSubsInFY = allFiscalYearSubs.filter(s => /paid/i.test(s.plantype));
        const cancelledSubsInFY = paidSubsInFY.filter(s => String(s.status || '').toLowerCase() === 'cancelled');

        const churnRate = paidSubsInFY.length > 0
            ? parseFloat(((cancelledSubsInFY.length / paidSubsInFY.length) * 100).toFixed(1))
            : 0;

        // 4. Net Revenue Retention (NRR)
        let cancelledLoss = 0;
        cancelledSubsInFY.forEach(s => {
            cancelledLoss += parseFloat(s.totalamount || s.price || 0);
        });

        let nrr = 100;
        if (hasPreviousFiscalYear && previousRevenue > 0) {
            nrr = parseFloat(((totalRevenue / previousRevenue) * 100).toFixed(1));
        } else {
            const baseRev = totalRevenue + cancelledLoss;
            nrr = baseRev > 0 ? parseFloat(((totalRevenue / baseRev) * 100).toFixed(1)) : 100;
        }

        // 5. Plan Conversion Rate (Free to Paid upgrades)
        const allPaidSubscriptionsEver = await SubscriptionHistoryModel.find({
            plantype: { $regex: /^paid$/i }
        }).select('ownerid').lean();

        const allPaidOwnerIdsEver = new Set(
            allPaidSubscriptionsEver
                .map(s => s.ownerid)
                .filter(id => id != null)
        );

        const conversionRate = totalOwnerCount > 0
            ? parseFloat(((allPaidOwnerIdsEver.size / totalOwnerCount) * 100).toFixed(1))
            : 0;

        const saasMetrics = {
            mrr,
            arr,
            arpu,
            churnRate,
            nrr,
            conversionRate,
            activePayingOwnerCount,
            cancelledSubscriptionCount: cancelledSubsInFY.length,
            convertedOwnersCount: allPaidOwnerIdsEver.size,
            totalOwnersCount: totalOwnerCount,
        };

        const kpiDifferences = {
            taxDifference: formatGrowthVsPreviousRevenue(
                totalTaxSum,
                previousStats.totalTaxSum,
                previousRevenue,
                hasPreviousFiscalYear
            ),
            subtotalDifference: formatGrowthVsPreviousRevenue(
                totalEarning,
                previousStats.totalEarning,
                previousRevenue,
                hasPreviousFiscalYear
            ),
            revenueDifference: formatYearOverYearPercentage(
                totalRevenue,
                previousRevenue,
                hasPreviousFiscalYear
            ),
            ownerCountDifference: formatYearOverYearPercentage(
                currentFiscalYearOwnerCount,
                previousStats.ownerCount,
                hasPreviousFiscalYear
            ),
        };

        // ----------------------------------------------------
        // 1. Top Performing Owners Leaderboard
        // ----------------------------------------------------
        const BranchModel = Branch(req.db);
        const allBusinesses = await BusinessModel.find().lean();
        const allOwners = await OwnerModel.find().lean();
        const allBranches = await BranchModel.find().lean();

        const ownerSpendMap = {};
        allSubscriptions.forEach(sub => {
            const oid = sub.ownerid;
            if (oid == null) return;
            if (!ownerSpendMap[oid]) {
                ownerSpendMap[oid] = {
                    totalSpent: 0,
                    planName: sub.planname || 'Standard Plan',
                    planType: sub.plantype || 'Paid',
                    status: sub.status || 'active',
                };
            }
            ownerSpendMap[oid].totalSpent += parseFloat(sub.totalamount || sub.price || 0);
            if (sub.status === 'active') {
                ownerSpendMap[oid].planName = sub.planname || ownerSpendMap[oid].planName;
                ownerSpendMap[oid].planType = sub.plantype || ownerSpendMap[oid].planType;
            }
        });

        const bizOwnerMap = new Map(allBusinesses.map(b => [b.businessid, b.ownerid]));
        const ownerBranchCountMap = {};
        allBranches.forEach(br => {
            const oid = br.ownerid != null ? br.ownerid : bizOwnerMap.get(br.businessid);
            if (oid != null) {
                ownerBranchCountMap[oid] = (ownerBranchCountMap[oid] || 0) + 1;
            }
        });

        const leaderboardCandidates = allOwners.map(owner => {
            const oid = owner.ownerid;
            const spendInfo = ownerSpendMap[oid] || { totalSpent: 0, planName: 'Free Trial', planType: 'Free' };
            const branchCount = ownerBranchCountMap[oid] || 0;
            const fullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(' ') || 'Owner';

            return {
                ownerId: oid,
                ownerName: fullName,
                email: owner.email || '',
                imageUrl: owner.profileimage || '',
                planName: spendInfo.planName,
                planType: spendInfo.planType,
                totalSpent: parseFloat(spendInfo.totalSpent.toFixed(2)),
                branchCount,
            };
        });

        leaderboardCandidates.sort((a, b) => b.totalSpent - a.totalSpent || b.branchCount - a.branchCount);
        const topOwners = leaderboardCandidates.slice(0, 5).map((item, idx) => ({
            ...item,
            rank: idx + 1,
        }));

        // ----------------------------------------------------
        // 2. Real-Time Platform Live Event Stream
        // ----------------------------------------------------
        const AuditLogModel = AuditLog(req.db);
        const recentAuditLogs = await AuditLogModel.find()
            .sort({ createdAt: -1 })
            .limit(8)
            .lean();

        const logTimeZone = miscSetting?.timeZone || 'UTC';
        const logDateFormat = miscSetting?.dateFormat || 'DD/MM/YYYY';
        const logTimeFormat = miscSetting?.timeFormat || 'hh:mm A';
        const fullLogDateTimeFormat = `${logDateFormat} ${logTimeFormat}`;

        const liveActivityFeed = recentAuditLogs.map(log => ({
            id: log.auditId || log._id,
            action: log.action || 'System Event',
            category: log.category || 'General',
            description: log.description || '',
            performedBy: log.performedBy?.adminName || 'Super Admin',
            targetResource: log.targetResource?.resourceName || log.targetResource?.resourceType || 'System',
            createdAt: log.createdAt,
            createdAtFormatted: log.createdAt ? moment(log.createdAt).tz(logTimeZone).format(fullLogDateTimeFormat) : '-',
            severity: log.severity || 'info',
            status: log.status || 'success',
        }));

        // ----------------------------------------------------
        // 3. Tenant Cohort Retention Matrix
        // ----------------------------------------------------
        const quarterLabels = [
            { id: 1, name: 'Q1 (Apr - Jun)', months: [4, 5, 6] },
            { id: 2, name: 'Q2 (Jul - Sep)', months: [7, 8, 9] },
            { id: 3, name: 'Q3 (Oct - Dec)', months: [10, 11, 12] },
            { id: 4, name: 'Q4 (Jan - Mar)', months: [1, 2, 3] },
        ];

        const activeOwnerIdSet = new Set(activePaidSubscriptions.map(s => s.ownerid));

        const cohortRetention = quarterLabels.map(q => {
            const cohortOwners = allOwners.filter(o => {
                if (!o.createdAt) return false;
                const m = moment(o.createdAt).month() + 1;
                return q.months.includes(m);
            });

            const newTenants = cohortOwners.length;
            const activeTenants = cohortOwners.filter(o => activeOwnerIdSet.has(o.ownerid)).length;
            const retentionRate = newTenants > 0 ? parseFloat(((activeTenants / newTenants) * 100).toFixed(1)) : 100;

            let health = 'healthy';
            if (retentionRate < 60) health = 'risk';
            else if (retentionRate < 80) health = 'warning';

            return {
                quarter: q.name,
                newTenants,
                activeTenants,
                retentionRate,
                health,
            };
        });

        return res.status(200).json({
            totalTaxSum: toNumber(totalTaxSum),
            totalSubtotalSum: toNumber(totalEarning),
            totalPriceSum: toNumber(totalRevenue),
            monthlySummary,
            totalOwnerCount,
            activeSubscriptionCount,
            recentlyAddedOwners: formattedRecentOwners,
            recentlyAddedBusinesses: formattedRecentBusinesses,
            currencyDetails,
            kpiDifferences,
            saasMetrics,
            topOwners,
            liveActivityFeed,
            cohortRetention,
        });
    } catch (error) {
        console.log("Error fetching dashboard statistics:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_dashboard_statistics };