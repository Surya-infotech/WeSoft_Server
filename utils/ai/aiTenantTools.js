"use strict";

const OrderSchema = require("../../models/Owner/Home/Order-model");
const PosRegisterShiftSchema = require("../../models/Owner/Home/posregistershift-model");
const TableReservationSchema = require("../../models/Owner/Home/tablereservation-model");
const ReviewSchema = require("../../models/Owner/Home/review-model");
const ItemSchema = require("../../models/Owner/Menu/item-model");
const RecipeSchema = require("../../models/Owner/Inventory/recipe-model");
const IngredientSchema = require("../../models/Owner/Inventory/ingredient-model");
const StockLedgerSchema = require("../../models/Owner/Inventory/stockledger-model");
const StockAdjustmentSchema = require("../../models/Owner/Inventory/stockadjustment-model");
const IncomeExpenseTransactionSchema = require("../../models/Owner/Finance/income-expense-transaction-model");
const EmployeeAttendanceSchema = require("../../models/Owner/HRMS/employee-attendance-model");
const OwnerCustomerSchema = require("../../models/Owner/Main/customer-model");

const getModel = (db, name, schema, collectionName = null) => {
    if (db?.models?.[name]) return db.models[name];
    return collectionName ? db.model(name, schema, collectionName) : db.model(name, schema);
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const parseIsoRange = (days = 30) => {
    const safeDays = Math.min(180, Math.max(1, Number(days) || 30));
    const end = new Date();
    const start = new Date(end.getTime() - safeDays * 86400000);
    return {
        days: safeDays,
        startIso: start.toISOString(),
        startDate: start.toISOString().slice(0, 10),
        endDate: end.toISOString().slice(0, 10),
    };
};

const buildScope = ({ ownerId, branchId = 0, fiscalYearId = null }, { includeFiscalYear = true } = {}) => {
    const match = { ownerid: Number(ownerId) };
    const numBranch = Number(branchId);
    if (Number.isFinite(numBranch) && numBranch > 0) {
        match.branchid = numBranch;
    }
    const numFy = Number(fiscalYearId);
    if (includeFiscalYear && Number.isFinite(numFy) && numFy > 0) {
        match.fiscalyearid = numFy;
    }
    return match;
};

const extractActiveOrderLines = (order) => {
    const lines = [];
    const kots = Array.isArray(order?.kotDetails) ? order.kotDetails : [];
    for (const kot of kots) {
        if (String(kot?.kotStatus || "").toLowerCase() === "cancelled") continue;
        const kotItems = Array.isArray(kot?.kotItems) ? kot.kotItems : [];
        for (const item of kotItems) {
            if (String(item?.itemStatus || "").toLowerCase() === "cancelled") continue;
            const qty = Math.max(0, Number(item?.qty) || 0);
            if (qty <= 0) continue;
            const addonUnitTotal = Array.isArray(item?.addons)
                ? item.addons.reduce((sum, a) => sum + (Number(a?.addonprice) || 0), 0)
                : 0;
            const lineRevenue =
                item?.amount !== undefined && item?.amount !== null
                    ? Number(item.amount) || 0
                    : ((Number(item?.price) || 0) + addonUnitTotal) * qty;
            lines.push({
                itemid: Number(item?.itemid) || 0,
                itemname: String(item?.itemname || "Item"),
                qty,
                revenue: round2(lineRevenue),
            });
        }
    }
    return lines;
};

/**
 * Tool 1: Sales, AOV, Discounts, Refunds & Expense / P&L Summary.
 */
const tool_get_sales_and_pnl_summary = async (ownerDb, context, args = {}) => {
    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const FinanceTxModel = getModel(ownerDb, "IncomeExpenseTransaction", IncomeExpenseTransactionSchema);

    const { days, startIso, startDate } = parseIsoRange(args?.days ?? context?.days ?? 30);
    const orderMatch = buildScope(context, { includeFiscalYear: true });
    const orders = await OrderModel.find({
        ...orderMatch,
        createdAt: { $gte: startIso },
    })
        .select(
            "orderno branchid branchname ordertype orderstatus paymentstatus paymentmethod subtotalprice discountAmount totalDiscountAmount membershipDiscountAmount loyaltyPointsDiscount totaltax totalprice refundAmount createdAt"
        )
        .lean();

    let grossSales = 0;
    let netRevenue = 0;
    let totalTax = 0;
    let totalDiscount = 0;
    let totalRefunds = 0;
    let activeOrdersCount = 0;
    let cancelledOrdersCount = 0;
    const byOrderType = {};
    const byPaymentMethod = {};
    const byDay = {};

    for (const o of orders) {
        const status = String(o.orderstatus || "").toLowerCase();
        if (status === "cancelled") {
            cancelledOrdersCount += 1;
            continue;
        }
        activeOrdersCount += 1;
        const gross = Number(o.subtotalprice) || 0;
        const disc = Number(o.totalDiscountAmount ?? o.discountAmount) || 0;
        const tax = Number(o.totaltax) || 0;
        const total = Number(o.totalprice) || 0;
        const refund = Number(o.refundAmount) || 0;

        grossSales += gross;
        totalDiscount += disc;
        totalTax += tax;
        totalRefunds += refund;
        netRevenue += Math.max(0, total - refund);

        const oType = o.ordertype || "Other";
        byOrderType[oType] = byOrderType[oType] || { orders: 0, revenue: 0 };
        byOrderType[oType].orders += 1;
        byOrderType[oType].revenue = round2(byOrderType[oType].revenue + total);

        const pMethod = o.paymentmethod || "Cash";
        byPaymentMethod[pMethod] = byPaymentMethod[pMethod] || { orders: 0, revenue: 0 };
        byPaymentMethod[pMethod].orders += 1;
        byPaymentMethod[pMethod].revenue = round2(byPaymentMethod[pMethod].revenue + total);

        const dayKey = String(o.createdAt || "").slice(0, 10) || startDate;
        byDay[dayKey] = byDay[dayKey] || { date: dayKey, orders: 0, revenue: 0 };
        byDay[dayKey].orders += 1;
        byDay[dayKey].revenue = round2(byDay[dayKey].revenue + total);
    }

    const finMatch = buildScope(context, { includeFiscalYear: true });
    const finTxns = await FinanceTxModel.find({
        ...finMatch,
        transactiondate: { $gte: startDate },
    })
        .select("type categoryname amount transactiondate")
        .lean();

    let totalExpenses = 0;
    let extraIncome = 0;
    const expenseByCategory = {};
    for (const tx of finTxns) {
        const amt = Number(tx.amount) || 0;
        if (tx.type === "expense") {
            totalExpenses += amt;
            const cat = tx.categoryname || "General";
            expenseByCategory[cat] = round2((expenseByCategory[cat] || 0) + amt);
        } else {
            extraIncome += amt;
        }
    }

    const avgOrderValue = activeOrdersCount > 0 ? round2(netRevenue / activeOrdersCount) : 0;
    const discountPct = grossSales > 0 ? round2((totalDiscount / grossSales) * 100) : 0;

    return {
        periodDays: days,
        activeOrdersCount,
        cancelledOrdersCount,
        grossSubtotal: round2(grossSales),
        netRevenueAfterRefunds: round2(netRevenue),
        totalTaxCollected: round2(totalTax),
        totalDiscounts: round2(totalDiscount),
        discountPct,
        totalRefunds: round2(totalRefunds),
        averageOrderValue: avgOrderValue,
        recordedExpenses: round2(totalExpenses),
        otherIncome: round2(extraIncome),
        estimatedOperatingNet: round2(netRevenue + extraIncome - totalExpenses),
        expenseByCategory,
        byOrderType,
        byPaymentMethod,
        recentDailyTrend: Object.values(byDay)
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(-7),
    };
};

/**
 * Tool 2: Menu Engineering Matrix (Volume, Recipe Cost, Margin & Item Popularity).
 */
const tool_get_menu_engineering_matrix = async (ownerDb, context, args = {}) => {
    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const ItemModel = getModel(ownerDb, "Item", ItemSchema);
    const RecipeModel = getModel(ownerDb, "Recipe", RecipeSchema);
    const IngredientModel = getModel(ownerDb, "Ingredient", IngredientSchema);

    const { days, startIso } = parseIsoRange(args?.days ?? context?.days ?? 30);
    const numBranch = Number(context?.branchId || 0);

    const [orders, items, recipes, ingredients] = await Promise.all([
        OrderModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdAt: { $gte: startIso },
            orderstatus: { $ne: "Cancelled" },
        })
            .select("branchid kotDetails")
            .lean(),
        ItemModel.find({ ownerid: Number(context.ownerId), status: true })
            .select("itemid itemname itemcategoryname itemtype preparationtime branches")
            .lean(),
        RecipeModel.find({ ownerid: Number(context.ownerId), status: true })
            .select("itemid ingredients")
            .lean(),
        IngredientModel.find({ ownerid: Number(context.ownerId), status: true })
            .select("ingredientid branchstocks")
            .lean(),
    ]);

    const ingCostMap = new Map();
    for (const ing of ingredients) {
        const stocks = Array.isArray(ing.branchstocks) ? ing.branchstocks : [];
        const matched =
            numBranch > 0
                ? stocks.find((b) => Number(b.branchid) === numBranch)
                : stocks[0];
        const fallbackAvg =
            stocks.length > 0
                ? stocks.reduce((s, b) => s + (Number(b.costperbaseunit) || 0), 0) / stocks.length
                : 0;
        ingCostMap.set(Number(ing.ingredientid), Number(matched?.costperbaseunit ?? fallbackAvg) || 0);
    }

    const recipeCostMap = new Map();
    for (const r of recipes) {
        const rIngs = Array.isArray(r.ingredients) ? r.ingredients : [];
        const cost = rIngs.reduce((sum, ri) => {
            const unitCost = ingCostMap.get(Number(ri.ingredientid)) || 0;
            return sum + unitCost * (Number(ri.quantity) || 0);
        }, 0);
        recipeCostMap.set(Number(r.itemid), round2(cost));
    }

    const salesMap = new Map();
    for (const o of orders) {
        for (const line of extractActiveOrderLines(o)) {
            if (!line.itemid) continue;
            const prev = salesMap.get(line.itemid) || { qty: 0, revenue: 0, itemname: line.itemname };
            prev.qty += line.qty;
            prev.revenue = round2(prev.revenue + line.revenue);
            salesMap.set(line.itemid, prev);
        }
    }

    const analyzed = items.map((item) => {
        const branches = Array.isArray(item.branches) ? item.branches : [];
        const br = numBranch > 0 ? branches.find((b) => Number(b.branchid) === numBranch) : branches[0];
        const menuPrice = Number(br?.price) || 0;
        const unitCost = recipeCostMap.get(Number(item.itemid)) || 0;
        const sales = salesMap.get(Number(item.itemid)) || { qty: 0, revenue: 0 };
        const grossProfitPerUnit = round2(menuPrice - unitCost);
        const marginPct = menuPrice > 0 ? round2((grossProfitPerUnit / menuPrice) * 100) : 0;

        return {
            itemid: Number(item.itemid),
            itemname: item.itemname,
            category: item.itemcategoryname || "",
            itemtype: item.itemtype || "Veg",
            menuPrice: round2(menuPrice),
            recipeCost: round2(unitCost),
            marginPct,
            unitsSold: sales.qty,
            revenue: sales.revenue,
            totalProfitEst: round2(sales.qty * grossProfitPerUnit),
        };
    });

    const soldItems = analyzed.filter((i) => i.unitsSold > 0);
    const avgUnits =
        soldItems.length > 0 ? soldItems.reduce((s, i) => s + i.unitsSold, 0) / soldItems.length : 0;
    const avgMargin =
        soldItems.length > 0 ? soldItems.reduce((s, i) => s + i.marginPct, 0) / soldItems.length : 0;

    const topSellers = [...analyzed].sort((a, b) => b.unitsSold - a.unitsSold).slice(0, 8);
    const lowMarginRisks = analyzed
        .filter((i) => i.unitsSold >= Math.max(2, avgUnits * 0.5) && i.recipeCost > 0 && i.marginPct < 45)
        .sort((a, b) => a.marginPct - b.marginPct)
        .slice(0, 6);
    const slowMovers = analyzed
        .filter((i) => i.unitsSold <= 2)
        .sort((a, b) => a.unitsSold - b.unitsSold)
        .slice(0, 6);

    return {
        periodDays: days,
        activeMenuItemsCount: items.length,
        avgUnitsSold: round2(avgUnits),
        avgMarginPct: round2(avgMargin),
        topSellers,
        lowMarginRisks,
        slowMovers,
    };
};

