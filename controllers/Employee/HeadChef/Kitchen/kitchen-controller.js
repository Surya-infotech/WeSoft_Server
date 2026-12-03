const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const EmployeeSchema = require("../../../../models/Owner/Main/employee-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
const {
    notifyChefOnKotAssignment,
    notifyCustomerOnKotStatusUpdate,
    notifyStaffOnKotReady,
} = require("../../../../utils/fcmNotificationService");
const { isComboOrUnlimitedItem } = require("../../../../utils/dealValidation");

const getAllKotOrders = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
        const allOrders = await OrderModel.find({
            branchid: req.params.branchId,
            orderstatus: { $nin: ["Completed", "Delivered", "Cancelled"] },
            createdAt: { $gte: cutoffIso }
        }).sort({ orderno: -1 }).lean();

        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchQuery = [{ branchid: req.params.branchId }, { branchid: String(req.params.branchId) }];
        if (!isNaN(Number(req.params.branchId))) {
            branchQuery.push({ branchid: Number(req.params.branchId) });
        }
        const branchSetting = await BranchSettingModel.findOne({ $or: branchQuery });
        const assignToChef = branchSetting ? (branchSetting.assigntochef === true) : false;
        const serverTime = new Date().toISOString();
        return res.status(200).json({ allOrders, assignToChef, branchSetting, serverTime });
    } catch (error) {
        console.log("Error fetching all KOT orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const updateKotStatus = async (req, res) => {
    try {
        const { ownerId, branchId, orderId, kotNo } = req.params;
        const { newStatus } = req.body;

        if (!ownerId || !branchId || !orderId || !kotNo || !newStatus) return res.status(400).json({ message: "Missing required parameters (ownerId, branchId, orderId, kotNo, or newStatus)." });

        const allowedStatuses = ['Confirmed', 'Running', 'Ready to Serve', 'Completed'];
        if (!allowedStatuses.includes(newStatus)) return res.status(400).json({ message: `Invalid status provided: ${newStatus}.` });

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const Order = await OrderModel.findOne({ _id: orderId, branchid: branchId, });
        if (!Order) return res.status(404).json({ message: "POS Order not found." });

        if (Order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cannot update KOT for a cancelled order." });
        }

        const kotToUpdate = Order.kotDetails.find((kot) => kot.kotNo == kotNo);
        if (!kotToUpdate) return res.status(404).json({ message: "KOT not found within the order." });

        if (newStatus === 'Confirmed' && kotToUpdate.kotStatus !== 'Open') return res.status(400).json({ message: `KOT #${kotNo} cannot be confirmed from status: ${kotToUpdate.kotStatus}.` });
        if (newStatus === 'Running' && kotToUpdate.kotStatus !== 'Confirmed') return res.status(400).json({ message: `KOT #${kotNo} cannot be set to Running from status: ${kotToUpdate.kotStatus}.` });
        if (newStatus === 'Ready to Serve' && kotToUpdate.kotStatus !== 'Running') return res.status(400).json({ message: `KOT #${kotNo} cannot be set to Ready to Serve from status: ${kotToUpdate.kotStatus}.` });
        if (newStatus === 'Completed' && kotToUpdate.kotStatus !== 'Ready to Serve') return res.status(400).json({ message: `KOT #${kotNo} cannot be set to Completed from status: ${kotToUpdate.kotStatus}.` });

        const now = new Date().toISOString();
        const isTakeawayReadyToServe =
            String(Order.ordertype || "").trim().toLowerCase() === "takeaway" && newStatus === "Ready to Serve";
        const isKotCompleted = newStatus === "Completed" || isTakeawayReadyToServe;

        kotToUpdate.kotstatusLogs.push({
            newkotStatus: newStatus,
            updatedAt: now,
        });

        if (isKotCompleted) {
            kotToUpdate.kotStatus = "Completed";
            if (isTakeawayReadyToServe) {
                kotToUpdate.kotstatusLogs.push({
                    newkotStatus: "Completed",
                    updatedAt: now,
                });
            }

            kotToUpdate.kotItems.forEach((item) => {
                if (String(item.itemStatus || "").toLowerCase() !== "cancelled") {
                    item.itemStatus = "Completed";
                    item.itemstatusLogs.push({
                        newitemStatus: "Completed",
                        updatedAt: now,
                    });
                }
            });
        } else {
            kotToUpdate.kotStatus = newStatus;
        }

        const chefFirst = req.user?.employeefirstname || "";
        const chefLast = req.user?.employeelastname || "";
        const chefName = `${chefFirst} ${chefLast}`.trim() || req.user?.employeename || "Chef";

        let shouldSyncCustomerOrderStatus = false;
        if (newStatus === "Confirmed" && Order.orderstatus === "Pending") {
            Order.orderstatus = "Preparing";
            Order.statusLogs.push({
                newStatus: "Preparing",
                updatedByEmployeeName: chefName,
                updatedAt: now,
            });
            Order.updatedAt = now;
            shouldSyncCustomerOrderStatus = true;
        }

        await Order.save();

        if (shouldSyncCustomerOrderStatus) {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
                    {
                        orderno: Order.orderno,
                        customerid: Order.customerid,
                        fiscalyearid: Order.fiscalyearid,
                        branchid: Order.branchid,
                        orderstatus: "Pending",
                    },
                    {
                        $set: {
                            orderstatus: "Preparing",
                            updatedAt: now,
                        },
                        $push: {
                            statusLogs: {
                                newStatus: "Preparing",
                                updatedByEmployeeName: chefName,
                                updatedAt: now,
                            },
                        },
                    },
                    { new: true }
                );

                if (!updatedCustomerOrder) {
                    console.warn(`Customer order (orderno: ${Order.orderno}) not found or not in Pending when setting Preparing.`);
                }
            } else {
                console.log("Failed to connect to customer database for order status update.");
            }
        }

        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;

        if (isKotCompleted) {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                syncedCustomerDb = customerDbConnection;
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const customerOrder = await CustomerOrderModel.findOne({
                    orderno: Order.orderno,
                    customerid: Order.customerid,
                    fiscalyearid: Order.fiscalyearid,
                    branchid: Order.branchid,
                });

                if (customerOrder) {
                    const allKotItems = (Order.kotDetails || []).flatMap((k) => k.kotItems || []);
                    const completedItemIds = kotToUpdate.kotItems.map((item) => item._id.toString());
                    customerOrder.items.forEach((customerItem) => {
                        const custItemIdStr = customerItem._id.toString();

                        if (isComboOrUnlimitedItem(customerItem)) {
                            // For combo/unlimited meal items, only mark Completed in customer DB if ALL related KOT items are completed/cancelled
                            const dealGroupId = customerItem.dealGroupId || customerItem.parentDealItemId || custItemIdStr;
                            const relatedKotItems = allKotItems.filter((ki) =>
                                String(ki._id) === custItemIdStr ||
                                (ki.dealGroupId && String(ki.dealGroupId) === String(dealGroupId)) ||
                                (ki.parentDealItemId && String(ki.parentDealItemId) === String(dealGroupId)) ||
                                (ki.dealsbundlesid && customerItem.dealsbundlesid && Number(ki.dealsbundlesid) === Number(customerItem.dealsbundlesid))
                            );

                            const allPartsCompleted = relatedKotItems.length > 0 && relatedKotItems.every((ki) =>
                                String(ki.itemStatus || "").toLowerCase() === "completed" ||
                                String(ki.itemStatus || "").toLowerCase() === "cancelled"
                            );

                            if (allPartsCompleted) {
                                customerItem.itemStatus = "Completed";
                            }
                        } else if (completedItemIds.includes(custItemIdStr)) {
                            customerItem.itemStatus = "Completed";
                        }
                    });
                    await customerOrder.save();
                    syncedCustomerOrder = customerOrder;
                }
            }
        }

        const responseMessage = `KOT #${kotNo} status updated to ${newStatus}.`;

        if (newStatus === "Ready to Serve" || isKotCompleted) {
            notifyStaffOnKotReady({
                owner,
                order: Order,
                kotNo,
                isCompleted: isKotCompleted,
                actorEmployeeId: req.user?.employeeid || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on KOT ready:", notifyErr.message || notifyErr);
            });

            notifyCustomerOnKotStatusUpdate({
                order: Order,
                customerOrder: syncedCustomerOrder,
                kot: kotToUpdate,
                kotStatus: kotToUpdate.kotStatus || newStatus,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on Head Chef KOT ready:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({ message: responseMessage, updatedKot: kotToUpdate });

    } catch (error) {
        console.log("Error updating KOT status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getChefEmployees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) return res.status(400).json({ message: "Owner ID and Branch ID are required." });
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const EmployeeModel = ownerDbConnection.model("Employee", EmployeeSchema);

        const chefs = await EmployeeModel.find({ ownerid: ownerId, branchid: branchId, role: "Chef", status: true, availabilitystatus: "Active" }, {
            employeeid: 1,
            empid: 1,
            employeefirstname: 1,
            employeelastname: 1,
            phone: 1,
            email: 1,
            profileurl: 1,
        });

        if (!chefs) return res.status(404).json({ message: "No active chefs found for this branch." });

        return res.status(200).json({ chefs });

    } catch (error) {
        console.log("Error fetching chef employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assignKotToChef = async (req, res) => {
    try {
        const { ownerId, branchId, orderId, kotNo } = req.params;
        const { employeeId: assignedToEmployeeIdFromParams } = req.body;

        if (!ownerId || !branchId || !orderId || !kotNo || !assignedToEmployeeIdFromParams) {
            return res.status(400).json({ message: "Missing required parameters for KOT assignment (ownerId, branchId, orderId, kotNo, or employeeId in body)." });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const EmployeeModel = ownerDbConnection.model("Employee", EmployeeSchema);

        const employee = await EmployeeModel.findOne({ employeeid: assignedToEmployeeIdFromParams, status: true, availabilitystatus: "Active" });
        if (!employee) {
            return res.status(404).json({ message: `Employee with ID ${assignedToEmployeeIdFromParams} not found or not active.` });
        }
        const assignedToEmployeeName = `${employee.employeefirstname} ${employee.employeelastname}`;

        const Order = await OrderModel.findOne({ _id: orderId, branchid: branchId });
        if (!Order) return res.status(404).json({ message: "POS Order not found." });

        const kotToAssign = Order.kotDetails.find((kot) => kot.kotNo == kotNo);
        if (!kotToAssign) return res.status(404).json({ message: "KOT not found within the order." });

        kotToAssign.assignedToEmployeeId = assignedToEmployeeIdFromParams;
        kotToAssign.assignedToEmployeeName = assignedToEmployeeName;

        if (kotToAssign.kotStatus === 'Open' || kotToAssign.kotStatus === 'PendingAssignment') {
            kotToAssign.kotStatus = 'Assigned';
            kotToAssign.kotstatusLogs.push({
                newkotStatus: 'Assigned',
                updatedAt: new Date().toISOString(),
            });
        }

        kotToAssign.kotItems.forEach(item => {
            item.assignedToEmployeeId = assignedToEmployeeIdFromParams;
            item.assignedToEmployeeName = assignedToEmployeeName;
            if (item.itemAssignmentLogs) {
                item.itemAssignmentLogs.push({
                    assignedToEmployeeId: assignedToEmployeeIdFromParams,
                    assignedToEmployeeName: assignedToEmployeeName,
                    assignedAt: new Date().toISOString()
                });
            }

            if (item.itemStatus === 'Pending' || item.itemStatus === 'Open') {
                item.itemStatus = 'Assigned';

                if (item.itemstatusLogs) {
                    item.itemstatusLogs.push({
                        newitemStatus: 'Assigned',
                        updatedAt: new Date().toISOString()
                    });
                }
            }
        });

        await Order.save();

        const assignedByFirst = req.user?.employeefirstname || "";
        const assignedByLast = req.user?.employeelastname || "";
        const assignedByName = `${assignedByFirst} ${assignedByLast}`.trim() || req.user?.employeename || "Head Chef";
        notifyChefOnKotAssignment({
            owner,
            order: Order,
            kotNo,
            assignedEmployeeId: assignedToEmployeeIdFromParams,
            itemCount: Array.isArray(kotToAssign?.kotItems) ? kotToAssign.kotItems.length : 0,
            assignedByName,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying chef on KOT assignment:", notifyErr.message || notifyErr);
        });

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after owner DB update in assignKotToChef.");
            return res.status(200).json({
                message: `KOT #${kotNo} and its items assigned to ${assignedToEmployeeName} in owner DB, but failed to update customer DB connection.`,
                assignedKot: kotToAssign
            });
        }

        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        let updatedCustomerOrder = null;

        for (const item of kotToAssign.kotItems) {
            // For combo and unlimited meal items, do not change customer database when assigned to chef/head chef
            if (isComboOrUnlimitedItem(item)) {
                continue;
            }

            const result = await CustomerOrderModel.findOneAndUpdate(
                {
                    orderno: Order.orderno,
                    fiscalyearid: Order.fiscalyearid,
                    customerid: Order.customerid,
                    branchid: Order.branchid,
                    "items._id": item._id
                },
                {
                    $set: {
                        "items.$.itemStatus": item.itemStatus
                    },
                },
                { new: true }
            );
            if (result) {
                updatedCustomerOrder = result;
            }
        }

        if (!updatedCustomerOrder) {
            updatedCustomerOrder = await CustomerOrderModel.findOne({
                orderno: Order.orderno,
                fiscalyearid: Order.fiscalyearid,
                customerid: Order.customerid,
                branchid: Order.branchid,
            });
        }

        return res.status(200).json({
            message: `KOT #${kotNo} and its items assigned to ${assignedToEmployeeName}.`,
            assignedKot: kotToAssign,
            customerOrder: updatedCustomerOrder
        });

    } catch (error) {
        console.log("Error assigning KOT to chef:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assignItemToChef = async (req, res) => {
    try {
        const { ownerId, branchId, orderId, kotNo, itemId } = req.params;
        const employeeid = req.body?.employeeid ?? req.body?.employeeId;

        if (!ownerId || !branchId || !orderId || !kotNo || !itemId || !employeeid) {
            return res.status(400).json({ message: "Missing required parameters for item assignment (ownerId, branchId, orderId, kotNo, itemId, or employeeid in body)." });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const EmployeeModel = ownerDbConnection.model("Employee", EmployeeSchema);

        const employee = await EmployeeModel.findOne({ employeeid: employeeid, status: true, availabilitystatus: "Active" });
        if (!employee) {
            return res.status(404).json({ message: `Employee with ID ${employeeid} not found or not active.` });
        }
        const assignedToEmployeeName = `${employee.employeefirstname} ${employee.employeelastname}`;

        const updatedOwnerOrder = await OrderModel.findOneAndUpdate(
            {
                _id: orderId,
                branchid: branchId,
                "kotDetails.kotNo": kotNo,
                "kotDetails.kotItems._id": itemId
            },
            {
                $set: {
                    "kotDetails.$[kotElem].kotItems.$[itemElem].itemStatus": 'Assigned',
                    "kotDetails.$[kotElem].kotItems.$[itemElem].assignedToEmployeeId": employeeid,
                    "kotDetails.$[kotElem].kotItems.$[itemElem].assignedToEmployeeName": assignedToEmployeeName,
                },
                $push: {
                    "kotDetails.$[kotElem].kotItems.$[itemElem].itemAssignmentLogs": {
                        assignedToEmployeeId: employeeid,
                        assignedToEmployeeName: assignedToEmployeeName,
                        assignedAt: new Date().toISOString()
                    },
                    "kotDetails.$[kotElem].kotItems.$[itemElem].itemstatusLogs": {
                        newitemStatus: 'Assigned',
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
            return res.status(404).json({ message: "POS Order, KOT, or Item not found for update in owner's database." });
        }

        const assignedKotDoc = updatedOwnerOrder.kotDetails?.find((k) => k.kotNo == kotNo);
        const assignedItemDoc =
            assignedKotDoc?.kotItems?.id?.(itemId) ||
            assignedKotDoc?.kotItems?.find((item) => String(item._id) === String(itemId)) ||
            null;
        const assignedByFirst = req.user?.employeefirstname || "";
        const assignedByLast = req.user?.employeelastname || "";
        const assignedByName = `${assignedByFirst} ${assignedByLast}`.trim() || req.user?.employeename || "Head Chef";
        notifyChefOnKotAssignment({
            owner,
            order: updatedOwnerOrder,
            kotNo,
            assignedEmployeeId: employeeid,
            itemId,
            itemName: assignedItemDoc?.itemname || "",
            itemCount: 1,
            assignedByName,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying chef on item assignment:", notifyErr.message || notifyErr);
        });

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after owner DB update.");
            return res.status(200).json({
                message: `Item '${assignedItemDoc?.itemname || itemId}' (KOT #${kotNo}) assigned to ${assignedToEmployeeName} in owner DB, but failed to connect to customer DB.`,
                assignedItem: assignedItemDoc,
                customerOrder: null
            });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const isDealOrCombo = isComboOrUnlimitedItem(assignedItemDoc);
        let updatedCustomerOrder = null;

        if (!isDealOrCombo) {
            updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
                {
                    orderno: updatedOwnerOrder.orderno,
                    fiscalyearid: updatedOwnerOrder.fiscalyearid,
                    customerid: updatedOwnerOrder.customerid,
                    branchid: updatedOwnerOrder.branchid,
                    "items._id": itemId
                },
                {
                    $set: {
                        "items.$.itemStatus": 'Assigned',
                    },
                },
                { new: true }
            );

            if (!updatedCustomerOrder) {
                console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}, customerid: ${updatedOwnerOrder.customerid}, itemId: ${itemId}) not found or item not updated in customer DB.`);
            }
        } else {
            // For combo and unlimited meal items, do not change customer database when assigned to chef/head chef
            updatedCustomerOrder = await CustomerOrderModel.findOne({
                orderno: updatedOwnerOrder.orderno,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                customerid: updatedOwnerOrder.customerid,
                branchid: updatedOwnerOrder.branchid,
            });
        }

        return res.status(200).json({
            message: `Item '${assignedItemDoc?.itemname || ""}' (KOT #${kotNo}) assigned to ${assignedToEmployeeName}.`,
            assignedItem: assignedItemDoc,
            customerOrder: updatedCustomerOrder
        });

    } catch (error) {
        console.log("Error assigning item to chef:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getAllKotOrders, updateKotStatus, getChefEmployees, assignKotToChef, assignItemToChef };