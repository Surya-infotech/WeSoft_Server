const StockAdjustment = require("../../../../models/Owner/Inventory/stockadjustment-model");
const Ingredient = require("../../../../models/Owner/Inventory/ingredient-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getWastageReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const StockAdjustmentModel = ownerDbConnection.models.StockAdjustment || ownerDbConnection.model("StockAdjustment", StockAdjustment);
        const IngredientModel = ownerDbConnection.models.Ingredient || ownerDbConnection.model("Ingredient", Ingredient);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeZone = generalSettings?.timeZone || "UTC";

        // Retrieve currency details from branch
        const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
        const currencyDetails = {
            currencysymbol: branch?.currencysymbol || "$",
            currencyposition: branch?.currencyposition || "left",
            decimal: branch?.decimal ?? 2,
            thousandseparator: branch?.thousandseparator || ",",
            decimalseparator: branch?.decimalseparator || ".",
        };

        if (!selectedFiscalYear || !selectedBranch) {
            return res.status(200).json({
                wastageSummary: [],
                lossByType: { WASTAGE: 0, EXPIRED: 0, DAMAGE: 0, COUNT_CORRECTION_SUB: 0 },
                totalLossAmount: 0,
                totalWastedQuantity: 0,
                totalIncidents: 0,
                currencyDetails,
            });
        }

        const matchQuery = {
            ownerid: owner.ownerid,
            adjustmenttype: { $in: ["WASTAGE", "EXPIRED", "DAMAGE", "COUNT_CORRECTION_SUB"] },
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid : parseInt(selectedBranch)
        };

        const adjustments = await StockAdjustmentModel.find(matchQuery).lean();

        // Fetch ingredients for unit cost mapping
        const allIngredients = await IngredientModel.find({ ownerid: owner.ownerid }).lean();
        const ingredientCostMap = new Map();
        const ingredientCategoryMap = new Map();
        const branchIdNum = parseInt(selectedBranch);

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
            ingredientCategoryMap.set(ing.ingredientid, ing.category || "General");
        });

        let totalLossAmount = 0;
        let totalWastedQuantity = 0;
        const lossByType = {
            WASTAGE: 0,
            EXPIRED: 0,
            DAMAGE: 0,
            COUNT_CORRECTION_SUB: 0,
        };

        const wastageSummary = adjustments.map((adj) => {
            const unitCost = ingredientCostMap.get(adj.ingredientid) || 0;
            const qty = Number(adj.quantity) || 0;
            const monetaryLoss = Number((qty * unitCost).toFixed(2));
            const category = ingredientCategoryMap.get(adj.ingredientid) || "General";
            const formattedDate = moment.tz(adj.createdAt, timeZone).format(dateFormat);

            totalLossAmount += monetaryLoss;
            totalWastedQuantity += qty;
            if (lossByType[adj.adjustmenttype] !== undefined) {
                lossByType[adj.adjustmenttype] += monetaryLoss;
            }

            return {
                adjustmentid: adj.adjustmentid,
                date: formattedDate,
                rawDate: adj.createdAt,
                ingredientname: adj.ingredientname,
                category: category,
                branchname: adj.branchname,
                adjustmenttype: adj.adjustmenttype,
                quantity: qty,
                baseunit: adj.baseunit,
                unitCost: unitCost,
                monetaryLoss: monetaryLoss,
                reason: adj.reason || "—",
                adjustedby: adj.adjustedby || "Staff",
            };
        }).sort((a, b) => new Date(b.rawDate) - new Date(a.rawDate));

        let pagedSummary = [...wastageSummary];
        const { search, sortBy, order, page, limit, all, lossTypeFilter } = req.query;

        if (lossTypeFilter && lossTypeFilter !== "ALL") {
            pagedSummary = pagedSummary.filter((i) => i.adjustmenttype === lossTypeFilter);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedSummary = pagedSummary.filter(
                (i) =>
                    (i.ingredientname && i.ingredientname.toLowerCase().includes(q)) ||
                    (i.category && i.category.toLowerCase().includes(q)) ||
                    (i.reason && i.reason.toLowerCase().includes(q)) ||
                    (i.adjustmenttype && i.adjustmenttype.toLowerCase().includes(q)) ||
                    (i.adjustedby && i.adjustedby.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedSummary.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (sortBy === 'rawDate') {
                    const da = new Date(va).getTime() || 0;
                    const db = new Date(vb).getTime() || 0;
                    return isAsc ? da - db : db - da;
                }
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (lossTypeFilter && lossTypeFilter !== "ALL"))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                wastageSummary: sliced,
                lossByType,
                totalLossAmount: Number(totalLossAmount.toFixed(2)),
                totalWastedQuantity,
                totalIncidents: adjustments.length,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            wastageSummary: pagedSummary,
            lossByType,
            totalLossAmount: Number(totalLossAmount.toFixed(2)),
            totalWastedQuantity,
            totalIncidents: adjustments.length,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getWastageReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getWastageReport };