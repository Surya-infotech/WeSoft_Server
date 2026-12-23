"use strict";

const AiItemPairingSchema = require("../../models/Owner/System/ai-item-pairing-model");
const ItemSchema = require("../../models/Owner/Menu/item-model");
const OrderSchema = require("../../models/Owner/Home/Order-model");
const KotStationSchema = require("../../models/Owner/Main/kotstation-model");
const EmployeeSchema = require("../../models/Owner/HRMS/employee-model");

const getModel = (db, name, schema, collectionName = null) => {
    if (db?.models?.[name]) return db.models[name];
    return collectionName ? db.model(name, schema, collectionName) : db.model(name, schema);
};

const parseIdList = (raw) => {
    if (Array.isArray(raw)) {
        return raw.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
    }
    if (typeof raw === "string") {
        return raw
            .split(",")
            .map((v) => Number(v.trim()))
            .filter((n) => Number.isFinite(n) && n > 0);
    }
    return [];
};

/**
 * Returns zero-latency companion item suggestions from precomputed `AiItemPairing`
 * joined against live `Item` catalog entries active in the requested branch.
 */
const getPosUpsellSuggestions = async (
    ownerDb,
    { ownerId, branchId, cartItemIds = [], limit = 6 } = {}
) => {
    const numOwner = Number(ownerId);
    const numBranch = Number(branchId);
    const maxItems = Math.min(12, Math.max(1, Number(limit) || 6));
    if (!Number.isFinite(numOwner) || numOwner <= 0 || !Number.isFinite(numBranch) || numBranch <= 0) {
        return { suggestions: [], branchId: numBranch || 0 };
    }

    const cartIds = parseIdList(cartItemIds);
    const cartSet = new Set(cartIds);

    const AiItemPairingModel = getModel(ownerDb, "AiItemPairing", AiItemPairingSchema);
    const ItemModel = getModel(ownerDb, "Item", ItemSchema);

    const pairingQuery = {
        ownerid: numOwner,
        branchid: numBranch,
        ...(cartIds.length > 0 ? { sourceItemId: { $in: cartIds } } : {}),
    };

    let pairingDocs = await AiItemPairingModel.find(pairingQuery)
        .select("sourceItemId sourceItemName recommendations")
        .lean();

    if (pairingDocs.length === 0 && cartIds.length > 0) {
        // Fallback to branch-wide popular pairings when the specific cart items have no co-occurrence history yet.
        pairingDocs = await AiItemPairingModel.find({
            ownerid: numOwner,
            branchid: numBranch,
        })
            .select("sourceItemId sourceItemName recommendations")
            .limit(20)
            .lean();
    }

    const scoreMap = new Map();
    for (const doc of pairingDocs) {
        const recs = Array.isArray(doc.recommendations) ? doc.recommendations : [];
        for (const rec of recs) {
            const targetId = Number(rec.itemid);
            if (!targetId || cartSet.has(targetId)) continue;
            const score = (Number(rec.confidence) || 0) * Math.max(1, Number(rec.lift) || 1) + (Number(rec.coOccurrenceCount) || 0) * 0.05;
            const existing = scoreMap.get(targetId);
            if (!existing || score > existing.score) {
                scoreMap.set(targetId, {
                    itemid: targetId,
                    score,
                    confidence: Number(rec.confidence) || 0,
                    lift: Number(rec.lift) || 1,
                    coOccurrenceCount: Number(rec.coOccurrenceCount) || 0,
                    pairedWithItemName: doc.sourceItemName || "",
                });
            }
        }
    }

    const rankedCandidates = Array.from(scoreMap.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, maxItems * 2);

    if (rankedCandidates.length === 0) {
        return { suggestions: [], branchId: numBranch };
    }

    const candidateIds = rankedCandidates.map((c) => c.itemid);
    const liveItems = await ItemModel.find({
        ownerid: numOwner,
        itemid: { $in: candidateIds },
        status: true,
        pricingMode: { $ne: "weight" },
        "branches.branchid": numBranch,
    })
        .select("itemid itemname menuid itemcategoryid imageUrl itemtype preparationtime pricingMode branches addons")
        .lean();

    const liveMap = new Map(liveItems.map((it) => [Number(it.itemid), it]));

    const suggestions = [];
    for (const cand of rankedCandidates) {
        if (suggestions.length >= maxItems) break;
        const item = liveMap.get(cand.itemid);
        if (!item) continue;
        const branchInfo = (item.branches || []).find((b) => Number(b.branchid) === numBranch);
        if (!branchInfo) continue;

        suggestions.push({
            itemid: Number(item.itemid),
            itemname: item.itemname,
            price: Number(branchInfo.price) || 0,
            currencysymbol: branchInfo.currencysymbol || "",
            currency: branchInfo.currency || "",
            imageUrl: item.imageUrl || "",
            itemtype: item.itemtype || "Veg",
            pricingMode: item.pricingMode || "fixed",
            preparationtime: Number(item.preparationtime) || 15,
            confidence: cand.confidence,
            coOccurrenceCount: cand.coOccurrenceCount,
            pairedWithItemName: cand.pairedWithItemName,
            hasAddons: Array.isArray(item.addons) && item.addons.length > 0,
            catalogItem: item,
        });
    }

    return { suggestions, branchId: numBranch };
};

