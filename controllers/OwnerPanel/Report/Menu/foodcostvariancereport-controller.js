const Item = require("../../../../models/Owner/Menu/item-model");
const Recipe = require("../../../../models/Owner/Inventory/recipe-model");
const Ingredient = require("../../../../models/Owner/Inventory/ingredient-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getFoodCostVarianceReport = async (req, res) => {
    const { ownerId, selectedBranch } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);
        const RecipeModel = ownerDbConnection.models.Recipe || ownerDbConnection.model("Recipe", Recipe, "inventoryrecipes");
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);

        let currencyDetails = {
            currencysymbol: "$",
            currencyposition: "left",
            decimal: 2,
            thousandseparator: ",",
            decimalseparator: ".",
        };

        const branchIdNum = parseInt(selectedBranch);
        const branch = await BranchModel.findOne({ branchid: branchIdNum }).lean();
        if (branch) {
            currencyDetails = {
                currencysymbol: branch.currencysymbol || "$",
                currencyposition: branch.currencyposition || "left",
                decimal: branch.decimal ?? 2,
                thousandseparator: branch.thousandseparator || ",",
                decimalseparator: branch.decimalseparator || ".",
            };
        }

        if (!selectedBranch) {
            return res.status(200).json({
                foodCostSummary: [],
                kpis: {
                    totalItems: 0,
                    avgFoodCost: 0,
                    bestMarginItem: null,
                    highCostCount: 0
                },
                currencyDetails
            });
        }

        const [allItems, allIngredients, allRecipes] = await Promise.all([
            ItemModel.find({}).lean(),
            IngredientModel.find({}).lean(),
            RecipeModel.find({ status: { $ne: false } }).lean()
        ]);

        const ingredientCostMap = new Map();
        (allIngredients || []).forEach(ing => {
            let cost = 0;
            if (branchIdNum && Array.isArray(ing.branchstocks) && ing.branchstocks.length > 0) {
                const bStock = ing.branchstocks.find(b => b.branchid === branchIdNum);
                if (bStock) cost = Number(bStock.costperbaseunit) || 0;
            }
            if (cost === 0 && Array.isArray(ing.branchstocks) && ing.branchstocks.length > 0) {
                cost = Number(ing.branchstocks[0].costperbaseunit) || 0;
            }
            if (cost === 0) {
                cost = Number(ing.costperbaseunit ?? ing.purchaseprice ?? ing.costperunit ?? ing.unitcost ?? ing.cost ?? 0);
            }
            if (ing.ingredientid != null) ingredientCostMap.set(String(ing.ingredientid), cost);
            if (ing._id != null) ingredientCostMap.set(String(ing._id), cost);
            if (ing.ingredientname) ingredientCostMap.set(ing.ingredientname.toLowerCase().trim(), cost);
            if (ing.itemname) ingredientCostMap.set(ing.itemname.toLowerCase().trim(), cost);
        });

        const branchFilteredItems = (allItems || []).filter(item => {
            if (!branchIdNum) return true;
            if (Array.isArray(item.branches) && item.branches.length > 0) {
                return item.branches.some(b => b.branchid === branchIdNum || String(b.branchid) === String(selectedBranch));
            }
            if (item.branchid != null) {
                const bId = item.branchid?._id ?? item.branchid;
                return Number(bId) === branchIdNum;
            }
            return false;
        });

        const foodCostSummary = branchFilteredItems.map(item => {
            const itemName = item.itemname || 'Unnamed Item';
            const branchEntry = Array.isArray(item.branches) && item.branches.length > 0
                ? (branchIdNum ? item.branches.find(b => b.branchid === branchIdNum) || item.branches[0] : item.branches[0])
                : null;

            const price = branchEntry && branchEntry.price != null && branchEntry.price !== ''
                ? Number(branchEntry.price)
                : Number(item.price || item.sellingprice || item.itemprice || 0);

            const category = item.itemcategoryname || item.categoryname || item.menuname || 'General';

            const matchedRecipe = (allRecipes || []).find(r => {
                if (r.itemid != null && item.itemid != null && String(r.itemid) === String(item.itemid)) return true;
                if (r.itemid != null && item._id != null && String(r.itemid) === String(item._id)) return true;
                if (r._id != null && item._id != null && String(r._id) === String(item._id)) return true;
                if (r.itemname && itemName && r.itemname.toLowerCase().trim() === itemName.toLowerCase().trim()) return true;
                return false;
            });

            let recipeCost = 0;
            let ingredientCount = 0;

            if (matchedRecipe && Array.isArray(matchedRecipe.ingredients) && matchedRecipe.ingredients.length > 0) {
                ingredientCount = matchedRecipe.ingredients.length;
                matchedRecipe.ingredients.forEach(ing => {
                    const ingId = String(ing.ingredientid ?? '');
                    const ingName = (ing.ingredientname ?? '').toLowerCase().trim();
                    const qty = Number(ing.quantity || ing.ingredientqty || 1);
                    const unitPrice = ingredientCostMap.get(ingId) ?? (ingName ? ingredientCostMap.get(ingName) : null) ?? Number(ing.cost ?? ing.unitcost ?? 0);
                    recipeCost += qty * unitPrice;
                });

                if (recipeCost === 0 && Number(matchedRecipe.recipecost || matchedRecipe.cost || 0) > 0) {
                    recipeCost = Number(matchedRecipe.recipecost || matchedRecipe.cost);
                }
            } else if (item.cost || item.costprice || item.purchaseprice) {
                recipeCost = Number(item.cost || item.costprice || item.purchaseprice || 0);
            }

            const foodCostPercent = price > 0 ? (recipeCost / price) * 100 : 0;
            const grossMarginAmount = recipeCost > 0 ? (price - recipeCost) : (price > 0 ? price : 0);
            const grossMarginPercent = price > 0 && recipeCost > 0 ? (grossMarginAmount / price) * 100 : 0;

            let health = 'Profitable';
            if (!matchedRecipe || recipeCost === 0) {
                health = 'No Recipe';
            } else if (foodCostPercent > 45) {
                health = 'Critical';
            } else if (foodCostPercent > 35) {
                health = 'High Cost';
            } else if (foodCostPercent >= 30) {
                health = 'Moderate';
            }

            return {
                _id: item._id,
                itemid: item.itemid,
                itemName,
                category,
                price: Number(price.toFixed(2)),
                recipeCost: Number(recipeCost.toFixed(2)),
                ingredientCount,
                foodCostPercent: Number(foodCostPercent.toFixed(1)),
                grossMarginAmount: Number(grossMarginAmount.toFixed(2)),
                grossMarginPercent: Number(grossMarginPercent.toFixed(1)),
                health,
                hasRecipe: Boolean(matchedRecipe)
            };
        });

        const withCost = foodCostSummary.filter(i => i.recipeCost > 0);
        const avgFoodCost = withCost.length > 0
            ? Number((withCost.reduce((acc, curr) => acc + curr.foodCostPercent, 0) / withCost.length).toFixed(1))
            : 0;

        const candidatesForBest = withCost.length > 0 ? withCost : foodCostSummary;
        const sortedByMargin = [...candidatesForBest].sort((a, b) => b.grossMarginAmount - a.grossMarginAmount);
        const bestMarginItem = sortedByMargin[0] ? sortedByMargin[0].itemName : null;
        const highCostCount = foodCostSummary.filter(i => i.health === 'High Cost' || i.health === 'Critical').length;

        const kpis = {
            totalItems: foodCostSummary.length,
            avgFoodCost,
            bestMarginItem,
            highCostCount
        };

        let pagedSummary = [...foodCostSummary];
        const { search, sortBy, order, page, limit, all, healthFilter } = req.query;

        if (healthFilter && healthFilter !== 'All') {
            pagedSummary = pagedSummary.filter(i => i.health === healthFilter);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedSummary = pagedSummary.filter(
                (i) =>
                    (i.itemName && i.itemName.toLowerCase().includes(q)) ||
                    (i.category && i.category.toLowerCase().includes(q)) ||
                    (i.health && i.health.toLowerCase().includes(q))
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (healthFilter && healthFilter !== 'All'))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                foodCostSummary: sliced,
                kpis,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            foodCostSummary: pagedSummary,
            kpis,
            currencyDetails
        });
    } catch (error) {
        console.error("Error in getFoodCostVarianceReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getFoodCostVarianceReport };