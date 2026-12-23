"use strict";

const OrderSchema = require("../../models/Owner/Home/Order-model");
const PosRegisterShiftSchema = require("../../models/Owner/Home/posregistershift-model");
const ItemSchema = require("../../models/Owner/Menu/item-model");
const RecipeSchema = require("../../models/Owner/Inventory/recipe-model");
const IngredientSchema = require("../../models/Owner/Inventory/ingredient-model");
const StockAdjustmentSchema = require("../../models/Owner/Inventory/stockadjustment-model");
const BranchSchema = require("../../models/Owner/Main/branch-model");
const AiInsightSchema = require("../../models/Owner/System/ai-insight-model");
const AiItemPairingSchema = require("../../models/Owner/System/ai-item-pairing-model");
const { getNextSequence } = require("../atomicCounterHelper");

const getModel = (db, name, schema, collectionName = null) => {
    if (db?.models?.[name]) return db.models[name];
    return collectionName ? db.model(name, schema, collectionName) : db.model(name, schema);
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const getWeekdayOfIso = (iso) => {
    const dt = new Date(iso);
    return Number.isNaN(dt.getTime()) ? null : dt.getUTCDay();
};

const extractActiveKotItems = (order) => {
    const out = [];
    for (const kot of order?.kotDetails || []) {
        if (String(kot?.kotStatus || "").toLowerCase() === "cancelled") continue;
        for (const item of kot?.kotItems || []) {
            if (String(item?.itemStatus || "").toLowerCase() === "cancelled") continue;
            const qty = Math.max(0, Number(item?.qty) || 0);
            if (qty <= 0 || !item?.itemid) continue;
            out.push({
                itemid: Number(item.itemid),
                itemname: String(item.itemname || "Item"),
                qty,
                price: Number(item.price) || 0,
                addons: Array.isArray(item.addons) ? item.addons : [],
            });
        }
    }
    return out;
};

/**
 * Generates next-7-day demand forecast, BOM ingredient reorder suggestions, anomaly alerts,
 * menu optimization recommendations, staffing peaks, and POS/KDS item co-occurrence pairings
 * for a single branch inside an Owner DB.
 */
const computeBranchInsightsAndPairings = async (
    ownerDb,
    { ownerId, branch, fiscalYearId = null, now = new Date() }
) => {
    const numOwner = Number(ownerId);
    const branchId = Number(branch?.branchid);
    const branchName = String(branch?.branchname || `Branch #${branchId}`);
    if (!Number.isFinite(branchId) || branchId <= 0) {
        return { insights: [], pairings: [], summary: { skipped: true } };
    }

    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const ShiftModel = getModel(ownerDb, "PosRegisterShift", PosRegisterShiftSchema);
    const ItemModel = getModel(ownerDb, "Item", ItemSchema);
    const RecipeModel = getModel(ownerDb, "Recipe", RecipeSchema);
    const IngredientModel = getModel(ownerDb, "Ingredient", IngredientSchema);
    const StockAdjustmentModel = getModel(ownerDb, "StockAdjustment", StockAdjustmentSchema);
    const AiItemPairingModel = getModel(ownerDb, "AiItemPairing", AiItemPairingSchema);

    const nowMs = now.getTime();
    const days56AgoIso = new Date(nowMs - 56 * 86400000).toISOString();
    const days30AgoIso = new Date(nowMs - 30 * 86400000).toISOString();
    const days14AgoMs = nowMs - 14 * 86400000;
    const yesterdayIso = new Date(nowMs - 24 * 3600000).toISOString();
    const todayDateStr = now.toISOString().slice(0, 10);
    const expiresIso = new Date(nowMs + 7 * 86400000).toISOString();

    const baseScope = { ownerid: numOwner, branchid: branchId };
    if (Number.isFinite(Number(fiscalYearId)) && Number(fiscalYearId) > 0) {
        baseScope.fiscalyearid = Number(fiscalYearId);
    }

    const [orders56d, items, recipes, ingredients, adjustments30d, shifts14d] = await Promise.all([
        OrderModel.find({
            ...baseScope,
            createdAt: { $gte: days56AgoIso },
        })
            .select("orderno orderstatus subtotalprice discountAmount totalDiscountAmount totalprice refundAmount kotDetails createdAt")
            .lean(),
        ItemModel.find({ ownerid: numOwner, status: true })
            .select("itemid itemname preparationtime branches")
            .lean(),
        RecipeModel.find({ ownerid: numOwner, status: true })
            .select("itemid itemname ingredients addonrecipes")
            .lean(),
        IngredientModel.find({ ownerid: numOwner, status: true })
            .select("ingredientid ingredientname baseunit branchstocks")
            .lean(),
        StockAdjustmentModel.find({
            ...baseScope,
            createdAt: { $gte: days30AgoIso },
        })
            .select("ingredientid ingredientname adjustmenttype quantity baseunit createdAt")
            .lean(),
        ShiftModel.find({
            ownerid: numOwner,
            branchid: branchId,
            openedAt: { $gte: new Date(days14AgoMs).toISOString() },
        })
            .select("posstationname discrepancy status closedByEmployeeName openedAt closedAt")
            .lean(),
    ]);

    const itemMetaMap = new Map();
    for (const item of items) {
        const br = (item.branches || []).find((b) => Number(b.branchid) === branchId);
        if (!br) continue;
        itemMetaMap.set(Number(item.itemid), {
            itemid: Number(item.itemid),
            itemname: item.itemname,
            price: Number(br.price) || 0,
            preparationtime: Math.max(1, Number(item.preparationtime) || 15),
        });
    }

    const recipeByItem = new Map();
    for (const r of recipes) {
        recipeByItem.set(Number(r.itemid), r);
    }

    // -------------------------------------------------------------------------
    // 1. Weighted 8-Week Demand, BOM Explosion, Pairings, Prep Times & Staffing
    // -------------------------------------------------------------------------
    const itemWeekdayWeighted = new Map(); // itemid -> Float64[7]
    const itemTotals30d = new Map();
    const hourDayHistogram = Array.from({ length: 7 }, () => new Array(24).fill(0));

    // Co-occurrence & prep tracking
    const itemOrderPresenceCount = new Map();
    const pairCoOccurrenceCount = new Map(); // "idA|idB" -> count
    const itemPrepDurations = new Map(); // itemid -> number[]
    let activeOrderCount56d = 0;

    // Anomaly counters
    let recent24hOrders = 0;
    let recent24hCancelled = 0;
    let recent24hRefunds = 0;
    let prior29dCancelled = 0;
    let prior29dRefunds = 0;

    let kotMeasuredCount14d = 0;
    let kotDelayedCount14d = 0;
    let kotTotalPrep14d = 0;

    const days30AgoMs = nowMs - 30 * 86400000;
    const yesterdayMs = nowMs - 24 * 3600000;

    for (const o of orders56d) {
        const createdTs = Date.parse(o.createdAt);
        const weekday = getWeekdayOfIso(o.createdAt);
        const isCancelled = String(o.orderstatus || "").toLowerCase() === "cancelled";

        if (Number.isFinite(createdTs) && createdTs >= days30AgoMs) {
            if (createdTs >= yesterdayMs) {
                recent24hOrders += 1;
                if (isCancelled) recent24hCancelled += 1;
                recent24hRefunds += Number(o.refundAmount) || 0;
            } else {
                if (isCancelled) prior29dCancelled += 1;
                prior29dRefunds += Number(o.refundAmount) || 0;
            }
        }

        if (isCancelled) continue;
        activeOrderCount56d += 1;

        if (weekday !== null && Number.isFinite(createdTs)) {
            const hr = new Date(createdTs).getUTCHours();
            hourDayHistogram[weekday][hr] += 1;
        }

        const weight = Number.isFinite(createdTs) && createdTs >= days14AgoMs ? 2 : 1;
        const lines = extractActiveKotItems(o);
        const uniqueOrderItems = new Set();

        for (const line of lines) {
            uniqueOrderItems.add(line.itemid);

            if (weekday !== null) {
                const arr = itemWeekdayWeighted.get(line.itemid) || [0, 0, 0, 0, 0, 0, 0];
                arr[weekday] += line.qty * weight;
                itemWeekdayWeighted.set(line.itemid, arr);
            }

            if (Number.isFinite(createdTs) && createdTs >= days30AgoMs) {
                const prev = itemTotals30d.get(line.itemid) || {
                    qty: 0,
                    revenue: 0,
                    itemname: line.itemname,
                };
                prev.qty += line.qty;
                prev.revenue = round2(prev.revenue + line.qty * line.price);
                itemTotals30d.set(line.itemid, prev);
            }
        }

        const uniqueArr = Array.from(uniqueOrderItems);
        for (const id of uniqueArr) {
            itemOrderPresenceCount.set(id, (itemOrderPresenceCount.get(id) || 0) + 1);
        }
        for (let i = 0; i < uniqueArr.length; i += 1) {
            for (let j = i + 1; j < uniqueArr.length; j += 1) {
                const a = Math.min(uniqueArr[i], uniqueArr[j]);
                const b = Math.max(uniqueArr[i], uniqueArr[j]);
                const key = `${a}|${b}`;
                pairCoOccurrenceCount.set(key, (pairCoOccurrenceCount.get(key) || 0) + 1);
            }
        }

        // Historical KOT prep durations
        for (const kot of o.kotDetails || []) {
            if (String(kot.kotStatus || "").toLowerCase() === "cancelled") continue;
            const startTs = Date.parse(kot.kotGeneratedAt);
            const readyLog = (kot.kotstatusLogs || []).find((l) =>
                ["ready to serve", "ready", "completed"].includes(String(l.newkotStatus || "").toLowerCase())
            );
            const endTs = readyLog ? Date.parse(readyLog.updatedAt) : NaN;
            if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || endTs < startTs) continue;
            const mins = (endTs - startTs) / 60000;
            if (mins > 240) continue;

            if (Number.isFinite(createdTs) && createdTs >= days14AgoMs) {
                kotMeasuredCount14d += 1;
                kotTotalPrep14d += mins;
                const maxStdPrep = Math.max(
                    10,
                    ...(kot.kotItems || []).map((ki) => itemMetaMap.get(Number(ki.itemid))?.preparationtime || 15)
                );
                if (mins > maxStdPrep * 1.4) {
                    kotDelayedCount14d += 1;
                }
            }

            for (const ki of kot.kotItems || []) {
                if (!ki.itemid || String(ki.itemStatus || "").toLowerCase() === "cancelled") continue;
                const list = itemPrepDurations.get(Number(ki.itemid)) || [];
                list.push(mins);
                itemPrepDurations.set(Number(ki.itemid), list);
            }
        }
    }

    // Weighted denominator across 8 weeks: 6 old weeks weight 1 + 2 recent weeks weight 2 = 10
    const WEEK_DENOMINATOR = 10;
    const next3DayWeekdays = [1, 2, 3].map((d) => new Date(nowMs + d * 86400000).getUTCDay());
    const itemForecast7d = [];
    const predictedIngredientNeed3d = new Map(); // ingredientid -> qty
    const predictedIngredientNeed7d = new Map(); // ingredientid -> qty

    for (const [itemid, weekdayArr] of itemWeekdayWeighted.entries()) {
        const meta = itemMetaMap.get(itemid);
        const dailyForecasts = weekdayArr.map((val) => val / WEEK_DENOMINATOR);
        const next7dQty = round2(dailyForecasts.reduce((s, d) => s + d, 0));
        const next3dQty = round2(next3DayWeekdays.reduce((s, wd) => s + dailyForecasts[wd], 0));

        if (next7dQty > 0) {
            itemForecast7d.push({
                itemid,
                itemname: meta?.itemname || itemTotals30d.get(itemid)?.itemname || `Item #${itemid}`,
                predictedNext3Days: next3dQty,
                predictedNext7Days: next7dQty,
            });
        }

        const recipe = recipeByItem.get(itemid);
        if (recipe && Array.isArray(recipe.ingredients)) {
            for (const ri of recipe.ingredients) {
                const ingId = Number(ri.ingredientid);
                const qtyPerItem = Number(ri.quantity) || 0;
                if (!ingId || qtyPerItem <= 0) continue;
                predictedIngredientNeed3d.set(
                    ingId,
                    (predictedIngredientNeed3d.get(ingId) || 0) + next3dQty * qtyPerItem
                );
                predictedIngredientNeed7d.set(
                    ingId,
                    (predictedIngredientNeed7d.get(ingId) || 0) + next7dQty * qtyPerItem
                );
            }
        }
    }

    itemForecast7d.sort((a, b) => b.predictedNext7Days - a.predictedNext7Days);

    const insights = [];

    if (itemForecast7d.length > 0) {
        const totalPredicted7dOrders = round2(
            itemForecast7d.reduce((s, row) => s + row.predictedNext7Days, 0)
        );
        insights.push({
            insightType: "DEMAND_FORECAST",
            severity: "info",
            title: `${branchName}: 7-Day Kitchen Demand Forecast`,
            summary: `Projected ${Math.round(totalPredicted7dOrders)} dish portions across top sellers over the next 7 days (${itemForecast7d
                .slice(0, 3)
                .map((x) => `${x.itemname}: ~${Math.ceil(x.predictedNext7Days)}`)
                .join(", ")}).`,
            metrics: {
                predictedTotalPortions7d: totalPredicted7dOrders,
                topDishes: itemForecast7d.slice(0, 6),
            },
            actionPayload: { branchid: branchId, branchname: branchName, topDishes: itemForecast7d.slice(0, 8) },
            deepLinkRoute: "/Report/ItemWiseReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    // -------------------------------------------------------------------------
    // 2. BOM Reorder Suggestion Insight
    // -------------------------------------------------------------------------
    const reorderSuggestedItems = [];
    const ingCostById = new Map();
    for (const ing of ingredients) {
        const st = (ing.branchstocks || []).find((b) => Number(b.branchid) === branchId);
        if (!st) continue;
        ingCostById.set(Number(ing.ingredientid), Number(st.costperbaseunit) || 0);

        const currentStock = Number(st.currentstock) || 0;
        const threshold = Number(st.lowstockthreshold) || 0;
        const need3d = round2(predictedIngredientNeed3d.get(Number(ing.ingredientid)) || 0);
        const need7d = round2(predictedIngredientNeed7d.get(Number(ing.ingredientid)) || 0);
        const dailyBurn = need7d > 0 ? need7d / 7 : 0;
        const daysOfCover = dailyBurn > 0 ? round2(currentStock / dailyBurn) : null;

        const isAtRisk =
            currentStock <= threshold || (need3d > 0 && currentStock < need3d * 1.15);

        if (isAtRisk) {
            const targetStock = Math.max(threshold * 2, need7d * 1.25);
            const recommendedOrderQty = Math.max(1, round2(Math.max(0, targetStock - currentStock)));
            reorderSuggestedItems.push({
                ingredientid: Number(ing.ingredientid),
                ingredientname: ing.ingredientname,
                baseunit: ing.baseunit || "",
                currentstock: round2(currentStock),
                lowstockthreshold: round2(threshold),
                predictedNeed3d: need3d,
                predictedNeed7d: need7d,
                daysOfCover,
                recommendedOrderQty,
                estimatedUnitCost: round2(st.costperbaseunit || 0),
                estimatedTotalCost: round2(recommendedOrderQty * (Number(st.costperbaseunit) || 0)),
            });
        }
    }

    if (reorderSuggestedItems.length > 0) {
        reorderSuggestedItems.sort((a, b) => (a.daysOfCover ?? 0) - (b.daysOfCover ?? 0));
        const topList = reorderSuggestedItems.slice(0, 15);
        const urgentCount = topList.filter((x) => x.currentstock <= 0 || (x.daysOfCover !== null && x.daysOfCover <= 1.5)).length;
        insights.push({
            insightType: "REORDER_SUGGESTION",
            severity: urgentCount > 0 ? "critical" : "warning",
            title: `${branchName}: ${reorderSuggestedItems.length} Ingredient(s) Need Restocking`,
            summary: `Based on current stock and next 7-day recipe demand: prioritize ${topList
                .slice(0, 3)
                .map((x) => `${x.ingredientname} (left: ${x.currentstock} ${x.baseunit}, order: ${x.recommendedOrderQty} ${x.baseunit})`)
                .join("; ")}.`,
            metrics: {
                atRiskCount: reorderSuggestedItems.length,
                urgentCount,
                estimatedPoTotal: round2(topList.reduce((s, r) => s + r.estimatedTotalCost, 0)),
            },
            actionPayload: {
                branchid: branchId,
                branchname: branchName,
                suggestedItems: topList,
            },
            deepLinkRoute: "/Inventory/AddPurchase",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    // -------------------------------------------------------------------------
    // 3. Operational Anomaly Detection
    // -------------------------------------------------------------------------
    const avgDailyCancelled = prior29dCancelled / 29;
    if (recent24hCancelled >= 3 && (avgDailyCancelled === 0 || recent24hCancelled > avgDailyCancelled * 2)) {
        insights.push({
            insightType: "ANOMALY_ALERT",
            severity: "warning",
            title: `${branchName}: Spike in Cancelled Orders (${recent24hCancelled} in 24h)`,
            summary: `Recent 24h cancellations (${recent24hCancelled}) exceeded the 29-day daily baseline (${round2(avgDailyCancelled)}/day). Review order cancellation logs and manager void reasons.`,
            metrics: { recent24hCancelled, baselinePerDay: round2(avgDailyCancelled), recent24hOrders },
            actionPayload: { branchid: branchId, recent24hCancelled },
            deepLinkRoute: "/Report/OrderCancellationReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    const avgDailyRefunds = prior29dRefunds / 29;
    if (recent24hRefunds > 0 && (avgDailyRefunds > 0 ? recent24hRefunds > avgDailyRefunds * 2 : recent24hRefunds >= 500)) {
        insights.push({
            insightType: "ANOMALY_ALERT",
            severity: "critical",
            title: `${branchName}: Elevated Refund Activity Last 24h`,
            summary: `24-hour refunds (${round2(recent24hRefunds)}) are more than double the trailing daily average (${round2(avgDailyRefunds)}).`,
            metrics: { recent24hRefunds: round2(recent24hRefunds), avgDailyRefunds: round2(avgDailyRefunds) },
            actionPayload: { branchid: branchId, recent24hRefunds: round2(recent24hRefunds) },
            deepLinkRoute: "/Report/DayCloseReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    const negativeShifts = shifts14d.filter((s) => Number(s.discrepancy) < -1);
    if (negativeShifts.length >= 2) {
        const totalShortfall = round2(negativeShifts.reduce((s, sh) => s + Number(sh.discrepancy || 0), 0));
        insights.push({
            insightType: "ANOMALY_ALERT",
            severity: "critical",
            title: `${branchName}: Repeated Cash Register Shortages (${negativeShifts.length} shifts)`,
            summary: `${negativeShifts.length} recent POS register shifts closed short (total ${totalShortfall}) across last 14 days.`,
            metrics: { negativeShiftCount: negativeShifts.length, totalShortfall },
            actionPayload: {
                branchid: branchId,
                shifts: negativeShifts.slice(0, 5).map((s) => ({
                    posstationname: s.posstationname,
                    discrepancy: round2(s.discrepancy),
                    closedByEmployeeName: s.closedByEmployeeName || "",
                })),
            },
            deepLinkRoute: "/Report/DayCloseReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    let recent24hWastage = 0;
    let prior29dWastage = 0;
    for (const adj of adjustments30d) {
        if (!["WASTAGE", "EXPIRED", "DAMAGE"].includes(adj.adjustmenttype)) continue;
        const q = Math.abs(Number(adj.quantity) || 0);
        if (String(adj.createdAt || "") >= yesterdayIso) recent24hWastage += q;
        else prior29dWastage += q;
    }
    const baselineDailyWastage = prior29dWastage / 29;
    if (recent24hWastage > 0 && baselineDailyWastage > 0 && recent24hWastage > baselineDailyWastage * 1.8) {
        insights.push({
            insightType: "ANOMALY_ALERT",
            severity: "warning",
            title: `${branchName}: Wastage Spike Detected`,
            summary: `Logged wastage/spoilage (${round2(recent24hWastage)} units) in the last 24h is ${round2(
                recent24hWastage / baselineDailyWastage
            )}x above the 30-day daily average.`,
            metrics: { recent24hWastage: round2(recent24hWastage), baselineDailyWastage: round2(baselineDailyWastage) },
            actionPayload: { branchid: branchId },
            deepLinkRoute: "/Report/WastageReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    if (kotMeasuredCount14d >= 10 && kotDelayedCount14d / kotMeasuredCount14d > 0.35) {
        insights.push({
            insightType: "ANOMALY_ALERT",
            severity: "warning",
            title: `${branchName}: Kitchen Ticket Delays Above Target`,
            summary: `${kotDelayedCount14d} of ${kotMeasuredCount14d} measured KOTs exceeded target prep time by >40% (avg ${round2(
                kotTotalPrep14d / kotMeasuredCount14d
            )} min).`,
            metrics: {
                delayedCount: kotDelayedCount14d,
                measuredCount: kotMeasuredCount14d,
                avgPrepMins: round2(kotTotalPrep14d / kotMeasuredCount14d),
            },
            actionPayload: { branchid: branchId },
            deepLinkRoute: "/Report/KitchenSpeedReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    // -------------------------------------------------------------------------
    // 4. Menu Margin Optimization & Peak Staffing Hint
    // -------------------------------------------------------------------------
    const lowMarginPopular = [];
    for (const [itemid, totals] of itemTotals30d.entries()) {
        if (totals.qty < 5) continue;
        const meta = itemMetaMap.get(itemid);
        const recipe = recipeByItem.get(itemid);
        if (!meta || !recipe || meta.price <= 0) continue;
        const bomCost = (recipe.ingredients || []).reduce(
            (s, ri) => s + (ingCostById.get(Number(ri.ingredientid)) || 0) * (Number(ri.quantity) || 0),
            0
        );
        if (bomCost <= 0) continue;
        const marginPct = ((meta.price - bomCost) / meta.price) * 100;
        if (marginPct < 45) {
            lowMarginPopular.push({
                itemid,
                itemname: meta.itemname,
                price: round2(meta.price),
                bomCost: round2(bomCost),
                marginPct: round2(marginPct),
                unitsSold30d: totals.qty,
            });
        }
    }
    if (lowMarginPopular.length > 0) {
        lowMarginPopular.sort((a, b) => b.unitsSold30d - a.unitsSold30d);
        insights.push({
            insightType: "MENU_OPTIMIZATION",
            severity: "opportunity",
            title: `${branchName}: ${lowMarginPopular.length} Popular Dish(es) Have Tight Margins`,
            summary: `High-volume items with <45% gross margin (${lowMarginPopular
                .slice(0, 3)
                .map((x) => `${x.itemname}: ${x.marginPct}%`)
                .join(", ")}). Consider portion review or slight price adjustment.`,
            metrics: { itemsFlagged: lowMarginPopular.length },
            actionPayload: { branchid: branchId, dishes: lowMarginPopular.slice(0, 6) },
            deepLinkRoute: "/Report/MenuEngineeringReport",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let peakSlot = { day: "Fri", hour: 19, orders: 0 };
    const dailyPeaks = hourDayHistogram.map((hrs, dayIdx) => {
        let maxHr = 0;
        let maxOrders = 0;
        let totalDay = 0;
        for (let h = 0; h < 24; h += 1) {
            totalDay += hrs[h];
            if (hrs[h] > maxOrders) {
                maxOrders = hrs[h];
                maxHr = h;
            }
        }
        if (maxOrders > peakSlot.orders) {
            peakSlot = { day: weekdayNames[dayIdx], hour: maxHr, orders: maxOrders };
        }
        return {
            day: weekdayNames[dayIdx],
            peakHourUtc: maxHr,
            peakHourOrders8w: maxOrders,
            totalOrders8w: totalDay,
        };
    });

    if (activeOrderCount56d >= 10) {
        const formatHr = (h) => `${String(h).padStart(2, "0")}:00`;
        insights.push({
            insightType: "STAFFING_PLAN",
            severity: "info",
            title: `${branchName}: Peak Rush Window Around ${peakSlot.day} ${formatHr(peakSlot.hour)} UTC`,
            summary: `Historical 8-week order curves show heaviest traffic on ${peakSlot.day} around ${formatHr(
                peakSlot.hour
            )} UTC. Ensure full Waiter & Kitchen coverage prior to this slot.`,
            metrics: { peakSlot, activeOrderCount56d },
            actionPayload: { branchid: branchId, branchname: branchName, peakSlot, dailyPeaks },
            deepLinkRoute: "/HRMS/Shifts",
            validForDate: todayDateStr,
            expiresAt: expiresIso,
        });
    }

    // -------------------------------------------------------------------------
    // 5. Persist AiItemPairing records for Phase 3/4 zero-latency lookups
    // -------------------------------------------------------------------------
    const pairingDocs = [];
    if (activeOrderCount56d > 0) {
        for (const [sourceId, sourceMeta] of itemMetaMap.entries()) {
            const sourceCount = itemOrderPresenceCount.get(sourceId) || 0;
            const candidates = [];
            for (const [otherId, otherMeta] of itemMetaMap.entries()) {
                if (sourceId === otherId) continue;
                const a = Math.min(sourceId, otherId);
                const b = Math.max(sourceId, otherId);
                const coCount = pairCoOccurrenceCount.get(`${a}|${b}`) || 0;
                if (coCount <= 0 || sourceCount <= 0) continue;
                const otherCount = itemOrderPresenceCount.get(otherId) || 1;
                const confidence = round2(coCount / sourceCount);
                const probOther = otherCount / activeOrderCount56d;
                const lift = probOther > 0 ? round2(confidence / probOther) : 1;
                candidates.push({
                    itemid: otherId,
                    itemname: otherMeta.itemname,
                    confidence,
                    lift,
                    coOccurrenceCount: coCount,
                    type: "item",
                });
            }
            candidates.sort((x, y) => y.coOccurrenceCount - x.coOccurrenceCount || y.lift - x.lift);

            const durations = (itemPrepDurations.get(sourceId) || []).sort((a, b) => a - b);
            const avgPrepMinutes =
                durations.length > 0 ? round2(durations.reduce((s, x) => s + x, 0) / durations.length) : sourceMeta.preparationtime;
            const p90Idx = durations.length > 0 ? Math.min(durations.length - 1, Math.floor(durations.length * 0.9)) : 0;
            const p90PrepMinutes = durations.length > 0 ? round2(durations[p90Idx]) : sourceMeta.preparationtime;

            if (candidates.length > 0 || durations.length > 0) {
                pairingDocs.push({
                    ownerid: numOwner,
                    branchid: branchId,
                    sourceItemId: sourceId,
                    sourceItemName: sourceMeta.itemname,
                    recommendations: candidates.slice(0, 5),
                    prepTimeStats: {
                        avgPrepMinutes,
                        p90PrepMinutes,
                        sampleSize: durations.length,
                    },
                    updatedAt: now.toISOString(),
                });
            }
        }
    }

    if (pairingDocs.length > 0) {
        const ops = pairingDocs.map((doc) => ({
            updateOne: {
                filter: { ownerid: numOwner, branchid: branchId, sourceItemId: doc.sourceItemId },
                update: { $set: doc },
                upsert: true,
            },
        }));
        await AiItemPairingModel.bulkWrite(ops, { ordered: false });
    }

    return {
        insights,
        pairingsCount: pairingDocs.length,
        branchId,
        branchName,
    };
};

/**
 * Generates & persists AI Insights and Item Pairings for one branch or all active branches of an Owner.
 */
const runInsightsForOwner = async (
    ownerDb,
    { ownerId, branchId = 0, fiscalYearId = null, now = new Date() }
) => {
    const BranchModel = getModel(ownerDb, "Branch", BranchSchema, "branches");
    const AiInsightModel = getModel(ownerDb, "AiInsight", AiInsightSchema);

    const branchFilter = { ownerid: Number(ownerId), status: true };
    if (Number(branchId) > 0) {
        branchFilter.branchid = Number(branchId);
    }

    const branches = await BranchModel.find(branchFilter)
        .select("branchid branchname")
        .lean();

    const savedInsights = [];
    let totalPairingsUpdated = 0;

    for (const branch of branches) {
        const res = await computeBranchInsightsAndPairings(ownerDb, {
            ownerId,
            branch,
            fiscalYearId,
            now,
        });
        totalPairingsUpdated += res.pairingsCount || 0;

        // Replace only previous still-"active" insights for this branch so dismissed/applied history remains intact
        await AiInsightModel.deleteMany({
            ownerid: Number(ownerId),
            branchid: Number(branch.branchid),
            status: "active",
        });

        for (const item of res.insights) {
            const insightid = await getNextSequence(ownerDb, "aiinsight_id", {
                seedModel: AiInsightModel,
                seedField: "insightid",
            });
            const created = await AiInsightModel.create({
                insightid,
                ownerid: Number(ownerId),
                branchid: Number(branch.branchid),
                branchname: branch.branchname || "",
                fiscalyearid: Number(fiscalYearId) || null,
                ...item,
                status: "active",
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            });
            savedInsights.push(created.toObject ? created.toObject() : created);
        }
    }

    return {
        branchesProcessed: branches.length,
        insightsGenerated: savedInsights.length,
        pairingsUpdated: totalPairingsUpdated,
        insights: savedInsights,
    };
};

module.exports = {
    computeBranchInsightsAndPairings,
    runInsightsForOwner,
};