/**
 * Computes live Kitchen Display System (KDS) station queue load, estimated KOT prep/wait times,
 * and least-busy Chef recommendations for smart assignment.
 */
const getKdsStationLoadAndPredictions = async (ownerDb, { ownerId, branchId } = {}) => {
    const numOwner = Number(ownerId);
    const numBranch = Number(branchId);
    if (!Number.isFinite(numOwner) || numOwner <= 0 || !Number.isFinite(numBranch) || numBranch <= 0) {
        return { stations: [], kotPredictions: {}, chefsWorkload: [], recommendedChefId: null };
    }

    const OrderModel = getModel(ownerDb, "Order", OrderSchema);
    const KotStationModel = getModel(ownerDb, "KotStation", KotStationSchema);
    const AiItemPairingModel = getModel(ownerDb, "AiItemPairing", AiItemPairingSchema);
    const EmployeeModel = getModel(ownerDb, "Employee", EmployeeSchema);

    const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

    const [activeOrders, kotStations, pairings, chefs] = await Promise.all([
        OrderModel.find({
            ownerid: numOwner,
            branchid: numBranch,
            orderstatus: { $nin: ["Completed", "Delivered", "Cancelled"] },
            createdAt: { $gte: cutoffIso },
        })
            .select("_id orderno kotDetails createdAt")
            .lean(),
        KotStationModel.find({ ownerid: numOwner, branchid: numBranch, status: true })
            .select("stationid stationname stationcode color")
            .lean(),
        AiItemPairingModel.find({ ownerid: numOwner, branchid: numBranch })
            .select("sourceItemId prepTimeStats")
            .lean(),
        EmployeeModel.find({
            ownerid: numOwner,
            branchid: numBranch,
            role: "Chef",
            status: true,
            availabilitystatus: "Active",
        })
            .select("employeeid employeefirstname employeelastname")
            .lean(),
    ]);

    const prepMap = new Map();
    for (const p of pairings) {
        prepMap.set(Number(p.sourceItemId), p.prepTimeStats || {});
    }

    const stationMap = new Map();
    for (const st of kotStations) {
        stationMap.set(String(st.stationid), {
            stationId: Number(st.stationid),
            stationName: st.stationname,
            stationCode: st.stationcode || "",
            color: st.color || "#10b981",
            activeKotCount: 0,
            activeItemCount: 0,
            queuedPrepMinutes: 0,
        });
    }

    const ensureStation = (stationId, stationName) => {
        const key = stationId != null ? String(stationId) : "__default__";
        if (!stationMap.has(key)) {
            stationMap.set(key, {
                stationId: stationId ?? 0,
                stationName: stationName || "Main Kitchen",
                stationCode: "",
                color: "#10b981",
                activeKotCount: 0,
                activeItemCount: 0,
                queuedPrepMinutes: 0,
            });
        }
        return stationMap.get(key);
    };

    const chefActiveCount = new Map();
    for (const c of chefs) {
        chefActiveCount.set(Number(c.employeeid), 0);
    }

    const kotPredictions = {};
    const nowMs = Date.now();

    for (const order of activeOrders) {
        for (const kot of order.kotDetails || []) {
            const kStatus = String(kot.kotStatus || "");
            if (["Completed", "Cancelled"].includes(kStatus)) continue;

            const activeItems = (kot.kotItems || []).filter(
                (it) => !["Completed", "Cancelled", "Prepared"].includes(String(it.itemStatus || ""))
            );
            const kotItemQtySum = activeItems.reduce((s, it) => s + Math.max(1, Number(it.qty) || 1), 0);

            let maxItemPrep = 10;
            for (const it of kot.kotItems || []) {
                if (String(it.itemStatus || "").toLowerCase() === "cancelled") continue;
                const stats = prepMap.get(Number(it.itemid));
                const p90 = Number(stats?.p90PrepMinutes || stats?.avgPrepMinutes || 0);
                if (p90 > maxItemPrep) maxItemPrep = p90;
                if (it.assignedToEmployeeId && !["Completed", "Cancelled", "Prepared"].includes(String(it.itemStatus || ""))) {
                    const empId = Number(it.assignedToEmployeeId);
                    chefActiveCount.set(empId, (chefActiveCount.get(empId) || 0) + 1);
                }
            }

            const stationEntry = ensureStation(kot.kotStationId, kot.kotStationName);
            stationEntry.activeKotCount += 1;
            stationEntry.activeItemCount += kotItemQtySum;
            stationEntry.queuedPrepMinutes += maxItemPrep;

            const generatedTs = Date.parse(kot.kotGeneratedAt || order.createdAt);
            const elapsedMinutes = Number.isFinite(generatedTs) ? Math.max(0, Math.round((nowMs - generatedTs) / 60000)) : 0;

            kotPredictions[`${order._id}_${kot.kotNo}`] = {
                orderId: String(order._id),
                orderNo: order.orderno,
                kotNo: kot.kotNo,
                stationId: stationEntry.stationId,
                stationName: stationEntry.stationName,
                estimatedPrepMinutes: Math.round(maxItemPrep),
                elapsedMinutes,
                likelyDelayed: elapsedMinutes >= Math.round(maxItemPrep * 0.9),
            };
        }
    }

    const stations = Array.from(stationMap.values()).map((st) => {
        const estimatedWaitMinutes = st.activeKotCount > 0 ? Math.max(5, Math.round(st.queuedPrepMinutes / Math.max(1, Math.min(2, st.activeKotCount)))) : 0;
        const loadLevel = st.activeKotCount >= 6 || estimatedWaitMinutes >= 28
            ? "High"
            : st.activeKotCount >= 3 || estimatedWaitMinutes >= 16
                ? "Medium"
                : "Low";
        return {
            stationId: st.stationId,
            stationName: st.stationName,
            stationCode: st.stationCode,
            color: st.color,
            activeKotCount: st.activeKotCount,
            activeItemCount: st.activeItemCount,
            estimatedWaitMinutes,
            loadLevel,
        };
    });

    const stationLoadById = new Map(stations.map((s) => [String(s.stationId), s.loadLevel]));
    for (const pred of Object.values(kotPredictions)) {
        pred.stationLoadLevel = stationLoadById.get(String(pred.stationId)) || "Low";
        if (pred.stationLoadLevel === "High" && !pred.likelyDelayed) {
            pred.estimatedPrepMinutes = Math.round(pred.estimatedPrepMinutes * 1.2);
        }
    }

    const chefsWorkload = chefs
        .map((c) => ({
            employeeid: Number(c.employeeid),
            employeeName: `${c.employeefirstname || ""} ${c.employeelastname || ""}`.trim(),
            activeAssignedItems: chefActiveCount.get(Number(c.employeeid)) || 0,
        }))
        .sort((a, b) => a.activeAssignedItems - b.activeAssignedItems);

    return {
        branchId: numBranch,
        stations,
        kotPredictions,
        chefsWorkload,
        recommendedChefId: chefsWorkload[0]?.employeeid || null,
    };
};

module.exports = {
    parseIdList,
    getPosUpsellSuggestions,
    getKdsStationLoadAndPredictions,
};