/**
 * Tool 3: Inventory Stock Alerts, Adjustments (Wastage/Expired/Damage) & Ledger Variance.
 */
const tool_get_inventory_variance_and_wastage = async (ownerDb, context, args = {}) => {
    const IngredientModel = getModel(ownerDb, "Ingredient", IngredientSchema);
    const StockAdjustmentModel = getModel(ownerDb, "StockAdjustment", StockAdjustmentSchema);
    const StockLedgerModel = getModel(ownerDb, "StockLedger", StockLedgerSchema);

    const { days, startIso } = parseIsoRange(args?.days ?? context?.days ?? 30);
    const numBranch = Number(context?.branchId || 0);

    const [ingredients, adjustments, ledgers] = await Promise.all([
        IngredientModel.find({ ownerid: Number(context.ownerId), status: true })
            .select("ingredientid ingredientname baseunit branchstocks")
            .lean(),
        StockAdjustmentModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdAt: { $gte: startIso },
        })
            .select("branchid branchname ingredientid ingredientname adjustmenttype quantity baseunit reason createdAt")
            .lean(),
        StockLedgerModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdat: { $gte: startIso },
            transactiontype: { $in: ["KOT_DEDUCTION", "WASTAGE", "PURCHASE"] },
        })
            .select("ingredientid ingredientname transactiontype quantitychange baseunit")
            .lean(),
    ]);

    const lowStockItems = [];
    for (const ing of ingredients) {
        const stocks = Array.isArray(ing.branchstocks) ? ing.branchstocks : [];
        for (const st of stocks) {
            if (numBranch > 0 && Number(st.branchid) !== numBranch) continue;
            const current = Number(st.currentstock) || 0;
            const threshold = Number(st.lowstockthreshold) || 0;
            if (current <= threshold) {
                lowStockItems.push({
                    ingredientid: Number(ing.ingredientid),
                    ingredientname: ing.ingredientname,
                    branchid: Number(st.branchid),
                    branchname: st.branchname || "",
                    currentstock: round2(current),
                    lowstockthreshold: round2(threshold),
                    baseunit: ing.baseunit || "",
                    costperbaseunit: round2(st.costperbaseunit || 0),
                });
            }
        }
    }

    const wastageByType = {};
    const wastageByIngredient = {};
    for (const adj of adjustments) {
        const type = adj.adjustmenttype || "WASTAGE";
        const qty = Math.abs(Number(adj.quantity) || 0);
        wastageByType[type] = round2((wastageByType[type] || 0) + qty);
        if (["WASTAGE", "EXPIRED", "DAMAGE", "COUNT_CORRECTION_SUB"].includes(type)) {
            const key = `${adj.ingredientid}:${adj.ingredientname}`;
            wastageByIngredient[key] = wastageByIngredient[key] || {
                ingredientid: Number(adj.ingredientid),
                ingredientname: adj.ingredientname,
                totalQtyLost: 0,
                baseunit: adj.baseunit || "",
            };
            wastageByIngredient[key].totalQtyLost = round2(wastageByIngredient[key].totalQtyLost + qty);
        }
    }

    const topConsumedIngredients = {};
    for (const row of ledgers) {
        if (row.transactiontype !== "KOT_DEDUCTION") continue;
        const used = Math.abs(Number(row.quantitychange) || 0);
        const key = Number(row.ingredientid);
        topConsumedIngredients[key] = topConsumedIngredients[key] || {
            ingredientid: key,
            ingredientname: row.ingredientname,
            totalUsed: 0,
            baseunit: row.baseunit || "",
        };
        topConsumedIngredients[key].totalUsed = round2(topConsumedIngredients[key].totalUsed + used);
    }

    return {
        periodDays: days,
        lowStockCount: lowStockItems.length,
        lowStockItems: lowStockItems.sort((a, b) => a.currentstock - b.currentstock).slice(0, 12),
        adjustmentTotalsByType: wastageByType,
        topWastedOrLostIngredients: Object.values(wastageByIngredient)
            .sort((a, b) => b.totalQtyLost - a.totalQtyLost)
            .slice(0, 8),
        topConsumedIngredients: Object.values(topConsumedIngredients)
            .sort((a, b) => b.totalUsed - a.totalUsed)
            .slice(0, 8),
    };
};

