const OrderSchema = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const {
    notifyCustomerOnKotStatusUpdate,
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnOrderItemsCompleted,
    notifyStaffOnKotReady,
    notifyCashiersOnOrderCompleted,
    notifyHeadChefOnItemReady,
} = require("../../../utils/fcmNotificationService");
const { isComboOrUnlimitedItem } = require("../../../utils/dealValidation");
const { evaluateAutoTierMembershipsForOrder } = require("../../../utils/membershipHelpers");
const mongoose = require("mongoose");

const get_dine_in_orders = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const branchId = req.params.branchId;
        const branchQuery = [{ branchid: parseInt(branchId) }, { branchid: String(branchId) }];
        if (!isNaN(Number(branchId))) {
            branchQuery.push({ branchid: Number(branchId) });
        }

        const query = {
            ordertype: "Dine-in",
            $and: [
                { $or: branchQuery },
                { orderstatus: { $nin: ["Delivered", "Cancelled"] } },
                {
                    $or: [
                        { orderstatus: { $ne: "Completed" } },
                        { paymentstatus: { $ne: "Paid" } },
                    ],
                },
            ],
        };

        const orders = await OrderModel.find(query).sort({ createdAt: -1 });

        return res.status(200).json(orders);

    } catch (error) {
        console.log("Error fetching dine-in orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
};


const get_orderdetails = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const order = await OrderModel.findOne({ _id: req.params.orderId });
        if (!order) return res.status(404).json({ message: "No orders found for this employee." });

        // If order status is Cancelled, ensure billing and item amounts are preserved / restored if previously zeroed
        if (order.orderstatus === "Cancelled") {
            let orderNeedsSave = false;
            const dec = Number(order.decimal) || 2;
            let computedSubtotal = 0;

            (order.kotDetails || []).forEach(kot => {
                (kot.kotItems || []).forEach(item => {
                    const itemQty = Number(item.qty ?? item.quantity) || 1;
                    const itemPrice = parseFloat(item.price || 0);
                    const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    const regularAmount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(dec));

                    if (!item.amount || Number(item.amount) === 0) {
                        item.amount = regularAmount;
                        orderNeedsSave = true;
                    }
                    computedSubtotal += (Number(item.amount) || regularAmount);
                });
            });

            if (!order.subtotalprice || Number(order.subtotalprice) === 0 || !order.totalprice || Number(order.totalprice) === 0) {
                if (!order.subtotalprice || Number(order.subtotalprice) === 0) {
                    order.subtotalprice = parseFloat(computedSubtotal.toFixed(dec));
                    orderNeedsSave = true;
                }
                if (!order.totalprice || Number(order.totalprice) === 0) {
                    const totalTax = Number(order.totaltax) || 0;
                    order.totalprice = parseFloat((order.subtotalprice + totalTax).toFixed(dec));
                    orderNeedsSave = true;
                }
            }

            if (orderNeedsSave) {
                order.markModified("kotDetails");
                order.markModified("subtotalprice");
                order.markModified("totalprice");
                await order.save().catch(e => console.log("Error saving restored employee order:", e));
            }
        }

        const orderObj = order.toObject();
        if (order.orderstatus === "Cancelled" && Array.isArray(orderObj.kotDetails)) {
            orderObj.kotDetails = orderObj.kotDetails.map(kot => ({
                ...kot,
                kotItems: (kot.kotItems || []).map(item => {
                    let itemAmt = item.amount;
                    if (!itemAmt || Number(itemAmt) === 0) {
                        const itemQty = Number(item.qty ?? item.quantity) || 1;
                        const itemPrice = parseFloat(item.price || 0);
                        const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                        const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                        itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                    }
                    return {
                        ...item,
                        amount: itemAmt
                    };
                })
            }));
        }

        return res.status(200).json(orderObj);
    } catch (error) {
        console.log("Error fetching order details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateItemStatus = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { orderId, kotNo, itemId, newStatus } = req.body;

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const updatedOwnerOrder = await OrderModel.findOneAndUpdate(
            {
                _id: orderId,
                "kotDetails.kotNo": kotNo,
                "kotDetails.kotItems._id": itemId
            },
            {
                $set: {
                    "kotDetails.$[kotElem].kotItems.$[itemElem].itemStatus": newStatus,
                },
                $push: {
                    "kotDetails.$[kotElem].kotItems.$[itemElem].itemstatusLogs": {
                        newitemStatus: newStatus,
                        updatedAt: new Date().toISOString()
                    }
                }
            },
            {
                arrayFilters: [
                    { "kotElem.kotNo": kotNo },
                    { "itemElem._id": itemId }
                ],
                new: true
            }
        );

        if (!updatedOwnerOrder) {
            console.warn("Owner order, KOT, or Item not found for update. Check provided IDs.");
            return res.status(404).json({ message: "Order, KOT, or Item not found in owner's database." });
        }

        const targetKot = updatedOwnerOrder.kotDetails.find(kot => kot.kotNo == kotNo);
        let kotAutoUpdated = false;

        if (targetKot && targetKot.kotStatus !== 'Cancelled') {
            const activeItems = (targetKot.kotItems || []).filter(
                (item) => String(item?.itemStatus || '').trim().toLowerCase() !== 'cancelled'
            );
            const allItemsCompleted = activeItems.length > 0 && activeItems.every(item => item.itemStatus === 'Completed');

            if (allItemsCompleted && targetKot.kotStatus !== 'Ready to Serve' && targetKot.kotStatus !== 'Completed') {
                targetKot.kotStatus = 'Ready to Serve';
                targetKot.kotstatusLogs.push({
                    newkotStatus: 'Ready to Serve',
                    updatedAt: new Date().toISOString()
                });
                await updatedOwnerOrder.save();
                kotAutoUpdated = true;
                console.log(`KOT #${kotNo} auto-updated to 'Ready to Serve' as all items are completed.`);
            }
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after successful owner update.");
            return res.status(500).json({ message: "Internal server error: Could not connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const targetItem = (targetKot?.kotItems || []).find((item) => String(item?._id) === String(itemId));
        const isDealOrCombo = isComboOrUnlimitedItem(targetItem);
        let updatedCustomerOrder = null;

        if (!isDealOrCombo) {
            updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
                {
                    orderno: updatedOwnerOrder.orderno,
                    customerid: updatedOwnerOrder.customerid,
                    fiscalyearid: updatedOwnerOrder.fiscalyearid,
                    branchid: updatedOwnerOrder.branchid,
                    "items._id": itemId
                },
                {
                    $set: {
                        "items.$.itemStatus": newStatus,
                    },
                },
                { new: true }
            );

            if (!updatedCustomerOrder) {
                console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}, customerid: ${updatedOwnerOrder.customerid}, itemId: ${itemId}) not found or item not updated in customer DB.`);
            }
        } else {
            // For combo/unlimited items, do not update customer database for individual station/item status
            updatedCustomerOrder = await CustomerOrderModel.findOne({
                orderno: updatedOwnerOrder.orderno,
                customerid: updatedOwnerOrder.customerid,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                branchid: updatedOwnerOrder.branchid,
            });
        }

        if (kotAutoUpdated) {
            notifyStaffOnKotReady({
                owner,
                order: updatedOwnerOrder,
                kotNo,
                isCompleted: false,
                actorEmployeeId: req.user?.employeeid || req.body?.employeeId || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on auto-ready KOT:", notifyErr.message || notifyErr);
            });
        }

        if (String(newStatus || "").trim().toLowerCase() === "completed") {
            const completedItem = targetKot?.kotItems?.find((item) => String(item?._id) === String(itemId));
            notifyCustomerOnOrderItemsCompleted({
                order: updatedOwnerOrder,
                customerOrder: updatedCustomerOrder,
                completedItems: completedItem ? [completedItem] : [],
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on waiter item completion:", notifyErr.message || notifyErr);
            });
        } else if (String(newStatus || "").trim().toLowerCase() === "ready to serve") {
            const readyItem = targetKot?.kotItems?.find((item) => String(item?._id) === String(itemId));
            const actorFirst = req.user?.employeefirstname || "";
            const actorLast = req.user?.employeelastname || "";
            const actorName = `${actorFirst} ${actorLast}`.trim() || req.user?.employeename || "";
            notifyHeadChefOnItemReady({
                owner,
                order: updatedOwnerOrder,
                kotNo,
                item: readyItem,
                chefName: actorName || readyItem?.assignedToEmployeeName || "",
                actorEmployeeId: req.user?.employeeid || req.body?.employeeId || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying head chef on item Ready to Serve:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            message: "Item status updated successfully in both databases.",
            ownerOrder: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
            kotAutoUpdated: kotAutoUpdated
        });

    } catch (error) {
        console.log("Error updating item status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateKotStatus = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { newStatus, orderId, kotNo } = req.body;

        if (!ownerId || !orderId || !kotNo || !newStatus) return res.status(400).json({ message: "Missing required parameters." });

        const allowedStatuses = ['Completed'];
        if (!allowedStatuses.includes(newStatus)) return res.status(400).json({ message: `Invalid status provided: ${newStatus}.` });

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const Order = await OrderModel.findOne({ _id: orderId, });
        if (!Order) return res.status(404).json({ message: "POS Order not found." });

        const kotToUpdate = Order.kotDetails.find((kot) => kot.kotNo == kotNo);
        if (!kotToUpdate) return res.status(404).json({ message: "KOT not found within the order." });

        if (newStatus === 'Completed' && kotToUpdate.kotStatus !== 'Ready to Serve') return res.status(400).json({ message: `KOT #${kotNo} cannot be set to Complete from status: ${kotToUpdate.kotStatus}. It must be 'Ready to Serve' first.` });

        kotToUpdate.kotStatus = newStatus;

        kotToUpdate.kotstatusLogs.push({
            newkotStatus: newStatus,
            updatedAt: new Date().toISOString(),
        });

        kotToUpdate.kotItems.forEach(item => {
            if (newStatus === 'Completed' && String(item.itemStatus || '').toLowerCase() !== 'cancelled') {
                item.itemStatus = 'Completed';
                item.itemstatusLogs.push({
                    newitemStatus: 'Completed',
                    updatedAt: new Date().toISOString(),
                });
            }
        });

        await Order.save();

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after successful owner update.");
            return res.status(500).json({ message: "Internal server error: Could not connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const customerOrder = await CustomerOrderModel.findOne({
            orderno: Order.orderno,
            customerid: Order.customerid,
            fiscalyearid: Order.fiscalyearid,
            branchid: Order.branchid,
        });

        if (customerOrder) {
            const allKotItems = (Order.kotDetails || []).flatMap(k => k.kotItems || []);
            const completedKotItemIds = kotToUpdate.kotItems
                .filter(item => item.itemStatus === 'Completed')
                .map(item => item._id.toString());
            customerOrder.items.forEach(customerItem => {
                const custItemIdStr = customerItem._id.toString();

                if (isComboOrUnlimitedItem(customerItem)) {
                    // For combo/unlimited meal items, only mark Completed in customer DB if ALL related KOT items are completed/cancelled
                    const dealGroupId = customerItem.dealGroupId || customerItem.parentDealItemId || custItemIdStr;
                    const relatedKotItems = allKotItems.filter(ki =>
                        String(ki._id) === custItemIdStr ||
                        (ki.dealGroupId && String(ki.dealGroupId) === String(dealGroupId)) ||
                        (ki.parentDealItemId && String(ki.parentDealItemId) === String(dealGroupId)) ||
                        (ki.dealsbundlesid && customerItem.dealsbundlesid && Number(ki.dealsbundlesid) === Number(customerItem.dealsbundlesid))
                    );

                    const allPartsCompleted = relatedKotItems.length > 0 && relatedKotItems.every(ki =>
                        String(ki.itemStatus || '').toLowerCase() === 'completed' ||
                        String(ki.itemStatus || '').toLowerCase() === 'cancelled'
                    );

                    if (allPartsCompleted) {
                        customerItem.itemStatus = 'Completed';
                    }
                } else if (completedKotItemIds.includes(custItemIdStr)) {
                    customerItem.itemStatus = 'Completed';
                }
            });
            await customerOrder.save();
        } else {
            console.warn(`Customer POS Order with ID ${orderId} not found. KOT status updated only in owner's POS.`);
        }

        if (String(newStatus || "").trim().toLowerCase() === "completed") {
            notifyStaffOnKotReady({
                owner,
                order: Order,
                kotNo,
                isCompleted: true,
                actorEmployeeId: req.user?.employeeid || req.body?.employeeId || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on KOT completion:", notifyErr.message || notifyErr);
            });

            notifyCustomerOnKotStatusUpdate({
                order: Order,
                customerOrder,
                kot: kotToUpdate,
                kotStatus: "Completed",
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on waiter KOT completion:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({ message: `KOT #${kotNo} status updated to ${newStatus}.`, updatedKot: kotToUpdate });

    } catch (error) {
        console.log("Error updating KOT status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const complete_order = async (req, res) => {
    try {
        const { orderId, ownerId } = req.params;

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const TableModel = ownerDbConnection.model("Table", Table);

        const orderToComplete = await OrderModel.findById(orderId);
        if (!orderToComplete) return res.status(404).json({ message: "Order not found." });
        const wasAlreadyCompleted = String(orderToComplete.orderstatus || "").trim().toLowerCase() === "completed";

        const kotDetails = orderToComplete.kotDetails || [];
        if (kotDetails.length === 0) {
            return res.status(400).json({ message: "Cannot complete order: No KOTs found on this order." });
        }

        const activeKots = kotDetails.filter(
            (kot) => String(kot?.kotStatus || '').trim().toLowerCase() !== 'cancelled'
        );
        const allKotsReadyToServeOrCompleted =
            activeKots.length > 0 &&
            activeKots.every(
                kot => kot.kotStatus === 'Ready to Serve' || kot.kotStatus === 'Completed'
            );
        if (!allKotsReadyToServeOrCompleted) {
            return res.status(400).json({ message: "Cannot complete order: Not all KOTs are 'Ready to Serve'. Kitchen must finish all KOTs first." });
        }

        const completedAt = new Date().toISOString();
        kotDetails.forEach((kot) => {
            if (kot.kotStatus !== 'Ready to Serve') return;

            kot.kotStatus = 'Completed';
            kot.kotstatusLogs.push({
                newkotStatus: 'Completed',
                updatedAt: completedAt,
            });

            kot.kotItems.forEach((item) => {
                if (String(item.itemStatus || '').toLowerCase() !== 'cancelled') {
                    item.itemStatus = 'Completed';
                    item.itemstatusLogs.push({
                        newitemStatus: 'Completed',
                        updatedAt: completedAt,
                    });
                }
            });
        });
        await orderToComplete.save();

        const updatedOwnerOrder = await OrderModel.findOneAndUpdate(
            { _id: orderId },
            {
                $set: {
                    orderstatus: "Completed",
                    updatedAt: new Date().toISOString()
                },
                $push: {
                    statusLogs: {
                        newStatus: "Completed",
                        updatedAt: new Date().toISOString()
                    }
                }
            },
            { new: true }
        );

        if (!updatedOwnerOrder) return res.status(404).json({ message: "Order not found or could not be updated in owner's database." });

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after successful owner update.");
            return res.status(500).json({ message: "Internal server error: Could not connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const customerOrder = await CustomerOrderModel.findOne({
            orderno: updatedOwnerOrder.orderno,
            customerid: updatedOwnerOrder.customerid,
            fiscalyearid: updatedOwnerOrder.fiscalyearid,
            branchid: updatedOwnerOrder.branchid,
        });

        if (customerOrder) {
            customerOrder.items.forEach((customerItem) => {
                if (customerItem.itemStatus !== 'Completed') customerItem.itemStatus = 'Completed';
            });

            const aggregatedItemsMap = new Map();

            customerOrder.items.forEach(item => {
                const sortedAddons = item.addons
                    .map(addon => ({ addonname: addon.addonname, addonprice: addon.addonprice }))
                    .sort((a, b) => a.addonname.localeCompare(b.addonname));

                const itemKey = `${item.itemname}|${JSON.stringify(sortedAddons)}|${item.specialInstructions || ''}`;

                if (aggregatedItemsMap.has(itemKey)) {
                    const existingItem = aggregatedItemsMap.get(itemKey);
                    existingItem.qty += item.qty;
                    existingItem.amount += item.amount;
                } else {
                    aggregatedItemsMap.set(itemKey, item.toObject());
                }
            });

            customerOrder.items = Array.from(aggregatedItemsMap.values());

            customerOrder.orderstatus = "Completed";
            customerOrder.updatedAt = new Date().toISOString();
            customerOrder.statusLogs.push({
                newStatus: "Completed",
                updatedAt: new Date().toISOString()
            });

            await customerOrder.save();
        } else {
            console.log(`Customer order (orderno: ${updatedOwnerOrder.orderno}, customerid: ${updatedOwnerOrder.customerid}) not found or could not be updated in customer DB.`);
        }

        const tableIds = (updatedOwnerOrder.areatabledetails || []).flatMap(area =>
            (area.tables || []).map(t => t.tableid)
        );
        if (tableIds.length > 0) {
            await TableModel.updateMany(
                { branchid: updatedOwnerOrder.branchid, tableid: { $in: tableIds } },
                { availiblity: "Clearing" }
            );
        }

        if (!wasAlreadyCompleted) {
            const actorEmployeeId = req.user?.employeeid || req.body?.employeeId || null;
            const actorFirst = req.user?.employeefirstname || "";
            const actorLast = req.user?.employeelastname || "";
            const actorName = `${actorFirst} ${actorLast}`.trim() || req.user?.employeename || "";

            notifyCashiersOnOrderCompleted({
                owner,
                order: updatedOwnerOrder,
                actorEmployeeId,
                actorName,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying cashiers on order completion:", notifyErr.message || notifyErr);
            });

            notifyCustomerOnOrderCompletion({
                order: updatedOwnerOrder,
                customerOrder,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on employee order completion:", notifyErr.message || notifyErr);
            });

            evaluateAutoTierMembershipsForOrder({
                ownerDbConnection,
                owner,
                order: updatedOwnerOrder,
                customerDb: customerDbConnection,
            }).catch((tierErr) => {
                console.error("[AutoTier] Error evaluating tier on employee order completion:", tierErr.message || tierErr);
            });

            const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
            const { creditLoyaltyPointsIfEligible } = require("../../../utils/rewardValidator");
            const { creditCashbackIfEligible } = require("../../../utils/cashbackValidator");
            resolveAdminConnection(req)
                .then((resolvedAdminDb) => Promise.allSettled([
                    creditLoyaltyPointsIfEligible({
                        ownerDbConnection,
                        adminDb: resolvedAdminDb,
                        owner,
                        order: updatedOwnerOrder,
                        customerDb: customerDbConnection,
                    }),
                    creditCashbackIfEligible({
                        ownerDbConnection,
                        adminDb: resolvedAdminDb,
                        owner,
                        order: updatedOwnerOrder,
                        customerDb: customerDbConnection,
                    }),
                ]))
                .catch((earnErr) => {
                    console.error("[Loyalty/Cashback] Error crediting on employee order completion:", earnErr?.message || earnErr);
                });
        }

        return res.status(200).json({ message: "Order completed successfully in both databases." });

    } catch (error) {
        console.log("Error completing order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_table_to_order = async (req, res) => {
    try {
        const { ownerId, branchId, orderId, tableId } = req.params;

        let ownerQuery;
        if (!isNaN(Number(ownerId))) {
            ownerQuery = { ownerid: Number(ownerId) };
        } else if (mongoose.Types.ObjectId.isValid(ownerId)) {
            ownerQuery = { _id: ownerId };
        } else {
            ownerQuery = { ownerid: ownerId };
        }

        const owner = await Owner(req.db).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const TableModel = ownerDbConnection.model("Table", Table);
        const BranchModel = ownerDbConnection.model("Branch", Branch);

        const branch = await BranchModel.findOne({ branchid: parseInt(branchId) });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        let orderQuery;
        if (mongoose.Types.ObjectId.isValid(orderId)) {
            orderQuery = { _id: orderId };
        } else if (!isNaN(Number(orderId))) {
            orderQuery = { orderno: Number(orderId) };
        } else {
            orderQuery = { _id: orderId };
        }

        const order = await OrderModel.findOne(orderQuery);
        if (!order) return res.status(404).json({ message: "Order not found" });

        if (order.branchid !== branch.branchid) {
            return res.status(400).json({ message: "Branch does not match order. Cannot add table to this order" });
        }

        let tableQuery;
        if (mongoose.Types.ObjectId.isValid(tableId)) {
            tableQuery = { _id: tableId };
        } else if (!isNaN(Number(tableId))) {
            tableQuery = { tableid: Number(tableId) };
        } else {
            tableQuery = { _id: tableId };
        }

        const tableDoc = await TableModel.findOne(tableQuery);
        if (!tableDoc) return res.status(404).json({ message: "Table not found" });

        const tableAlreadyInOrder = (order.areatabledetails || []).some(area => (area.tables || []).some(t => t.tableid === tableDoc.tableid));
        if (tableAlreadyInOrder) {
            console.log("This table is already added to the order")
            return res.status(400).json({ message: "This table is already added to the order" });
        }

        if (tableDoc.availiblity !== "Available") return res.status(400).json({ message: "Table is not available for ordering. Please select another table" });

        if (tableDoc.branchid !== order.branchid) {
            return res.status(400).json({ message: "Table does not belong to the same branch as the order. Cannot add table" });
        }

        const tableEntry = { tableid: tableDoc.tableid, tableno: tableDoc.tableno };
        let areatabledetails = order.areatabledetails && order.areatabledetails.length > 0
            ? order.areatabledetails.map(a => ({ ...(a.toObject ? a.toObject() : a) }))
            : [];

        const existingAreaIndex = areatabledetails.findIndex(a => a.areaid === tableDoc.areaid);
        if (existingAreaIndex >= 0) {
            const area = areatabledetails[existingAreaIndex];
            const tables = area.tables || [];
            const tableAlreadyExists = tables.some(t => t.tableid === tableDoc.tableid);
            if (!tableAlreadyExists) {
                areatabledetails[existingAreaIndex].tables = [...tables, tableEntry];
            }
        } else {
            areatabledetails.push({
                areaid: tableDoc.areaid,
                areaname: tableDoc.areaname,
                tables: [tableEntry]
            });
        }

        const updatedOwnerOrder = await OrderModel.findByIdAndUpdate(
            order._id,
            {
                $set: {
                    areatabledetails,
                    updatedAt: new Date().toISOString()
                }
            },
            { new: true }
        );

        if (!updatedOwnerOrder) return res.status(404).json({ message: "Order could not be updated in owner's database." });

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            return res.status(500).json({ message: "Failed to connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
            {
                orderno: order.orderno,
                customerid: order.customerid,
                fiscalyearid: order.fiscalyearid,
                branchid: order.branchid
            },
            {
                $set: {
                    areatabledetails,
                    updatedAt: new Date().toISOString()
                }
            },
            { new: true }
        );

        if (!updatedCustomerOrder) {
            console.warn(`Customer order (orderno: ${order.orderno}) not found. Owner order updated.`);
        }

        await TableModel.findByIdAndUpdate(tableDoc._id, { availiblity: "Occupied", });

        return res.status(200).json({
            message: "Table added to order successfully.",
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder
        });

    } catch (error) {
        console.log("Error adding table to order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_dine_in_orders, get_orderdetails, updateItemStatus, updateKotStatus, complete_order, add_table_to_order };