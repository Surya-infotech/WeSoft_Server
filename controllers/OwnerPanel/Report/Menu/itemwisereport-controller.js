const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const Recipe = require("../../../../models/Owner/Inventory/recipe-model");
const Ingredient = require("../../../../models/Owner/Inventory/ingredient-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getItemWiseReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);
        const RecipeModel = ownerDbConnection.models.Recipe || ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchStage = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        if (fromDate && toDate) {
            matchStage.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            matchStage.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            matchStage.createdAt = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        const orders = await OrderModel.find(matchStage, {
            kotDetails: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
        }).lean();

        let currencyDetails = {};
        if (orders.length > 0) {
            const firstOrder = orders[0];
            currencyDetails = {
                currencysymbol: firstOrder.currencysymbol || "$",
                currencyposition: firstOrder.currencyposition || "left",
                decimal: firstOrder.decimal ?? 2,
                thousandseparator: firstOrder.thousandseparator || ",",
                decimalseparator: firstOrder.decimalseparator || ".",
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        // Fetch Items
        const allItems = await ItemModel.find({}, { itemid: 1, itemname: 1, itemcategoryname: 1 }).lean();
        const categoryMap = new Map();
        const itemIdMap = new Map();
        (allItems || []).forEach((it) => {
            if (it.itemname) {
                const key = it.itemname.trim().toLowerCase();
                categoryMap.set(key, it.itemcategoryname || "—");
                if (it.itemid) itemIdMap.set(key, it.itemid);
            }
        });

        const branchIdNum = parseInt(selectedBranch);
        let ingredientCostMap = new Map();
        try {
            const allIngredients = await IngredientModel.find({}).lean();
            (allIngredients || []).forEach((ing) => {
                let cost = 0;
                if (branchIdNum && Array.isArray(ing.branchstocks)) {
                    const bStock = ing.branchstocks.find((bs) => bs.branchid === branchIdNum);
                    if (bStock) cost = Number(bStock.costperbaseunit) || 0;
                }
                if (cost === 0 && Array.isArray(ing.branchstocks) && ing.branchstocks.length > 0) {
                    cost = Number(ing.branchstocks[0].costperbaseunit) || 0;
                }
                ingredientCostMap.set(ing.ingredientid, cost);
            });
        } catch {
            ingredientCostMap = new Map();
        }

        const recipeCostMap = new Map();
        try {
            const allRecipes = await RecipeModel.find({}).lean();
            (allRecipes || []).forEach((rec) => {
                let itemCost = 0;
                (rec.ingredients || []).forEach((ing) => {
                    const costPerUnit = ingredientCostMap.get(ing.ingredientid) || 0;
                    itemCost += (Number(ing.quantity) || 0) * costPerUnit;
                });
                if (rec.itemid) recipeCostMap.set(Number(rec.itemid), itemCost);
                if (rec.itemname) recipeCostMap.set(rec.itemname.trim().toLowerCase(), itemCost);
            });
        } catch {
            // recipe model optional
        }

        const itemMap = {};
        orders.forEach((order) => {
            (order.kotDetails || []).forEach((kot) => {
                (kot.kotItems || []).forEach((item) => {
                    const key = (item.itemname || "Unknown").trim();
                    const lowerKey = key.toLowerCase();
                    const qty = Number(item.qty) || 0;
                    const amount = Number(item.amount) || 0;
                    const price = Number(item.price) || (qty > 0 ? amount / qty : 0);

                    if (!itemMap[key]) {
                        const matchedCategory = item.itemcategoryname || categoryMap.get(lowerKey) || "—";
                        const matchedItemId = item.itemid || itemIdMap.get(lowerKey) || null;

                        // Look up cost
                        let unitCost = null;
                        if (matchedItemId && recipeCostMap.has(Number(matchedItemId))) {
                            unitCost = recipeCostMap.get(Number(matchedItemId));
                        } else if (recipeCostMap.has(lowerKey)) {
                            unitCost = recipeCostMap.get(lowerKey);
                        }

                        itemMap[key] = {
                            itemname: key,
                            itemcategoryname: matchedCategory,
                            price: price,
                            unitCost: unitCost,
                            totalQty: 0,
                            totalAmount: 0,
                            addonCountMap: {},
                        };
                    }

                    itemMap[key].totalQty += qty;
                    itemMap[key].totalAmount += amount;
                    if (price > 0) itemMap[key].price = price;

                    // Track add-ons
                    (item.addons || []).forEach((ad) => {
                        const adName = (ad.addonname || "").trim();
                        if (adName) {
                            itemMap[key].addonCountMap[adName] = (itemMap[key].addonCountMap[adName] || 0) + qty;
                        }
                    });
                });
            });
        });

        let itemWiseSummary = Object.values(itemMap).map((it) => {
            const hasCost = it.unitCost !== null && it.unitCost > 0;
            const totalCost = hasCost ? Number((it.unitCost * it.totalQty).toFixed(2)) : null;
            const profit = hasCost ? Number((it.totalAmount - totalCost).toFixed(2)) : null;
            const marginPct = hasCost && it.totalAmount > 0 ? Number(((profit / it.totalAmount) * 100).toFixed(1)) : null;

            // Sort add-ons by frequency
            const topAddons = Object.entries(it.addonCountMap)
                .map(([name, count]) => ({ name, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 5);

            return {
                itemname: it.itemname,
                itemcategoryname: it.itemcategoryname,
                price: it.price,
                totalQty: it.totalQty,
                totalAmount: Number(it.totalAmount.toFixed(2)),
                unitCost: it.unitCost,
                totalCost,
                profit,
                marginPct,
                topAddons,
            };
        }).sort((a, b) => b.totalAmount - a.totalAmount);

        let totalRevenue = 0;
        let totalQty = 0;
        let topItem = "-";
        let maxQty = -1;
        itemWiseSummary.forEach((r) => {
            totalRevenue += r.totalAmount;
            totalQty += r.totalQty;
            if (r.totalQty > maxQty) {
                maxQty = r.totalQty;
                topItem = r.itemname;
            }
        });

        const kpis = {
            totalItems: itemWiseSummary.length,
            topItem,
            totalQty,
            totalRevenue: Number(totalRevenue.toFixed(2)),
        };

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            itemWiseSummary = itemWiseSummary.filter(it =>
                (it.itemname && it.itemname.toLowerCase().includes(q)) ||
                (it.itemcategoryname && it.itemcategoryname.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            itemWiseSummary.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = itemWiseSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = itemWiseSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                itemWiseSummary: paged,
                currencyDetails,
                kpis,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            itemWiseSummary,
            currencyDetails,
            kpis,
        });
    } catch (error) {
        console.error("Error in getItemWiseReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getItemWiseReport };