/**
 * Tool 4: Kitchen KOT Speed, Reservations & Register Shift Cash Discrepancies.
 */
const tool_get_kitchen_and_table_ops = async (ownerDb, context, args = {}) => {
    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const ShiftModel = getModel(ownerDb, "PosRegisterShift", PosRegisterShiftSchema);
    const ReservationModel = getModel(ownerDb, "TableReservation", TableReservationSchema);

    const { days, startIso, startDate } = parseIsoRange(args?.days ?? context?.days ?? 14);
    const baseScope = buildScope(context, { includeFiscalYear: false });

    const [orders, shifts, reservations] = await Promise.all([
        OrderModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdAt: { $gte: startIso },
            orderstatus: { $ne: "Cancelled" },
        })
            .select("kotDetails ordertype")
            .lean(),
        ShiftModel.find({
            ...baseScope,
            openedAt: { $gte: startIso },
        })
            .select("branchid posstationname status expectedCash actualCountedCash discrepancy closedByEmployeeName openedAt closedAt")
            .lean(),
        ReservationModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            reservationdate: { $gte: startDate },
        })
            .select("status guest reservationdate")
            .lean(),
    ]);

    const stationPrep = {};
    for (const o of orders) {
        for (const kot of o.kotDetails || []) {
            if (String(kot.kotStatus || "").toLowerCase() === "cancelled") continue;
            const startTs = Date.parse(kot.kotGeneratedAt);
            const logs = Array.isArray(kot.kotstatusLogs) ? kot.kotstatusLogs : [];
            const readyLog = logs.find((l) =>
                ["ready to serve", "ready", "completed"].includes(String(l.newkotStatus || "").toLowerCase())
            );
            const endTs = readyLog ? Date.parse(readyLog.updatedAt) : NaN;
            if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || endTs < startTs) continue;
            const mins = (endTs - startTs) / 60000;
            if (mins > 240) continue;
            const stName = kot.kotStationName || "Main Kitchen";
            stationPrep[stName] = stationPrep[stName] || { station: stName, count: 0, totalMins: 0 };
            stationPrep[stName].count += 1;
            stationPrep[stName].totalMins += mins;
        }
    }

    const kitchenStationAvgMins = Object.values(stationPrep).map((s) => ({
        station: s.station,
        kotsMeasured: s.count,
        avgPrepMinutes: s.count > 0 ? round2(s.totalMins / s.count) : 0,
    }));

    const negativeShifts = shifts
        .filter((s) => Number(s.discrepancy) < -0.01)
        .map((s) => ({
            posstationname: s.posstationname,
            discrepancy: round2(s.discrepancy),
            expectedCash: round2(s.expectedCash),
            actualCountedCash: round2(s.actualCountedCash),
            closedByEmployeeName: s.closedByEmployeeName || "",
            closedAt: s.closedAt || s.openedAt,
        }))
        .slice(0, 8);

    const reservationStats = { total: reservations.length, noShow: 0, cancelled: 0, completed: 0, totalGuests: 0 };
    for (const r of reservations) {
        const st = String(r.status || "").toLowerCase();
        reservationStats.totalGuests += Number(r.guest) || 0;
        if (st.includes("no")) reservationStats.noShow += 1;
        else if (st.includes("cancel")) reservationStats.cancelled += 1;
        else if (st.includes("complet") || st.includes("seat")) reservationStats.completed += 1;
    }

    return {
        periodDays: days,
        kitchenStationAvgMins,
        registerShiftsChecked: shifts.length,
        negativeCashDiscrepancyShifts: negativeShifts,
        reservationStats,
    };
};

