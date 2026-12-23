const StockTransfer = require("../../../models/Owner/Inventory/stocktransfer-model");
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

const get_transfers = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.StockTransfer || ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");

        const query = { ownerid: owner.ownerid };

        const fy = selectedFiscalYear;
        if (fy) {
            const fyId = parseInt(fy);
            if (!isNaN(fyId)) query.fiscalyearid = fyId;
        }

        const br = selectedBranch;
        if (br) {
            const bId = parseInt(br);
            if (!isNaN(bId)) {
                query.$or = [{ frombranchid: bId }, { tobranchid: bId }, { branchid: bId }];
            }
        }

        const result = await paginateQuery(TransferModel, req.query, {
            baseFilter: query,
            searchFields: ["transferno", "frombranchname", "tobranchname", "status", "createdby", "transferdate"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching transfers:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const { frombranchid, frombranchname, tobranchid, tobranchname, items, notes, createdby } = req.body;
        if (!frombranchid || !tobranchid || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "From Branch, To Branch, and items are required" });
        }
        if (Number(frombranchid) === Number(tobranchid)) {
            return res.status(400).json({ message: "From Branch and To Branch cannot be the same" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");
        const FiscalyearModel = ownerDbConnection.model("FiscalYear", FiscalYear, "fiscalyears");

        const activeFiscalYear = await FiscalyearModel.findOne({
            ownerid: owner.ownerid,
            status: { $regex: /^active$/i }
        });

        if (!activeFiscalYear) {
            return res.status(400).json({ message: "Fiscal Year is Not found" });
        }

        const maxTransferId = await TransferModel.findOne({ ownerid: owner.ownerid }).sort({ transferid: -1 });
        const TransferId = maxTransferId ? parseInt(maxTransferId.transferid) + 1 : 1;
        const transferno = `TRF-${Date.now().toString().slice(-6)}`;
        const now = new Date().toISOString();
        const actor = getActorName(req, createdby, owner);

        // Transfer is created with "Pending" status (no stock deducted until Dispatched)
        const newTransfer = new TransferModel({
            ownerid: owner.ownerid,
            transferid: TransferId,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            transferno,
            frombranchid: Number(frombranchid),
            frombranchname: frombranchname || "",
            tobranchid: Number(tobranchid),
            tobranchname: tobranchname || "",
            items: items.map(i => ({
                ingredientid: Number(i.ingredientid),
                ingredientname: i.ingredientname || "",
                quantity: Number(i.quantity) || 0,
                baseunit: i.baseunit
            })),
            status: "Pending",
            createdby: actor,
            statushistory: [
                {
                    status: "Pending",
                    createdat: now,
                    createdby: actor
                }
            ],
            notes: notes || "",
            createdAt: now,
            updatedAt: now
        });

        await newTransfer.save();
        return res.status(201).json({ message: "Stock transfer created successfully", transfer: newTransfer });
    } catch (error) {
        console.error("Error creating transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const dispatch_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");
        const InventoryItemModel = ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });
        if (!transfer) return res.status(404).json({ message: "Transfer not found" });
        if (transfer.status !== "Pending") {
            return res.status(400).json({ message: `Cannot dispatch transfer with status: ${transfer.status}` });
        }

        const now = new Date().toISOString();

        // Deduct from Source Branch upon Dispatch
        for (const item of (transfer.items || [])) {
            const qty = Number(item.quantity) || 0;
            const ingId = Number(item.ingredientid);
            const ingName = item.ingredientname || "";
            const invItem = await InventoryItemModel.findOne({
                ownerid: owner.ownerid,
                ingredientid: ingId,
                "branchstocks.branchid": Number(transfer.frombranchid)
            });

            if (invItem) {
                const bStock = invItem.branchstocks.find(b => b.branchid === Number(transfer.frombranchid));
                const currentBalance = bStock ? Number(bStock.currentstock) || 0 : 0;
                const newBalance = currentBalance - qty;

                await InventoryItemModel.updateOne(
                    { ownerid: owner.ownerid, ingredientid: ingId, "branchstocks.branchid": Number(transfer.frombranchid) },
                    { $set: { "branchstocks.$.currentstock": newBalance } }
                );

                const ledger = new StockLedgerModel({
                    ownerid: owner.ownerid,
                    fiscalyearid:transfer.fiscalyearid,
                    branchid: Number(transfer.frombranchid),
                    ingredientid: ingId,
                    ingredientname: ingName || invItem.ingredientname,
                    transactiontype: "TRANSFER_OUT",
                    quantitychange: -qty,
                    balanceafter: newBalance,
                    baseunit: item.baseunit,
                    referenceno: `#${transfer.transferno} to ${transfer.tobranchname}`,
                    reason: "Branch transfer dispatch",
                    createdat: now
                });
                await ledger.save();

                if (qty > 0) {
                    try {
                        await notifyOwnerOnInventoryStockAlert({
                            owner,
                            ingredient: invItem,
                            branchId: Number(transfer.frombranchid),
                            branchName: transfer.frombranchname || bStock?.branchname || "",
                            previousStock: currentBalance,
                            currentStock: newBalance,
                            lowStockThreshold: bStock?.lowstockthreshold ?? 0,
                            baseUnit: item.baseunit || invItem.baseunit,
                            adminDb: req.db,
                        });
                    } catch (notifyErr) {
                        console.error("[Inventory Notification] Error notifying owner on transfer dispatch:", notifyErr.message || notifyErr);
                    }
                }
            }
        }

        const actor = getActorName(req, req.body && (req.body.dispatchedby || req.body.createdby), owner);

        transfer.status = "Dispatched";
        if (!transfer.statushistory) transfer.statushistory = [];
        transfer.statushistory.push({
            status: "Dispatched",
            createdat: now,
            createdby: actor
        });
        transfer.updatedAt = now;
        await transfer.save();

        return res.status(200).json({ message: "Stock transfer dispatched successfully", transfer });
    } catch (error) {
        console.error("Error dispatching transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const receive_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");
        const InventoryItemModel = ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });
        if (!transfer) return res.status(404).json({ message: "Transfer not found" });
        if (transfer.status !== "Dispatched") {
            return res.status(400).json({ message: `Cannot receive transfer with status: ${transfer.status}. Transfer must be dispatched first.` });
        }

        const now = new Date().toISOString();
        const incomingItems = req.body && Array.isArray(req.body.items) ? req.body.items : [];

        let totalReceivedQty = 0;
        let totalRejectedQty = 0;

        for (const item of (transfer.items || [])) {
            const dispatchedQty = Number(item.quantity) || 0;
            const ingId = Number(item.ingredientid);
            const ingName = item.ingredientname || "";

            const inc = incomingItems.find(i => Number(i.ingredientid) === ingId);
            let receivedQty = dispatchedQty;
            let rejectedQty = 0;
            let rejectReason = "";

            if (inc) {
                receivedQty = Number(inc.receivedquantity);
                if (isNaN(receivedQty) || receivedQty < 0) receivedQty = 0;
                if (receivedQty > dispatchedQty) receivedQty = dispatchedQty;
                rejectedQty = dispatchedQty - receivedQty;
                rejectReason = inc.rejectreason || "";
            }

            item.receivedquantity = receivedQty;
            item.rejectedquantity = rejectedQty;
            item.rejectreason = rejectReason;
            item.itemstatus = receivedQty === dispatchedQty
                ? "Received"
                : (receivedQty === 0 ? "Rejected" : "Partially Received");

            totalReceivedQty += receivedQty;
            totalRejectedQty += rejectedQty;

            // 1. Increment received quantity at Destination Branch
            if (receivedQty > 0) {
                const destInvItem = await InventoryItemModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: ingId,
                    "branchstocks.branchid": Number(transfer.tobranchid)
                });

                if (destInvItem) {
                    const bStock = destInvItem.branchstocks.find(b => b.branchid === Number(transfer.tobranchid));
                    const currentBalance = bStock ? Number(bStock.currentstock) || 0 : 0;
                    const newBalance = currentBalance + receivedQty;

                    await InventoryItemModel.updateOne(
                        { ownerid: owner.ownerid, ingredientid: ingId, "branchstocks.branchid": Number(transfer.tobranchid) },
                        { $set: { "branchstocks.$.currentstock": newBalance } }
                    );

                    const ledger = new StockLedgerModel({
                        ownerid: owner.ownerid,
                        fiscalyearid:transfer.fiscalyearid,
                        branchid: Number(transfer.tobranchid),
                        ingredientid: ingId,
                        ingredientname: ingName || (destInvItem ? destInvItem.ingredientname : ""),
                        transactiontype: "TRANSFER_IN",
                        quantitychange: receivedQty,
                        balanceafter: newBalance,
                        baseunit: item.baseunit,
                        referenceno: `#${transfer.transferno} from ${transfer.frombranchname}`,
                        reason: "Branch transfer received",
                        createdat: now
                    });
                    await ledger.save();
                }
            }

            // 2. Return rejected quantity back to Source Branch (since it was deducted on dispatch)
            if (rejectedQty > 0) {
                const srcInvItem = await InventoryItemModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: ingId,
                    "branchstocks.branchid": Number(transfer.frombranchid)
                });

                if (srcInvItem) {
                    const bStock = srcInvItem.branchstocks.find(b => b.branchid === Number(transfer.frombranchid));
                    const currentBalance = bStock ? Number(bStock.currentstock) || 0 : 0;
                    const newBalance = currentBalance + rejectedQty;

                    await InventoryItemModel.updateOne(
                        { ownerid: owner.ownerid, ingredientid: ingId, "branchstocks.branchid": Number(transfer.frombranchid) },
                        { $set: { "branchstocks.$.currentstock": newBalance } }
                    );

                    const ledger = new StockLedgerModel({
                        ownerid: owner.ownerid,
                        fiscalyearid:transfer.fiscalyearid,
                        branchid: Number(transfer.frombranchid),
                        ingredientid: ingId,
                        ingredientname: ingName || (srcInvItem ? srcInvItem.ingredientname : ""),
                        transactiontype: "TRANSFER_IN",
                        quantitychange: rejectedQty,
                        balanceafter: newBalance,
                        baseunit: item.baseunit,
                        referenceno: `#${transfer.transferno} rejected return`,
                        reason: `Rejected transfer stock return from ${transfer.tobranchname}${rejectReason ? ': ' + rejectReason : ''}`,
                        createdat: now
                    });
                    await ledger.save();
                }
            }
        }

        const actor = getActorName(req, req.body && (req.body.receivedby || req.body.createdby), owner);

        let finalStatus = "Received";
        if (totalReceivedQty === 0 && totalRejectedQty > 0) {
            finalStatus = "Rejected";
        }

        transfer.status = finalStatus;
        if (!transfer.statushistory) transfer.statushistory = [];
        transfer.statushistory.push({
            status: finalStatus,
            createdat: now,
            createdby: actor
        });
        transfer.updatedAt = now;
        await transfer.save();

        return res.status(200).json({
            message: finalStatus === "Rejected"
                ? "All items in stock transfer were rejected and returned to source branch"
                : (totalRejectedQty > 0
                    ? "Stock transfer received with partial items. Rejected items returned to source branch."
                    : "Stock transfer received successfully"),
            transfer
        });
    } catch (error) {
        console.error("Error receiving transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_transfer = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");
        const InventoryItemModel = ownerDbConnection.model("InventoryItem", InventoryItem, "ingredients");
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });
        if (!transfer) return res.status(404).json({ message: "Transfer not found" });
        if (transfer.status === "Received") {
            return res.status(400).json({ message: "Cannot cancel a transfer that is already received" });
        }
        if (transfer.status === "Cancelled") {
            return res.status(400).json({ message: "Transfer is already cancelled" });
        }
        if (transfer.status === "Rejected") {
            return res.status(400).json({ message: "Cannot cancel a transfer that is already rejected" });
        }

        const now = new Date().toISOString();

        // If transfer was already dispatched, return deducted stock back to the source branch
        if (transfer.status === "Dispatched") {
            for (const item of (transfer.items || [])) {
                const qty = Number(item.quantity) || 0;
                const ingId = Number(item.ingredientid);
                const ingName = item.ingredientname || "";
                const invItem = await InventoryItemModel.findOne({
                    ownerid: owner.ownerid,
                    ingredientid: ingId,
                    "branchstocks.branchid": Number(transfer.frombranchid)
                });

                if (invItem) {
                    const bStock = invItem.branchstocks.find(b => b.branchid === Number(transfer.frombranchid));
                    const currentBalance = bStock ? Number(bStock.currentstock) || 0 : 0;
                    const newBalance = currentBalance + qty;

                    await InventoryItemModel.updateOne(
                        { ownerid: owner.ownerid, ingredientid: ingId, "branchstocks.branchid": Number(transfer.frombranchid) },
                        { $set: { "branchstocks.$.currentstock": newBalance } }
                    );

                    const ledger = new StockLedgerModel({
                        ownerid: owner.ownerid,
                        fiscalyearid:transfer.fiscalyearid,
                        branchid: Number(transfer.frombranchid),
                        ingredientid: ingId,
                        ingredientname: ingName || (invItem ? invItem.ingredientname : ""),
                        transactiontype: "TRANSFER_IN",
                        quantitychange: qty,
                        balanceafter: newBalance,
                        baseunit: item.baseunit,
                        referenceno: `#${transfer.transferno} cancelled`,
                        reason: "Cancelled transfer stock return",
                        createdat: now
                    });
                    await ledger.save();
                }
            }
        }

        const actor = getActorName(req, req.body && (req.body.cancelledby || req.body.createdby), owner);

        transfer.status = "Cancelled";
        if (!transfer.statushistory) transfer.statushistory = [];
        transfer.statushistory.push({
            status: "Cancelled",
            createdat: now,
            createdby: actor
        });
        transfer.updatedAt = now;
        await transfer.save();

        return res.status(200).json({ message: "Stock transfer cancelled successfully", transfer });
    } catch (error) {
        console.error("Error cancelling transfer:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_transfer_detail = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.StockTransfer || ownerDbConnection.model("StockTransfer", StockTransfer, "stocktransfers");

        const transfer = await TransferModel.findOne({ ownerid: owner.ownerid, _id: req.params.transferId });
        if (!transfer) return res.status(404).json({ message: "Transfer not found" });

        return res.status(200).json(transfer);
    } catch (error) {
        console.error("Error fetching transfer details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_transfers,
    get_transfer_detail,
    create_transfer,
    dispatch_transfer,
    receive_transfer,
    cancel_transfer
};