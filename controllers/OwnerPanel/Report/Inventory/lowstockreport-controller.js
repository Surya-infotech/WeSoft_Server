const InventoryItem = require("../../../../models/Owner/Inventory/ingredient-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Purchase = require("../../../../models/Owner/Inventory/purchase-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getLowStockReport = async (req, res) => {
    try {
        const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchId = selectedBranch;
        const { category } = req.query;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const InventoryItemModel = ownerDbConnection.models.InventoryItem || ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const PurchaseModel = ownerDbConnection.models.Purchase || ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");

        const [items, branches, purchases] = await Promise.all([
            InventoryItemModel.find({ ownerid: owner.ownerid, status: true }),
            BranchModel.find({ ownerid: owner.ownerid }),
            PurchaseModel.find({
                fiscalyearid: parseInt(selectedFiscalYear),
                branchid: parseInt(selectedBranch)
            }).sort({ purchasedate: -1 })
        ]);

        const supplierMap = {};
        for (const p of purchases) {
            for (const it of (p.items || [])) {
                if (it.ingredientid && !supplierMap[it.ingredientid]) {
                    supplierMap[it.ingredientid] = p.suppliername || "";
                }
            }
        }

        const branchMap = {};
        branches.forEach(b => {
            branchMap[b.branchid] = b;
        });

        const report = [];

        for (const item of items) {
            if (category && category !== "all" && (item.category || "").toLowerCase() !== category.toLowerCase()) continue;

            for (const bs of (item.branchstocks || [])) {
                if (Number(bs.branchid) !== Number(branchId)) continue;
                const stock = Number(bs.currentstock) || 0;
                const cost = Number(bs.costperbaseunit) || 0;
                const threshold = bs.lowstockthreshold !== undefined ? Number(bs.lowstockthreshold) : 0;
                const bObj = branchMap[bs.branchid];
                const branchName = bs.branchname || bObj?.branchname || `Branch ${bs.branchid}`;
                const val = Math.round(stock * cost * 100) / 100;

                report.push({
                    ingredientid: item.ingredientid,
                    ingredientname: item.ingredientname,
                    ingredientcode: item.ingredientcode || "",
                    category: item.category || "General",
                    baseunit: item.baseunit || "",
                    branchid: bs.branchid,
                    branchname: branchName,
                    currency: bs.currency || bObj?.currency || "",
                    currencysymbol: bs.currencysymbol || bObj?.currencysymbol || "",
                    currencyposition: bs.currencyposition || bObj?.currencyposition || "",
                    decimal: bs.decimal !== undefined ? bs.decimal : bObj?.decimal,
                    thousandseparator: bs.thousandseparator || bObj?.thousandseparator || ",",
                    decimalseparator: bs.decimalseparator || bObj?.decimalseparator || ".",
                    currentstock: stock,
                    lowstockthreshold: threshold,
                    alertquantity: threshold,
                    minstock: threshold,
                    costperbaseunit: cost,
                    purchaseprice: cost,
                    unitcost: cost,
                    suppliername: supplierMap[item.ingredientid] || "—",
                    totalvaluation: Math.max(val, 0),
                    islowstock: stock <= threshold && stock > 0,
                    isoutofstock: stock <= 0
                });
            }
        }

        if (req.query.all !== "true" && (req.query.page !== undefined || req.query.limit !== undefined || req.query.search || req.query.sortBy)) {
            let filtered = report;
            if (req.query.search) {
                const s = String(req.query.search).trim().toLowerCase();
                filtered = filtered.filter(r =>
                    (r.ingredientname || "").toLowerCase().includes(s) ||
                    (r.category || "").toLowerCase().includes(s) ||
                    (r.ingredientcode || "").toLowerCase().includes(s) ||
                    (r.suppliername || "").toLowerCase().includes(s)
                );
            }
            if (req.query.sortBy) {
                const col = req.query.sortBy;
                const dir = req.query.order === "desc" ? -1 : 1;
                filtered.sort((a, b) => {
                    let valA = a[col] ?? "";
                    let valB = b[col] ?? "";
                    if (typeof valA === "string") valA = valA.toLowerCase();
                    if (typeof valB === "string") valB = valB.toLowerCase();
                    if (valA < valB) return -1 * dir;
                    if (valA > valB) return 1 * dir;
                    return 0;
                });
            }
            const totalRecords = filtered.length;
            const page = Math.max(1, parseInt(req.query.page, 10) || 1);
            const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 10));
            const totalPages = Math.ceil(totalRecords / limit) || 1;
            const paged = filtered.slice((page - 1) * limit, page * limit);
            return res.status(200).json({
                data: paged,
                totalRecords,
                totalPages,
                currentPage: page,
                pageSize: limit,
                isPaginated: true
            });
        }

        return res.status(200).json(report);
    } catch (error) {
        console.error("Error fetching low stock report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getLowStockReport
};