/**
 * Tool 5: Staff Voids, High Discounts & Attendance / Overtime Audit.
 */
const tool_get_staff_and_void_audit = async (ownerDb, context, args = {}) => {
    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const AttendanceModel = getModel(ownerDb, "EmployeeAttendance", EmployeeAttendanceSchema);

    const { days, startIso, startDate } = parseIsoRange(args?.days ?? context?.days ?? 30);
    const [orders, attendanceRows] = await Promise.all([
        OrderModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdAt: { $gte: startIso },
        })
            .select(
                "orderno orderstatus subtotalprice discountAmount totalDiscountAmount refundAmount createdByEmployeeId createdByEmployeeName cancelledby"
            )
            .lean(),
        AttendanceModel.find({
            ...buildScope(context, { includeFiscalYear: false }),
            attendanceDate: { $gte: startDate },
        })
            .select("employeeid employeeName roleName status lateMinutes overtimeMinutes")
            .lean(),
    ]);

    const staffMap = {};
    for (const o of orders) {
        const empName = o.createdByEmployeeName || o.cancelledby || "POS / Direct";
        staffMap[empName] = staffMap[empName] || {
            staffName: empName,
            ordersHandled: 0,
            cancelledOrders: 0,
            refundedAmount: 0,
            totalDiscountGiven: 0,
        };
        staffMap[empName].ordersHandled += 1;
        if (String(o.orderstatus || "").toLowerCase() === "cancelled") {
            staffMap[empName].cancelledOrders += 1;
        }
        staffMap[empName].refundedAmount = round2(staffMap[empName].refundedAmount + (Number(o.refundAmount) || 0));
        staffMap[empName].totalDiscountGiven = round2(
            staffMap[empName].totalDiscountGiven + (Number(o.totalDiscountAmount ?? o.discountAmount) || 0)
        );
    }

    let lateCount = 0;
    let totalOvertimeMinutes = 0;
    for (const att of attendanceRows) {
        if ((Number(att.lateMinutes) || 0) > 0) lateCount += 1;
        totalOvertimeMinutes += Number(att.overtimeMinutes) || 0;
    }

    return {
        periodDays: days,
        staffOrderAudit: Object.values(staffMap)
            .sort((a, b) => b.cancelledOrders + b.refundedAmount - (a.cancelledOrders + a.refundedAmount))
            .slice(0, 10),
        attendanceLogsChecked: attendanceRows.length,
        lateClockIns: lateCount,
        totalOvertimeHours: round2(totalOvertimeMinutes / 60),
    };
};

