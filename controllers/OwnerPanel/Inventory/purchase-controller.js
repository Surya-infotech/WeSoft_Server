const Purchase = require("../../../models/Owner/Inventory/purchase-model");
const Inventory = require("../../../models/Owner/Inventory/ingredient-model");
const StockLedger = require("../../../models/Owner/Inventory/stockledger-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { notifyOwnerOnInventoryStockAlert } = require("../../../utils/fcmNotificationService");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_purchases = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.models.Purchase || ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");

        const baseFilter = {};
        if (selectedBranch && !isNaN(Number(selectedBranch))) {
            baseFilter.branchid = Number(selectedBranch);
        }
        if (selectedFiscalYear && !isNaN(Number(selectedFiscalYear))) {
            baseFilter.fiscalyearid = Number(selectedFiscalYear);
        }

        const result = await paginateQuery(PurchaseModel, req.query, {
            baseFilter,
            searchFields: ["invoicenumber", "suppliername", "paymentstatus", "paymentmethod", "purchasedate"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching purchases:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_purchase = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
        const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");

        const purchase = await PurchaseModel.findOne({ ownerid: owner.ownerid, _id: req.params.purchaseId });
        if (!purchase) return res.status(404).json({ message: "Purchase not found" });

        const pObj = purchase.toObject ? purchase.toObject() : { ...purchase };
        const br = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: Number(pObj.branchid) });
        if (br) {
            if (!pObj.currencysymbol) pObj.currencysymbol = br.currencysymbol;
            if (!pObj.currency) pObj.currency = br.currency;
            if (!pObj.currencyposition) pObj.currencyposition = br.currencyposition;
            if (pObj.decimal === undefined || pObj.decimal === null) pObj.decimal = br.decimal;
            if (!pObj.thousandseparator) pObj.thousandseparator = br.thousandseparator;
            if (!pObj.decimalseparator) pObj.decimalseparator = br.decimalseparator;
        }

        return res.status(200).json(pObj);
    } catch (error) {
        console.error("Error fetching purchase details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_purchase = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const { invoicenumber, supplierid, suppliername, branchid, branchname, purchasedate, items, paymentstatus, paymentmethod, notes, currency, currencysymbol, currencyposition, decimal, thousandseparator, decimalseparator } = req.body;
        if (!invoicenumber || !supplierid || !branchid || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "Invoice number, supplier, branch, and items are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
        const IngredientModel = ownerDbConnection.model("Ingredient", Inventory, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");
        const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
        const FiscalyearModel = ownerDbConnection.model("FiscalYear", FiscalYear, "fiscalyears");

        let branchCurrency = currencysymbol || "";
        let branchCurrencyName = currency || "";
        let branchCurrencyPosition = currencyposition || "";
        let branchDecimal = decimal !== undefined && decimal !== null ? Number(decimal) : 2;
        let branchThousandSep = thousandseparator || ",";
        let branchDecimalSep = decimalseparator || ".";

        try {
            const brDoc = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: Number(branchid) });
            if (brDoc) {
                if (!branchCurrency) branchCurrency = brDoc.currencysymbol || "";
                if (!branchCurrencyName) branchCurrencyName = brDoc.currency || "";
                if (!branchCurrencyPosition) branchCurrencyPosition = brDoc.currencyposition || "";
                if (decimal === undefined || decimal === null) branchDecimal = brDoc.decimal !== undefined ? Number(brDoc.decimal) : 2;
                if (!thousandseparator) branchThousandSep = brDoc.thousandseparator || ",";
                if (!decimalseparator) branchDecimalSep = brDoc.decimalseparator || ".";
            }
        } catch (err) {
            console.error("Error retrieving branch currency details in add_purchase:", err);
        }

        const activeFiscalYear = await FiscalyearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i }
        });

        if (!activeFiscalYear) {
            return res.status(400).json({ message: "Fiscal Year is Not found" });
        }

        const maxPurchaseId = await PurchaseModel.findOne({ ownerid: owner.ownerid }).sort({ purchaseid: -1 });
        const PurchaseId = maxPurchaseId ? parseInt(maxPurchaseId.purchaseid) + 1 : 1;
        const now = new Date().toISOString();
        const isPaid = String(paymentstatus || "").trim().toLowerCase() === "paid";

        let totalAmount = 0;
        const parsedItems = [];

        for (const item of items) {
            const purchaseQty = Number(item.purchaseqty) || 0;
            const factor = Number(item.conversionfactor) || 1;
            const baseQty = Number(item.baseunitqty) || (purchaseQty * factor);
            const unitCost = Number(item.unitcost) || 0;
            const itemTotal = Number(item.totalcost) || (purchaseQty * unitCost);
            totalAmount += itemTotal;

            const invId = Number(item.ingredientid);
            const ingName = item.ingredientname || "";

            parsedItems.push({
                ingredientid: invId,
                ingredientname: ingName,
                purchaseunit: item.purchaseunit || "Unit",
                purchaseqty: purchaseQty,
                conversionfactor: factor,
                baseunitqty: baseQty,
                unitcost: unitCost,
                totalcost: itemTotal
            });

            // Increment raw stock on Ingredient ONLY when payment status is "Paid"
            if (isPaid && invId) {
                const invItem = await IngredientModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: invId
                });

                if (invItem) {
                    const actualIngId = invItem.ingredientid;
                    const branchStocks = Array.isArray(invItem.branchstocks) ? invItem.branchstocks : [];
                    const branchStockIndex = branchStocks.findIndex(b => Number(b.branchid) === Number(branchid));

                    let currentBalance = 0;
                    let currentCost = 0;

                    if (branchStockIndex >= 0) {
                        currentBalance = Number(branchStocks[branchStockIndex].currentstock) || 0;
                        currentCost = Number(branchStocks[branchStockIndex].costperbaseunit) || 0;
                    }

                    const newBalance = currentBalance + baseQty;

                    // Update weighted cost
                    const costPerBaseUnit = baseQty > 0 ? (itemTotal / baseQty) : currentCost;
                    const updatedAvgCost = newBalance > 0
                        ? ((currentBalance * currentCost) + itemTotal) / newBalance
                        : costPerBaseUnit;

                    if (branchStockIndex >= 0) {
                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualIngId, "branchstocks.branchid": Number(branchid) },
                            {
                                $set: {
                                    "branchstocks.$.currentstock": newBalance,
                                    "branchstocks.$.costperbaseunit": updatedAvgCost
                                }
                            }
                        );
                    } else {
                        const newBranchStock = {
                            branchid: Number(branchid),
                            branchname: branchname.trim(),
                            currency: branchCurrencyName,
                            currencysymbol: branchCurrency,
                            currencyposition: branchCurrencyPosition,
                            decimal: branchDecimal,
                            thousandseparator: branchThousandSep,
                            decimalseparator: branchDecimalSep,
                            currentstock: newBalance,
                            lowstockthreshold: 100,
                            costperbaseunit: updatedAvgCost
                        };
                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualIngId },
                            { $push: { branchstocks: newBranchStock } }
                        );
                    }

                    const ledger = new StockLedgerModel({
                        ownerid: owner.ownerid,
                        fiscalyearid: activeFiscalYear.fiscalyearid,
                        branchid: Number(branchid),
                        ingredientid: invId,
                        ingredientname: ingName || item.ingredientname || invItem.ingredientname,
                        transactiontype: "PURCHASE",
                        quantitychange: baseQty,
                        balanceafter: newBalance,
                        baseunit: invItem.baseunit,
                        referenceno: `Invoice #${invoicenumber}`,
                        reason: `Purchase from ${suppliername}`,
                        createdat: now
                    });
                    await ledger.save();
                }
            }
        }

        const newPurchase = new PurchaseModel({
            ownerid: owner.ownerid,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            purchaseid: PurchaseId,
            invoicenumber: invoicenumber.trim(),
            supplierid: Number(supplierid),
            suppliername: suppliername.trim(),
            branchid: Number(branchid),
            branchname: branchname.trim(),
            purchasedate: purchasedate || now,
            items: parsedItems,
            totalamount: totalAmount,
            currency: branchCurrencyName,
            currencysymbol: branchCurrency,
            currencyposition: branchCurrencyPosition,
            decimal: branchDecimal,
            thousandseparator: branchThousandSep,
            decimalseparator: branchDecimalSep,
            paymentstatus: paymentstatus || "Paid",
            paymentmethod: paymentmethod || "Cash",
            notes: notes || "",
            createdAt: now,
            updatedAt: now
        });

        await newPurchase.save();
        return res.status(201).json({ message: "Stock inward recorded successfully", purchase: newPurchase });
    } catch (error) {
        console.error("Error recording purchase:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_purchase = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const {
            invoicenumber,
            supplierid,
            suppliername,
            branchid,
            branchname,
            purchasedate,
            items,
            paymentstatus,
            paymentmethod,
            notes,
            currency,
            currencysymbol,
            currencyposition,
            decimal,
            thousandseparator,
            decimalseparator
        } = req.body;

        if (!invoicenumber || !supplierid || !branchid || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "Invoice number, supplier, branch, and items are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
        const IngredientModel = ownerDbConnection.model("Ingredient", Inventory, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");
        const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");

        const existingPurchase = await PurchaseModel.findOne({ ownerid: owner.ownerid, _id: req.params.purchaseId });
        if (!existingPurchase) return res.status(404).json({ message: "Purchase not found" });

        const now = new Date().toISOString();
        const wasPaid = String(existingPurchase.paymentstatus || "").trim().toLowerCase() === "paid";
        const isPaid = String(paymentstatus || "").trim().toLowerCase() === "paid";

        // 1. Revert previous stock on old branch IF previous purchase was Paid
        const oldBranchId = Number(existingPurchase.branchid);
        const revertedStockDeltas = new Map();
        if (wasPaid && Array.isArray(existingPurchase.items)) {
            for (const oldItem of existingPurchase.items) {
                const invItemId = Number(oldItem.ingredientid);
                const oldBaseQty = Number(oldItem.baseunitqty) || 0;

                const invItem = await IngredientModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: invItemId
                });

                if (invItem && Array.isArray(invItem.branchstocks)) {
                    const actualOldId = invItem.ingredientid;
                    const bStock = invItem.branchstocks.find(b => Number(b.branchid) === oldBranchId);
                    if (bStock) {
                        const currentBalance = Number(bStock.currentstock) || 0;
                        const newBalance = Math.max(0, currentBalance - oldBaseQty);

                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualOldId, "branchstocks.branchid": oldBranchId },
                            { $set: { "branchstocks.$.currentstock": newBalance } }
                        );

                        const deltaKey = `${oldBranchId}:${actualOldId}`;
                        const existingDelta = revertedStockDeltas.get(deltaKey);
                        revertedStockDeltas.set(deltaKey, {
                            ingredient: invItem,
                            branchId: oldBranchId,
                            branchName: bStock.branchname || existingPurchase.branchname || "",
                            initialStock: existingDelta ? existingDelta.initialStock : currentBalance,
                            finalStock: newBalance,
                            threshold: Number(bStock.lowstockthreshold) || 0,
                        });
                    }
                }
            }
        }

        // 2. Fetch branch details for new branch
        const newBranchId = Number(branchid);
        let branchCurrency = currencysymbol || "";
        let branchCurrencyName = currency || "";
        let branchCurrencyPosition = currencyposition || "";
        let branchDecimal = decimal !== undefined && decimal !== null ? Number(decimal) : 2;
        let branchThousandSep = thousandseparator || ",";
        let branchDecimalSep = decimalseparator || ".";

        try {
            const brDoc = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: newBranchId });
            if (brDoc) {
                if (!branchCurrency) branchCurrency = brDoc.currencysymbol || "";
                if (!branchCurrencyName) branchCurrencyName = brDoc.currency || "";
                if (!branchCurrencyPosition) branchCurrencyPosition = brDoc.currencyposition || "";
                if (decimal === undefined || decimal === null) branchDecimal = brDoc.decimal !== undefined ? Number(brDoc.decimal) : 2;
                if (!thousandseparator) branchThousandSep = brDoc.thousandseparator || ",";
                if (!decimalseparator) branchDecimalSep = brDoc.decimalseparator || ".";
            }
        } catch (err) {
            console.error("Error retrieving branch currency details in update_purchase:", err);
        }

        // 3. Apply new stock (if isPaid) and calculate total
        let totalAmount = 0;
        const parsedItems = [];

        for (const item of items) {
            const purchaseQty = Number(item.purchaseqty) || 0;
            const factor = Number(item.conversionfactor) || 1;
            const baseQty = Number(item.baseunitqty) || (purchaseQty * factor);
            const unitCost = Number(item.unitcost) || 0;
            const itemTotal = Number(item.totalcost) || (purchaseQty * unitCost);
            totalAmount += itemTotal;

            const invId = Number(item.ingredientid);
            const ingName = item.ingredientname || "";

            parsedItems.push({
                ingredientid: invId,
                ingredientname: ingName,
                purchaseunit: item.purchaseunit || "Unit",
                purchaseqty: purchaseQty,
                conversionfactor: factor,
                baseunitqty: baseQty,
                unitcost: unitCost,
                totalcost: itemTotal
            });

            if (isPaid && invId) {
                const invItem = await IngredientModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: invId
                });

                if (invItem) {
                    const actualIngId = invItem.ingredientid;
                    const branchStocks = Array.isArray(invItem.branchstocks) ? invItem.branchstocks : [];
                    const branchStockIndex = branchStocks.findIndex(b => Number(b.branchid) === newBranchId);

                    let currentBalance = 0;
                    let currentCost = 0;

                    if (branchStockIndex >= 0) {
                        currentBalance = Number(branchStocks[branchStockIndex].currentstock) || 0;
                        currentCost = Number(branchStocks[branchStockIndex].costperbaseunit) || 0;
                    }

                    const newBalance = currentBalance + baseQty;

                    const costPerBaseUnit = baseQty > 0 ? (itemTotal / baseQty) : currentCost;
                    const updatedAvgCost = newBalance > 0
                        ? ((currentBalance * currentCost) + itemTotal) / newBalance
                        : costPerBaseUnit;

                    if (branchStockIndex >= 0) {
                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualIngId, "branchstocks.branchid": newBranchId },
                            {
                                $set: {
                                    "branchstocks.$.currentstock": newBalance,
                                    "branchstocks.$.costperbaseunit": updatedAvgCost
                                }
                            }
                        );
                    } else {
                        const newBranchStock = {
                            branchid: newBranchId,
                            branchname: branchname.trim(),
                            currency: branchCurrencyName,
                            currencysymbol: branchCurrency,
                            currencyposition: branchCurrencyPosition,
                            decimal: branchDecimal,
                            thousandseparator: branchThousandSep,
                            decimalseparator: branchDecimalSep,
                            currentstock: newBalance,
                            lowstockthreshold: 100,
                            costperbaseunit: updatedAvgCost
                        };
                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualIngId },
                            { $push: { branchstocks: newBranchStock } }
                        );
                    }

                    const ledger = new StockLedgerModel({
                        ownerid: owner.ownerid,
                        fiscalyearid:existingPurchase.fiscalyearid,
                        branchid: newBranchId,
                        ingredientid: actualIngId,
                        ingredientname: ingName || item.ingredientname || invItem.ingredientname,
                        transactiontype: "PURCHASE_UPDATE",
                        quantitychange: baseQty,
                        balanceafter: newBalance,
                        baseunit: invItem.baseunit,
                        referenceno: `Invoice #${invoicenumber}`,
                        reason: `Updated purchase from ${suppliername}`,
                        createdat: now
                    });
                    await ledger.save();

                    const deltaKey = `${newBranchId}:${actualIngId}`;
                    if (revertedStockDeltas.has(deltaKey)) {
                        revertedStockDeltas.get(deltaKey).finalStock = newBalance;
                    }
                }
            }
        }

        for (const delta of revertedStockDeltas.values()) {
            if (delta.finalStock < delta.initialStock) {
                try {
                    await notifyOwnerOnInventoryStockAlert({
                        owner,
                        ingredient: delta.ingredient,
                        branchId: delta.branchId,
                        branchName: delta.branchName,
                        previousStock: delta.initialStock,
                        currentStock: delta.finalStock,
                        lowStockThreshold: delta.threshold,
                        baseUnit: delta.ingredient?.baseunit || "",
                        adminDb: req.db,
                    });
                } catch (notifyErr) {
                    console.error("[Inventory Notification] Error notifying owner on purchase update:", notifyErr.message || notifyErr);
                }
            }
        }

        // 4. Update the existing purchase record
        existingPurchase.invoicenumber = invoicenumber.trim();
        existingPurchase.supplierid = Number(supplierid);
        existingPurchase.suppliername = suppliername.trim();
        existingPurchase.branchid = newBranchId;
        existingPurchase.branchname = branchname.trim();
        existingPurchase.purchasedate = purchasedate || now;
        existingPurchase.items = parsedItems;
        existingPurchase.totalamount = totalAmount;
        existingPurchase.currency = branchCurrencyName;
        existingPurchase.currencysymbol = branchCurrency;
        existingPurchase.currencyposition = branchCurrencyPosition;
        existingPurchase.decimal = branchDecimal;
        existingPurchase.thousandseparator = branchThousandSep;
        existingPurchase.decimalseparator = branchDecimalSep;
        existingPurchase.paymentstatus = paymentstatus || "Paid";
        existingPurchase.paymentmethod = paymentmethod || "Cash";
        existingPurchase.notes = notes || "";
        existingPurchase.updatedAt = now;

        await existingPurchase.save();

        return res.status(200).json({ message: "Purchase entry updated successfully", purchase: existingPurchase });
    } catch (error) {
        console.error("Error updating purchase:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_purchase = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
        const IngredientModel = ownerDbConnection.model("Ingredient", Inventory, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");

        const purchase = await PurchaseModel.findOne({ ownerid: owner.ownerid, _id: req.params.purchaseId });
        if (!purchase) return res.status(404).json({ message: "Purchase not found" });

        const now = new Date().toISOString();
        const wasPaid = String(purchase.paymentstatus || "").trim().toLowerCase() === "paid";

        // Revert stock for each item in the purchase if it was Paid
        if (wasPaid && Array.isArray(purchase.items)) {
            const branchId = Number(purchase.branchid);
            for (const item of purchase.items) {
                const invId = Number(item.ingredientid);
                const baseQty = Number(item.baseunitqty) || 0;

                const invItem = await IngredientModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: invId
                });

                if (invItem && Array.isArray(invItem.branchstocks)) {
                    const actualDelId = invItem.ingredientid;
                    const bStock = invItem.branchstocks.find(b => Number(b.branchid) === branchId);
                    if (bStock) {
                        const currentBalance = Number(bStock.currentstock) || 0;
                        const newBalance = Math.max(0, currentBalance - baseQty);

                        await IngredientModel.updateOne(
                            { ownerid: owner.ownerid, ingredientid: actualDelId, "branchstocks.branchid": branchId },
                            { $set: { "branchstocks.$.currentstock": newBalance } }
                        );

                        const ledger = new StockLedgerModel({
                            ownerid: owner.ownerid,
                            fiscalyearid: purchase.fiscalyearid,
                            branchid: branchId,
                            ingredientid: actualDelId,
                            ingredientname: item.ingredientname,
                            transactiontype: "PURCHASE_CANCELLED",
                            quantitychange: -baseQty,
                            balanceafter: newBalance,
                            baseunit: invItem.baseunit,
                            referenceno: `Deleted Invoice #${purchase.invoicenumber}`,
                            reason: `Purchase deleted (Invoice #${purchase.invoicenumber})`,
                            createdat: now
                        });
                        await ledger.save();

                        if (baseQty > 0) {
                            try {
                                await notifyOwnerOnInventoryStockAlert({
                                    owner,
                                    ingredient: invItem,
                                    branchId,
                                    branchName: bStock.branchname || purchase.branchname || "",
                                    previousStock: currentBalance,
                                    currentStock: newBalance,
                                    lowStockThreshold: bStock.lowstockthreshold ?? 0,
                                    baseUnit: invItem.baseunit || "",
                                    adminDb: req.db,
                                });
                            } catch (notifyErr) {
                                console.error("[Inventory Notification] Error notifying owner on purchase delete:", notifyErr.message || notifyErr);
                            }
                        }
                    }
                }
            }
        }

        await PurchaseModel.deleteOne({ _id: purchase._id });
        return res.status(200).json({ message: "Purchase entry deleted successfully" });
    } catch (error) {
        console.error("Error deleting purchase:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_purchases,
    edit_purchase,
    add_purchase,
    update_purchase,
    delete_purchase
};