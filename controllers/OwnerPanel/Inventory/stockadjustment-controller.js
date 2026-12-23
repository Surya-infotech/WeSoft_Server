const StockAdjustment = require("../../../models/Owner/Inventory/stockadjustment-model");
const InventoryItem = require("../../../models/Owner/Inventory/ingredient-model");
const StockLedger = require("../../../models/Owner/Inventory/stockledger-model");
const Owner = require("../../../models/UserType/owner-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { notifyOwnerOnInventoryStockAlert } = require("../../../utils/fcmNotificationService");
const { paginateQuery } = require("../../../utils/paginationHelper");

const getActorName = (req, explicitName, ownerFallback) => {
    if (explicitName && typeof explicitName === "string" && explicitName.trim()) {
        return explicitName.trim();
    }
    if (req.user) {
        const ownerName = req.user.ownerfirstname
            ? `${req.user.ownerfirstname} ${req.user.ownerlastname || ""}`.trim()
            : "";
        if (ownerName) return ownerName;

        const employeeName = req.user.employeefirstname
            ? `${req.user.employeefirstname} ${req.user.employeelastname || ""}`.trim()
            : "";
        if (employeeName) return employeeName;

        const adminName = req.user.adminfirstname
            ? `${req.user.adminfirstname} ${req.user.adminlastname || ""}`.trim()
            : "";
        if (adminName) return adminName;

        if (req.user.fullname) return req.user.fullname.trim();

        const standardName = req.user.firstname
            ? `${req.user.firstname} ${req.user.lastname || ""}`.trim()
            : "";
        if (standardName) return standardName;

        if (req.user.employeename) return req.user.employeename.trim();
        if (req.user.username) return req.user.username.trim();
        if (req.user.name) return req.user.name.trim();
        if (req.user.restaurantname) return req.user.restaurantname.trim();
    }
    if (ownerFallback) {
        const ownerName = ownerFallback.ownerfirstname
            ? `${ownerFallback.ownerfirstname} ${ownerFallback.ownerlastname || ""}`.trim()
            : "";
        if (ownerName) return ownerName;
    }
    if (req.user && req.user.email) return req.user.email.trim();
    const xUser = req.headers && req.headers["x-user"];
    if (xUser && typeof xUser === "string" && xUser.trim() && xUser.toLowerCase() !== "admin") {
        return xUser.trim();
    }
    return "Admin";
};

const get_adjustments = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AdjustmentModel = ownerDbConnection.models.StockAdjustment || ownerDbConnection.model("StockAdjustment", StockAdjustment, "stockadjustments");

        const baseFilter = { ownerid: owner.ownerid };
        if (selectedFiscalYear) {
            baseFilter.fiscalyearid = isNaN(Number(selectedFiscalYear)) ? selectedFiscalYear : Number(selectedFiscalYear);
        }
        if (selectedBranch) {
            baseFilter.branchid = isNaN(Number(selectedBranch)) ? selectedBranch : Number(selectedBranch);
        }

        const result = await paginateQuery(AdjustmentModel, req.query, {
            baseFilter,
            searchFields: ["ingredientname", "adjustmenttype", "reason", "adjustedby", "branchname"],
            defaultSort: { createdAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching adjustments:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_adjustment = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const { branchid, branchname, ingredientid, ingredientname, adjustmenttype, quantity, baseunit, reason, adjustedby } = req.body;
        const ingId = Number(ingredientid);
        const ingName = ingredientname || "";
        const VALID_ADJUSTMENT_TYPES = new Set(["WASTAGE", "EXPIRED", "DAMAGE", "COUNT_CORRECTION_ADD", "COUNT_CORRECTION_SUB"]);
        const normalizedType = String(adjustmenttype || "").trim();

        if (!branchid || !Number.isFinite(ingId) || ingId <= 0 || !normalizedType || quantity === undefined || quantity === null || !String(reason || "").trim()) {
            return res.status(400).json({ message: "Branch, Ingredient, Adjustment Type, Quantity, and Reason are required" });
        }
        if (!VALID_ADJUSTMENT_TYPES.has(normalizedType)) {
            return res.status(400).json({ message: "Invalid stock adjustment type" });
        }

        const qty = Number(quantity);
        if (!Number.isFinite(qty) || qty <= 0) {
            return res.status(400).json({ message: "Quantity must be a valid positive number" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AdjustmentModel = ownerDbConnection.model("StockAdjustment", StockAdjustment, "stockadjustments");
        const InventoryItemModel = ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");
        const FiscalyearModel = ownerDbConnection.model("FiscalYear", FiscalYear, "fiscalyears");

        const activeFiscalYear = await FiscalyearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i }
        });

        if (!activeFiscalYear) {
            return res.status(400).json({ message: "Fiscal Year is Not found" });
        }

        const invItem = await InventoryItemModel.findOne({
            ownerid: owner.ownerid,
            ingredientid: ingId,
            "branchstocks.branchid": Number(branchid)
        });
        if (!invItem) return res.status(404).json({ message: "Ingredient not found in this branch" });

        const bStock = invItem.branchstocks.find(b => b.branchid === Number(branchid));
        const rawBalance = bStock ? Number(bStock.currentstock) : 0;
        const currentBalance = Number.isFinite(rawBalance) ? rawBalance : 0;

        const isAddition = normalizedType === "COUNT_CORRECTION_ADD";
        const qtyChange = isAddition ? qty : -qty;
        const newBalance = Math.round((currentBalance + qtyChange) * 10000) / 10000;

        if (!isAddition && newBalance < 0) {
            return res.status(400).json({
                message: `Insufficient stock balance (${currentBalance}) for deduction of ${qty}.`,
            });
        }
        const now = new Date().toISOString();

        await InventoryItemModel.updateOne(
            { ownerid: owner.ownerid, ingredientid: ingId, "branchstocks.branchid": Number(branchid) },
            { $set: { "branchstocks.$.currentstock": newBalance } }
        );

        const maxUnitId = await AdjustmentModel.findOne({ ownerid: owner.ownerid }).sort({ adjustmentid: -1 });
        const adjustmentid = maxUnitId ? parseInt(maxUnitId.adjustmentid) + 1 : 1;
        const actor = getActorName(req, adjustedby, owner);

        const newAdjustment = new AdjustmentModel({
            ownerid: owner.ownerid,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            adjustmentid,
            branchid: Number(branchid),
            branchname: branchname || "",
            ingredientid: ingId,
            ingredientname: ingName || invItem.ingredientname,
            adjustmenttype: normalizedType,
            quantity: qty,
            baseunit: baseunit || invItem.baseunit,
            reason: String(reason).trim(),
            adjustedby: actor,
            createdAt: now
        });
        await newAdjustment.save();

        const ledger = new StockLedgerModel({
            ownerid: owner.ownerid,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            branchid: Number(branchid),
            ingredientid: ingId,
            ingredientname: ingName || invItem.ingredientname,
            transactiontype: isAddition ? "ADJUSTMENT" : (normalizedType === "COUNT_CORRECTION_SUB" ? "ADJUSTMENT" : "WASTAGE"),
            quantitychange: qtyChange,
            balanceafter: newBalance,
            baseunit: baseunit || invItem.baseunit,
            referenceno: normalizedType,
            reason: String(reason).trim(),
            createdat: now
        });
        await ledger.save();

        if (qtyChange < 0) {
            try {
                await notifyOwnerOnInventoryStockAlert({
                    owner,
                    ingredient: invItem,
                    branchId: Number(branchid),
                    branchName: branchname || bStock?.branchname || "",
                    previousStock: currentBalance,
                    currentStock: newBalance,
                    lowStockThreshold: bStock?.lowstockthreshold ?? 0,
                    baseUnit: baseunit || invItem.baseunit,
                    adminDb: req.db,
                });
            } catch (notifyErr) {
                console.error("[Inventory Notification] Error notifying owner on stock adjustment:", notifyErr.message || notifyErr);
            }
        }

        return res.status(201).json({ message: "Adjustment recorded successfully", adjustment: newAdjustment });
    } catch (error) {
        console.error("Error recording adjustment:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_adjustments,
    add_adjustment
};