/**
 * Tool 6: Review Sentiment & Repeat Customer Pulse (Strictly No PII).
 */
const tool_get_review_and_crm_pulse = async (ownerDb, context, args = {}) => {
    const ReviewModel = getModel(ownerDb, "Review", ReviewSchema);
    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const CustomerModel = getModel(ownerDb, "OwnerCustomer", OwnerCustomerSchema);

    const { days, startIso } = parseIsoRange(args?.days ?? context?.days ?? 30);
    const [reviews, customerOrderCounts, totalCustomers] = await Promise.all([
        ReviewModel.find({
            ...buildScope(context, { includeFiscalYear: true }),
            createdAt: { $gte: startIso },
        })
            .select("rating review branchname createdAt")
            .sort({ createdAt: -1 })
            .limit(20)
            .lean(),
        OrderModel.aggregate([
            {
                $match: {
                    ...buildScope(context, { includeFiscalYear: true }),
                    customerid: { $gt: 0 },
                    orderstatus: { $ne: "Cancelled" },
                },
            },
            { $group: { _id: "$customerid", orderCount: { $sum: 1 }, totalSpent: { $sum: "$totalprice" } } },
        ]),
        CustomerModel.countDocuments({}),
    ]);

    const ratingCount = reviews.length;
    const avgRating =
        ratingCount > 0 ? round2(reviews.reduce((s, r) => s + (Number(r.rating) || 0), 0) / ratingCount) : 0;
    const repeatCustomers = customerOrderCounts.filter((c) => c.orderCount >= 2).length;
    const vipCustomers = customerOrderCounts.filter((c) => c.orderCount >= 5).length;

    return {
        periodDays: days,
        totalRegisteredCustomers: totalCustomers,
        activeOrderingCustomers: customerOrderCounts.length,
        repeatCustomers,
        vipCustomers5PlusOrders: vipCustomers,
        recentReviewsCount: ratingCount,
        averageRating: avgRating,
        recentReviewComments: reviews.slice(0, 8).map((r) => ({
            rating: Number(r.rating) || 0,
            comment: String(r.review || "").slice(0, 220),
            branchname: r.branchname || "",
        })),
    };
};

