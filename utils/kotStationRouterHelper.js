const mongoose = require("mongoose");
const KotStationSchema = require("../models/Owner/Main/kotstation-model");
const ItemSchema = require("../models/Owner/Menu/item-model");
const DealsBundlesSchema = require("../models/Owner/Menu/dealsbundles-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const { getNextSequence } = require("./atomicCounterHelper");

/**
 * Route order items to KOT stations based on item.menuid.
 * For Deals & Bundles (Combos & Unlimited Meals), routes sub-items (bundleItems)
 * to their respective department stations based on each sub-item's menuid.
 *
 * @param {Object} options
 * @param {Object} options.ownerDbConnection - MongoDB tenant connection
 * @param {Number} options.ownerId - Owner ID
 * @param {Number} options.branchId - Branch ID
 * @param {Array} options.processedItems - Items in the order
 * @param {Number} options.startingKotNo - Next KOT number sequence
 * @param {Number|null} options.fiscalYearId - Optional fiscal year ID to reserve atomic KOT numbers
 * @param {String} options.now - Timestamp
 * @param {String} options.kotStatus - Initial KOT status ("Open" or "Completed")
 * @returns {Promise<Array>} Array of KOT entries for kotDetails
 */
async function buildStationKotDetails({
    ownerDbConnection,
    ownerId,
    branchId,
    processedItems = [],
    startingKotNo = 1,
    fiscalYearId = null,
    now = new Date().toISOString(),
    kotStatus = "Open",
}) {
    if (!Array.isArray(processedItems) || processedItems.length === 0) {
        return [];
    }

    const reserveKotSequenceStart = async (count) => {
        if (fiscalYearId === null || fiscalYearId === undefined || !ownerDbConnection) {
            return startingKotNo;
        }
        const qty = Math.max(1, Number(count) || 1);
        const branchNum = Number(branchId);
        const fyNum = Number(fiscalYearId);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        return getNextSequence(
            ownerDbConnection,
            `kotno:b:${branchNum}:fy:${fyNum}`,
            {
                seedModel: OrderModel,
                seedField: "kotDetails.kotNo",
                seedMatch: { branchid: branchNum, fiscalyearid: fyNum },
                extractMaxFn: (doc) =>
                    Math.max(0, ...(doc?.kotDetails || []).map((k) => Number(k.kotNo) || 0)),
                incrementBy: qty,
            }
        );
    };

    let kotStations = [];
    try {
        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);
        kotStations = await KotStationModel.find({
            ownerid: ownerId,
            branchid: branchId,
            status: true,
        }).lean();
    } catch (err) {
        console.warn("Could not load KOT stations for routing:", err.message);
    }

    // Fallback: If no stations configured, create a single standard KOT entry
    if (!kotStations || kotStations.length === 0) {
        const singleKotNo = await reserveKotSequenceStart(1);
        return [
            {
                kotNo: singleKotNo,
                kotStationId: null,
                kotStationName: "",
                kotStationCode: "",
                kotGeneratedAt: now,
                kotItems: processedItems.map(cleanItemForKot),
                kotStatus,
                kotstatusLogs: [{ newkotStatus: kotStatus, updatedAt: now }],
            },
        ];
    }

    // Fallback station if menu not assigned to any station
    const fallbackStation = kotStations[0] || null;

    // 1. Identify missing deal bundle items and self-heal from DealsBundles if needed
    const missingDealIds = [];
    processedItems.forEach((item) => {
        if (item.isDeal && (!Array.isArray(item.bundleItems) || item.bundleItems.length === 0) && item.dealsbundlesid) {
            missingDealIds.push(Number(item.dealsbundlesid));
        }
    });

    if (missingDealIds.length > 0) {
        try {
            const DealsBundlesModel = ownerDbConnection.models.DealsBundles || ownerDbConnection.model("DealsBundles", DealsBundlesSchema);
            const dbDeals = await DealsBundlesModel.find({ dealsbundlesid: { $in: missingDealIds } }).lean();
            const dealMap = new Map();
            dbDeals.forEach((d) => dealMap.set(Number(d.dealsbundlesid), d));

            processedItems.forEach((item) => {
                if (item.isDeal && (!Array.isArray(item.bundleItems) || item.bundleItems.length === 0) && item.dealsbundlesid) {
                    const foundDeal = dealMap.get(Number(item.dealsbundlesid));
                    if (foundDeal && Array.isArray(foundDeal.items)) {
                        item.bundletype = item.bundletype || foundDeal.bundletype;
                        item.bundleItems = foundDeal.items.map((di) => ({
                            itemid: Number(di.itemid),
                            itemname: di.itemname || "",
                            quantity: Number(di.quantity || 1),
                            qty: Number(di.quantity || 1),
                            isunlimited: Boolean(di.isunlimited),
                        }));
                    }
                }
            });
        } catch (err) {
            console.warn("Could not self-heal deal bundleItems in KOT router:", err.message);
        }
    }

    // 2. Self-healing: Look up missing item menuid from catalog items in DB for both regular items and bundleItems
    const missingMenuIds = new Set();
    processedItems.forEach((item) => {
        if (!item.menuid && item.itemid && !item.isDeal) {
            missingMenuIds.add(Number(item.itemid));
        }
        if (item.isDeal && Array.isArray(item.bundleItems)) {
            item.bundleItems.forEach((bi) => {
                if (!bi.menuid && bi.itemid) {
                    missingMenuIds.add(Number(bi.itemid));
                }
            });
        }
    });

    const itemMenuMap = new Map();
    const itemDetailsMap = new Map();
    if (missingMenuIds.size > 0) {
        try {
            const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", ItemSchema);
            const dbItems = await ItemModel.find({ itemid: { $in: Array.from(missingMenuIds) } })
                .select("itemid menuid itemname itemtype isVeg isveg isNonVeg isnonveg")
                .lean();
            dbItems.forEach((di) => {
                const idNum = Number(di.itemid);
                if (di.menuid != null) {
                    itemMenuMap.set(idNum, Number(di.menuid));
                }
                itemDetailsMap.set(idNum, di);
            });
        } catch (err) {
            console.warn("Could not resolve item menuid for KOT routing:", err.message);
        }
    }

    // Helper: Find station for a given menuid
    const getStationForMenu = (menuId) => {
        if (menuId == null) return fallbackStation;
        const matched = kotStations.find((st) =>
            Array.isArray(st.assignedMenus) &&
            st.assignedMenus.some((m) => Number(m.menuid) === Number(menuId) || String(m.menuid) === String(menuId))
        );
        return matched || fallbackStation;
    };

    // Group items by station key
    // Key: station.stationid (or "default")
    const stationGroups = new Map();

    const addItemToStation = (station, kotItem) => {
        const targetStation = station || fallbackStation;
        const groupKey = targetStation ? String(targetStation.stationid) : "default";

        if (!stationGroups.has(groupKey)) {
            stationGroups.set(groupKey, {
                station: targetStation,
                items: [],
            });
        }
        stationGroups.get(groupKey).items.push(kotItem);
    };

    // 3. Process and route each item in processedItems
    processedItems.forEach((item) => {
        if (!item.isDeal) {
            // Regular item routing
            let itemMenuId = item.menuid != null ? Number(item.menuid) : null;
            if (!itemMenuId && item.itemid && itemMenuMap.has(Number(item.itemid))) {
                itemMenuId = itemMenuMap.get(Number(item.itemid));
                item.menuid = itemMenuId;
            }

            const matchedStation = getStationForMenu(itemMenuId);
            addItemToStation(matchedStation, cleanItemForKot(item));
        } else {
            // Deal / Combo Meal / Unlimited Meal item routing (Item-Level Station Routing)
            const bundleItems = Array.isArray(item.bundleItems) && item.bundleItems.length > 0
                ? item.bundleItems
                : [];

            if (bundleItems.length === 0) {
                // If the deal has no sub-items specified, route the entire deal to fallback station
                addItemToStation(fallbackStation, cleanItemForKot(item));
                return;
            }

            // Group sub-items of this deal by station
            const stationSubItemsMap = new Map();

            bundleItems.forEach((bi) => {
                let biMenuId = bi.menuid != null ? Number(bi.menuid) : null;
                if (!biMenuId && bi.itemid && itemMenuMap.has(Number(bi.itemid))) {
                    biMenuId = itemMenuMap.get(Number(bi.itemid));
                    bi.menuid = biMenuId;
                }

                const targetStation = getStationForMenu(biMenuId);
                const stKey = targetStation ? String(targetStation.stationid) : "default";

                if (!stationSubItemsMap.has(stKey)) {
                    stationSubItemsMap.set(stKey, {
                        station: targetStation,
                        bundleItems: [],
                    });
                }

                const biItemId = bi.itemid != null && !isNaN(Number(bi.itemid))
                    ? Number(bi.itemid)
                    : (bi.itemId != null && !isNaN(Number(bi.itemId))
                        ? Number(bi.itemId)
                        : (bi.id != null && !isNaN(Number(bi.id)) ? Number(bi.id) : undefined));
                const dbDetail = biItemId !== undefined && !isNaN(biItemId) ? itemDetailsMap.get(biItemId) : null;

                const enrichedBi = {
                    itemid: biItemId !== undefined && !isNaN(biItemId) ? biItemId : undefined,
                    itemname: bi.itemname || dbDetail?.itemname || bi.name || "",
                    menuid: biMenuId != null && !isNaN(Number(biMenuId)) ? Number(biMenuId) : undefined,
                    quantity: Number(bi.quantity ?? bi.qty ?? 1),
                    qty: Number(bi.qty ?? bi.quantity ?? 1),
                    isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited ?? false),
                };
                stationSubItemsMap.get(stKey).bundleItems.push(enrichedBi);
            });

            // Dispatch a station-specific deal item to each station that has bundle items
            let isFirstStationForDeal = true;
            const dealGroupId = item._id ? String(item._id) : (new mongoose.Types.ObjectId()).toString();
            for (const [, stData] of stationSubItemsMap.entries()) {
                const baseItem = cleanItemForKot(item);
                const stationItemId = isFirstStationForDeal && baseItem._id
                    ? baseItem._id
                    : new mongoose.Types.ObjectId();

                const stationKotItem = {
                    ...baseItem,
                    _id: stationItemId,
                    dealGroupId,
                    parentDealItemId: dealGroupId,
                    isPrimaryDealItem: isFirstStationForDeal,
                    bundleItems: stData.bundleItems,
                    // Attributing price to primary station prevents accidental double-summing in UI views
                    price: isFirstStationForDeal ? baseItem.price : 0,
                    amount: isFirstStationForDeal ? baseItem.amount : 0,
                    addons: isFirstStationForDeal ? (baseItem.addons || []) : [],
                };

                addItemToStation(stData.station, stationKotItem);
                isFirstStationForDeal = false;
            }
        }
    });

    // 4. Build KOT entries
    const kotEntries = [];
    let currentKotNo = await reserveKotSequenceStart(stationGroups.size);

    for (const [, group] of stationGroups.entries()) {
        const st = group.station;
        kotEntries.push({
            kotNo: currentKotNo++,
            kotStationId: st ? st.stationid : null,
            kotStationName: st ? st.stationname : "",
            kotStationCode: st ? st.stationcode : "",
            kotGeneratedAt: now,
            kotItems: group.items,
            kotStatus,
            kotstatusLogs: [{ newkotStatus: kotStatus, updatedAt: now }],
        });
    }

    return kotEntries;
}

