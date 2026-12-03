const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const Recipe = require("../../../../models/Owner/Inventory/recipe-model");
const Ingredient = require("../../../../models/Owner/Inventory/ingredient-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getMenuEngineeringReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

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

        if (!selectedFiscalYear || !selectedBranch) {
            return res.status(200).json({
                menuEngineeringSummary: [],
                quadrantCounts: { stars: 0, plowhorses: 0, puzzles: 0, dogs: 0 },
                averages: { avgVolume: 0, avgMargin: 0 },
                currencyDetails: {},
            });
        }

        const matchQuery = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        const orders = await OrderModel.find(
            matchQuery,
            {
                kotDetails: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
            }
        ).lean();

        let currencyDetails = {
            currencysymbol: "$",
            currencyposition: "left",
            decimal: 2,
            thousandseparator: ",",
            decimalseparator: ".",
        };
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
            if (branch) {
                currencyDetails = {
                    currencysymbol: branch.currencysymbol || "$",
                    currencyposition: branch.currencyposition || "left",
                    decimal: branch.decimal ?? 2,
                    thousandseparator: branch.thousandseparator || ",",
                    decimalseparator: branch.decimalseparator || ".",
                };
            }
        }

        if (orders.length === 0) {
            return res.status(200).json({
                menuEngineeringSummary: [],
                quadrantCounts: { stars: 0, plowhorses: 0, puzzles: 0, dogs: 0 },
                averages: { avgVolume: 0, avgMargin: 0 },
                currencyDetails,
            });
        }

        // 1. Aggregate item sales from orders
        const itemSalesMap = {};
        orders.forEach((order) => {
            (order.kotDetails || []).forEach((kot) => {
                (kot.kotItems || []).forEach((item) => {
                    const itemName = (item.itemname || item.itemName || "Unknown").trim();
                    const key = itemName.toLowerCase();
                    const qty = Number(item.qty ?? item.quantity) || 0;
                    const amount = Number(item.amount ?? item.itemprice ?? 0) || 0;
                    const price = Number(item.price ?? item.itemprice) || (qty > 0 ? amount / qty : 0);

                    if (!itemSalesMap[key]) {
                        itemSalesMap[key] = {
                            itemname: itemName,
                            itemid: item.itemid || null,
                            totalQty: 0,
                            totalRevenue: 0,
                            unitPrice: price,
                        };
                    }

                    itemSalesMap[key].totalQty += qty;
                    itemSalesMap[key].totalRevenue += amount;
                    if (price > 0) {
                        itemSalesMap[key].unitPrice = price;
                    }
                });
            });
        });

        // 2. Load Items, Recipes and Ingredients to compute food cost
        const allItems = await ItemModel.find({}).lean();
        const itemCategoryMap = new Map();
        const itemIdMap = new Map();
        (allItems || []).forEach((it) => {
            if (it.itemname) {
                itemCategoryMap.set(it.itemname.trim().toLowerCase(), it.itemcategoryname || "Uncategorized");
                itemIdMap.set(it.itemname.trim().toLowerCase(), it.itemid);
            }
        });

        const branchIdNum = parseInt(selectedBranch);
        const allIngredients = await IngredientModel.find({}).lean();
        const ingredientCostMap = new Map();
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

        const allRecipes = await RecipeModel.find({ status: { $ne: false } }).lean();
        const recipeCostMap = new Map();
        (allRecipes || []).forEach((rec) => {
            let recipeCost = 0;
            (rec.ingredients || []).forEach((ri) => {
                const unitCost = ingredientCostMap.get(ri.ingredientid) || 0;
                recipeCost += unitCost * (Number(ri.quantity) || 0);
            });
            if (rec.itemid) recipeCostMap.set(rec.itemid, recipeCost);
            if (rec.itemname) recipeCostMap.set(rec.itemname.trim().toLowerCase(), recipeCost);
        });

        const itemList = Object.keys(itemSalesMap).map((key) => {
            const it = itemSalesMap[key];
            const resolvedItemId = it.itemid || itemIdMap.get(key);
            const category = itemCategoryMap.get(key) || "Uncategorized";

            let unitCost = 0;
            let hasRecipe = false;
            if (resolvedItemId && recipeCostMap.has(resolvedItemId)) {
                unitCost = recipeCostMap.get(resolvedItemId);
                hasRecipe = true;
            } else if (recipeCostMap.has(key)) {
                unitCost = recipeCostMap.get(key);
                hasRecipe = true;
            }

            const unitPrice = it.totalQty > 0 ? Number((it.totalRevenue / it.totalQty).toFixed(2)) : it.unitPrice;
            const contributionMargin = Number((unitPrice - unitCost).toFixed(2));
            const marginPercentage = unitPrice > 0 ? Number(((contributionMargin / unitPrice) * 100).toFixed(1)) : 0;
            const totalCost = Number((unitCost * it.totalQty).toFixed(2));
            const totalProfit = Number((it.totalRevenue - totalCost).toFixed(2));

            return {
                itemid: resolvedItemId,
                itemname: it.itemname,
                category: category,
                hasRecipe: hasRecipe,
                unitPrice: unitPrice,
                unitCost: Number(unitCost.toFixed(2)),
                contributionMargin: contributionMargin,
                marginPercentage: marginPercentage,
                totalQty: it.totalQty,
                totalRevenue: Number(it.totalRevenue.toFixed(2)),
                totalCost: totalCost,
                totalProfit: totalProfit,
            };
        });

        if (itemList.length === 0) {
            return res.status(200).json({
                menuEngineeringSummary: [],
                quadrantCounts: { stars: 0, plowhorses: 0, puzzles: 0, dogs: 0 },
                averages: { avgVolume: 0, avgMargin: 0 },
                currencyDetails,
            });
        }

        // Calculate benchmarks (Average Volume and Average Margin)
        const totalVolume = itemList.reduce((acc, i) => acc + i.totalQty, 0);
        const totalMarginSum = itemList.reduce((acc, i) => acc + i.contributionMargin, 0);
        const avgVolume = Number((totalVolume / itemList.length).toFixed(1));
        const avgMargin = Number((totalMarginSum / itemList.length).toFixed(2));

        const quadrantCounts = { stars: 0, plowhorses: 0, puzzles: 0, dogs: 0 };

        const menuEngineeringSummary = itemList.map((item) => {
            const isHighVolume = item.totalQty >= avgVolume;
            const isHighMargin = item.contributionMargin >= avgMargin;

            let classification = "";
            let recommendation = "";

            if (isHighVolume && isHighMargin) {
                classification = "Star";
                recommendation = "Maintain quality & highlight on menu";
                quadrantCounts.stars += 1;
            } else if (isHighVolume && !isHighMargin) {
                classification = "Plowhorse";
                recommendation = "Increase price or reduce portion cost";
                quadrantCounts.plowhorses += 1;
            } else if (!isHighVolume && isHighMargin) {
                classification = "Puzzle";
                recommendation = "Promote more & train servers to upsell";
                quadrantCounts.puzzles += 1;
            } else {
                classification = "Dog";
                recommendation = "Consider removing or reformulating";
                quadrantCounts.dogs += 1;
            }

            return {
                ...item,
                isHighVolume,
                isHighMargin,
                classification,
                recommendation,
            };
        }).sort((a, b) => b.totalRevenue - a.totalRevenue);

        let pagedSummary = [...menuEngineeringSummary];
        const { search, sortBy, order, page, limit, all, quadrantFilter } = req.query;

        if (quadrantFilter && quadrantFilter !== 'all') {
            pagedSummary = pagedSummary.filter((i) => i.classification.toLowerCase() === quadrantFilter.toLowerCase());
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedSummary = pagedSummary.filter(
                (i) =>
                    (i.itemname && i.itemname.toLowerCase().includes(q)) ||
                    (i.category && i.category.toLowerCase().includes(q)) ||
                    (i.classification && i.classification.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedSummary.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (quadrantFilter && quadrantFilter !== 'all'))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                menuEngineeringSummary: sliced,
                quadrantCounts,
                averages: { avgVolume, avgMargin },
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            menuEngineeringSummary: pagedSummary,
            quadrantCounts,
            averages: { avgVolume, avgMargin },
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getMenuEngineeringReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getMenuEngineeringReport };