const TENANT_TOOL_REGISTRY = {
    tool_get_sales_and_pnl_summary: {
        description: "Get net revenue, gross sales, AOV, tax, discounts, refunds, order-type split, and P&L expenses.",
        fn: tool_get_sales_and_pnl_summary,
    },
    tool_get_menu_engineering_matrix: {
        description: "Get top selling dishes, recipe food cost, margin %, low-margin risks, and slow movers.",
        fn: tool_get_menu_engineering_matrix,
    },
    tool_get_inventory_variance_and_wastage: {
        description: "Get low-stock ingredients, wastage/expired/damaged stock adjustments, and top consumed ingredients.",
        fn: tool_get_inventory_variance_and_wastage,
    },
    tool_get_kitchen_and_table_ops: {
        description: "Get KOT preparation speed by kitchen station, register shift cash discrepancies, and reservation no-shows.",
        fn: tool_get_kitchen_and_table_ops,
    },
    tool_get_staff_and_void_audit: {
        description: "Get voided orders, refunds, discounts by staff member, plus employee late punches and overtime hours.",
        fn: tool_get_staff_and_void_audit,
    },
    tool_get_review_and_crm_pulse: {
        description: "Get customer rating averages, sanitized review comments, and repeat/VIP customer counts.",
        fn: tool_get_review_and_crm_pulse,
    },
};