function cleanItemForKot(item) {
    const rawItemId = item.itemid != null && !isNaN(Number(item.itemid))
        ? Number(item.itemid)
        : (item.dealsbundlesid != null && !isNaN(Number(item.dealsbundlesid)) ? Number(item.dealsbundlesid) : undefined);
    const numDealsId = item.dealsbundlesid != null && !isNaN(Number(item.dealsbundlesid)) ? Number(item.dealsbundlesid) : undefined;
    const numMenuId = item.menuid != null && !isNaN(Number(item.menuid)) ? Number(item.menuid) : null;

    return {
        _id: item._id || new mongoose.Types.ObjectId(),
        itemid: rawItemId !== undefined && !isNaN(rawItemId) ? rawItemId : (numDealsId !== undefined ? numDealsId : undefined),
        itemname: item.itemname,
        menuid: numMenuId,
        isDeal: Boolean(item.isDeal),
        dealGroupId: item.dealGroupId || null,
        parentDealItemId: item.parentDealItemId || null,
        dealsbundlesid: numDealsId,
        bundletype: item.bundletype,
        bundleItems: item.bundleItems,
        qty: item.qty,
        price: item.price,
        amount: item.amount,
        pricingMode: item.pricingMode === "weight" ? "weight" : "fixed",
        weightUnit: ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg",
        scannedBarcode: item.scannedBarcode || "",
        scaleEmbeddedPrice:
            item.scaleEmbeddedPrice != null && Number.isFinite(Number(item.scaleEmbeddedPrice))
                ? Number(item.scaleEmbeddedPrice)
                : null,
        itemtype: item.itemtype,
        isVeg: item.isVeg ?? item.isveg,
        isNonVeg: item.isNonVeg ?? item.isnonveg,
        addons: item.addons || [],
        taxes: item.taxes || [],
        appliedTaxes: item.appliedTaxes || [],
        specialInstructions: item.specialInstructions || "",
        itemStatus: item.itemStatus || "Open",
        itemstatusLogs: item.itemstatusLogs || [],
    };
}

module.exports = {
    buildStationKotDetails,
};