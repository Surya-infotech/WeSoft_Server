const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const StockTransfer = require("../../../models/Owner/Inventory/stocktransfer-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getManagerActiveBranchIds } = require("../Main/branch-controller");

const get_inventory_dashboard = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { selectedBranch } = req.params;
        const bId = parseInt(selectedBranch);
        if (isNaN(bId)) {
            return res.status(400).json({ message: "Invalid branch ID" });
        }

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(bId)) {
            return res.status(200).json({
                totalItemsCount: 0,
                lowStockCount: 0,
                totalValuation: 0,
                pendingTransfersCount: 0,
                lowStockAlerts: []
            });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const TransferModel = ownerDbConnection.models.StockTransfer || ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");

        const ingredientQuery = {
            ownerid: owner.ownerid,
            status: true,
            $or: [
                { branchid: bId },
                { branchid: String(selectedBranch) },
                { "branchstocks.branchid": bId },
                { "branchstocks.branchid": String(selectedBranch) }
            ]
        };

        const transferQuery = {
            ownerid: owner.ownerid,
            status: { $in: ["Pending", "Dispatched"] },
            $or: [{ frombranchid: bId }, { tobranchid: bId }, { branchid: bId }]
        };

        const [items, transfers] = await Promise.all([
            IngredientModel.find(ingredientQuery).sort({ updatedAt: -1 }),
            TransferModel.find(transferQuery)
        ]);

        let totalValuation = 0;
        const lowStockAlerts = [];

        items.forEach(rawItem => {
            const item = rawItem.toObject ? rawItem.toObject() : rawItem;
            const branchstocks = Array.isArray(item.branchstocks) ? item.branchstocks : [];
            const bStock = branchstocks.find(b => Number(b.branchid) === bId || String(b.branchid) === String(selectedBranch));

            if (bStock) {
                const currentStock = Number(bStock.currentstock) || 0;
                const threshold = Number(bStock.lowstockthreshold) || 0;
                const cost = Number(bStock.costperbaseunit) || 0;

                if (currentStock > 0 && cost > 0) {
                    totalValuation += currentStock * cost;
                }

                if (currentStock <= threshold) {
                    lowStockAlerts.push({
                        ingredientid: item.ingredientid,
                        ingredientname: item.ingredientname,
                        category: item.category || "",
                        baseunit: item.baseunit || "",
                        branchid: bStock.branchid,
                        branchname: bStock.branchname || "",
                        currentstock: currentStock,
                        lowstockthreshold: threshold,
                        costperbaseunit: cost,
                        deficit: threshold - currentStock
                    });
                }
            }
        });

        return res.status(200).json({
            totalItemsCount: items.length,
            lowStockCount: lowStockAlerts.length,
            totalValuation: Math.round(totalValuation * 100) / 100,
            pendingTransfersCount: transfers.length,
            lowStockAlerts
        });
    } catch (error) {
        console.error("Error fetching inventory dashboard:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_inventory_dashboard
};