const selectRelevantToolsForPrompt = (question = "") => {
    const q = String(question || "").toLowerCase();
    const chosen = new Set();

    if (/sale|revenue|pnl|profit|loss|expense|discount|refund|aov|tax|cash|today|yesterday|week|month/.test(q)) {
        chosen.add("tool_get_sales_and_pnl_summary");
    }
    if (/menu|dish|item|margin|cost|price|top|best|worst|sell|popular|slow|recipe/.test(q)) {
        chosen.add("tool_get_menu_engineering_matrix");
    }
    if (/stock|inventory|reorder|ingredient|waste|wastage|expire|damage|shortage|purchase|low/.test(q)) {
        chosen.add("tool_get_inventory_variance_and_wastage");
    }
    if (/kitchen|kot|delay|prep|speed|wait|station|table|reservation|no.?show|shift|drawer|register/.test(q)) {
        chosen.add("tool_get_kitchen_and_table_ops");
    }
    if (/staff|employee|waiter|cashier|void|cancel|fraud|overtime|late|attendance|shift/.test(q)) {
        chosen.add("tool_get_staff_and_void_audit");
    }
    if (/review|rating|feedback|customer|vip|repeat|loyal|complaint|sentiment/.test(q)) {
        chosen.add("tool_get_review_and_crm_pulse");
    }

    if (chosen.size === 0) {
        chosen.add("tool_get_sales_and_pnl_summary");
        chosen.add("tool_get_inventory_variance_and_wastage");
        chosen.add("tool_get_menu_engineering_matrix");
    }

    return Array.from(chosen);
};

const executeTenantTool = async (toolName, ownerDb, context, args = {}) => {
    const entry = TENANT_TOOL_REGISTRY[toolName];
    if (!entry) {
        throw new Error(`Unsupported tenant AI tool: ${toolName}`);
    }
    return entry.fn(ownerDb, context, args);
};

module.exports = {
    selectRelevantToolsForPrompt,
    executeTenantTool,
    tool_get_sales_and_pnl_summary,
    tool_get_menu_engineering_matrix,
    tool_get_inventory_variance_and_wastage,
    tool_get_kitchen_and_table_ops,
    tool_get_staff_and_void_audit,
    tool_get_review_and_crm_pulse,
};
