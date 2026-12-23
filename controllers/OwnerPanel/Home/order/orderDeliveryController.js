const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Employee_Owner = require("../../../../models/Owner/HRMS/employee-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const {
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnDriverAssigned,
    notifyDriverOnOrderAssigned,
    notifyCustomerOnDeliveryStatusUpdate,
    notifyCashiersOnDeliveryStatusUpdate,
} = require("../../../../utils/fcmNotificationService");
const { pushStatusLogIfNotDuplicate } = require("../../../../utils/ownerOrderServiceHelper");
const { evaluateAutoTierMembershipsForOrder } = require("../../../../utils/membershipHelpers");
const {
    resolveOwnerAndManagerContext,
    resolveDeliveryActorName,
    loadOwnerAndOrderContext,
    releaseOrderTables,
    markAllKotsAndItemsCompleted,
    findCustomerOrderForSync,
} = require("./orderSharedHelper");

const get_delivery_driver_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) {
            return res.status(400).json({ message: "Owner ID and Branch ID are required." });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const drivers = await EmployeeModel.find(
            {
                ownerid: parseInt(owner.ownerid),
                branchid: parseInt(branchId),
                role: "Delivery Driver",
                status: true,
                availabilitystatus: "Active",
            },
            {
                employeeid: 1,
                employeefirstname: 1,
                employeelastname: 1,
                phone: 1,
                profileurl: 1,
                branchid: 1,
                ownerid: 1,
                role: 1,
            }
        );

        return res.status(200).json({ drivers });
    } catch (error) {
        console.log("Error fetching delivery driver employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assign_driver_to_order = async (req, res) => {
    try {
        const { orderId, ownerId, branchId } = req.params;
        const { employeeId } = req.body;

        if (!orderId || !ownerId || !branchId || !employeeId) {
            return res.status(400).json({ message: "orderId, ownerId, branchId, and employeeId are required." });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const driver = await EmployeeModel.findOne({
            employeeid: employeeId,
            ownerid: parseInt(owner.ownerid),
            branchid: parseInt(branchId),
            role: "Delivery Driver",
            status: true,
            availabilitystatus: "Active",
        });

        if (!driver) {
            return res.status(404).json({ message: "Delivery driver not found or not active for this branch." });
        }

        const driverFullName = `${driver.employeefirstname || ""} ${driver.employeelastname || ""}`.trim() || driver.employeename || "Delivery Driver";
        const assignedAt = new Date().toISOString();

        const existingOrder = await OrderModel.findOne({
            _id: orderId,
            ownerid: parseInt(owner.ownerid),
            branchid: parseInt(branchId),
        });

        if (!existingOrder) {
            return res.status(404).json({ message: "Order not found." });
        }

        if (existingOrder.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cannot assign driver to a cancelled order." });
        }

        if (existingOrder.ordertype !== "Delivery") {
            return res.status(400).json({ message: "Driver can only be assigned to Delivery orders." });
        }

        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        const actor = resolveDeliveryActorName(req, owner, decodedToken, { isManager, isOwner });

        const previousDriverId = existingOrder.assignedDriverId;
        const previousOrderStatus = existingOrder.orderstatus;
        const isReassigned = Boolean(previousDriverId && Number(previousDriverId) !== Number(driver.employeeid));
        const shouldNotifyDriverAssigned =
            !previousDriverId ||
            Number(previousDriverId) !== Number(driver.employeeid) ||
            previousOrderStatus !== "Driver Assigned";

        existingOrder.orderstatus = "Driver Assigned";
        if (!existingOrder.employeename) {
            existingOrder.employeeid = req.user?.employeeid || owner?.ownerid;
            existingOrder.employeename = actor;
        }
        existingOrder.assignedDriverId = driver.employeeid;
        existingOrder.assignedDriverName = driverFullName;
        existingOrder.driverAssignedAt = assignedAt;
        existingOrder.updatedAt = assignedAt;

        if (!Array.isArray(existingOrder.statusLogs)) {
            existingOrder.statusLogs = [];
        }
        existingOrder.statusLogs.push({
            newStatus: "Driver Assigned",
            updatedByEmployeeName: actor,
            updatedAt: assignedAt,
        });

        markAllKotsAndItemsCompleted(existingOrder, assignedAt, { deduplicateLogs: false });

        await existingOrder.save();

        const updatedOwnerOrder = existingOrder;
        const { customerDbConnection, customerOrder } = await findCustomerOrderForSync(updatedOwnerOrder);
        let updatedCustomerOrder = null;

        if (customerOrder) {
            customerOrder.orderstatus = "Driver Assigned";
            if (!customerOrder.employeename) {
                customerOrder.employeeid = req.user?.employeeid || owner?.ownerid;
                customerOrder.employeename = actor;
            }
            customerOrder.assignedDriverId = driver.employeeid;
            customerOrder.assignedDriverName = driverFullName;
            customerOrder.driverAssignedAt = assignedAt;
            customerOrder.updatedAt = assignedAt;

            if (!Array.isArray(customerOrder.statusLogs)) {
                customerOrder.statusLogs = [];
            }
            customerOrder.statusLogs.push({
                newStatus: "Driver Assigned",
                updatedByEmployeeName: actor,
                updatedAt: assignedAt,
            });

            (customerOrder.items || []).forEach((item) => {
                if (String(item.itemStatus || "").toLowerCase() !== "cancelled") {
                    item.itemStatus = "Completed";
                }
            });

            updatedCustomerOrder = await customerOrder.save();
        } else if (customerDbConnection) {
            console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}) not found in customer DB.`);
        }

        if (shouldNotifyDriverAssigned) {
            notifyCustomerOnDriverAssigned({
                order: updatedOwnerOrder,
                customerOrder: updatedCustomerOrder,
                driverName: driverFullName,
                driverId: driver.employeeid,
                isReassigned,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on driver assignment:", notifyErr.message || notifyErr);
            });

            notifyDriverOnOrderAssigned({
                owner,
                order: updatedOwnerOrder,
                driverId: driver.employeeid,
                driverName: driverFullName,
                previousDriverId,
                isReassigned,
                assignedByName: actor,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying driver on driver assignment:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            message: `Driver ${driverFullName} assigned to order successfully.`,
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
        });
    } catch (error) {
        console.log("Error assigning driver to order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const complete_order = async (req, res) => {
    const { ownerId, id } = req.params;

    try {
        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to complete the order" });
        }

        const loaded = await loadOwnerAndOrderContext(req, ownerId, id);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, OrderModel, order } = loaded;

        const isDelivery = String(order.ordertype || "").trim().toLowerCase() === "delivery";
        const targetStatus = isDelivery ? "Delivered" : "Completed";

        if (order.orderstatus === "Completed" || order.orderstatus === "Complete") {
            return res.status(400).json({ message: "Order is already completed" });
        }

        if (order.orderstatus === "Delivered") {
            return res.status(400).json({ message: "Order is already delivered" });
        }

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: isDelivery ? "Cancelled order cannot be marked as delivered" : "Cancelled order cannot be completed" });
        }

        const actor = resolveDeliveryActorName(req, owner, decodedToken, { isManager, isOwner });
        const now = new Date().toISOString();

        order.orderstatus = targetStatus;
        order.updatedAt = now;

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: targetStatus,
            updatedByEmployeeName: actor,
            updatedAt: now,
        }, "newStatus");

        markAllKotsAndItemsCompleted(order, now, { deduplicateLogs: true });

        await releaseOrderTables(ownerDbConnection, OrderModel, order, {
            checkOtherActive: true,
            logContext: "order completion",
        });

        await order.save();

        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;
        try {
            const { customerDbConnection, customerOrder } = await findCustomerOrderForSync(order);
            syncedCustomerDb = customerDbConnection;
            if (customerOrder) {
                customerOrder.orderstatus = targetStatus;
                customerOrder.updatedAt = now;
                if (!Array.isArray(customerOrder.statusLogs)) {
                    customerOrder.statusLogs = [];
                }
                pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                    newStatus: targetStatus,
                    updatedByEmployeeName: actor,
                    updatedAt: now,
                }, "newStatus");

                (customerOrder.items || []).forEach((item) => {
                    if (item.itemStatus !== "Cancelled") {
                        item.itemStatus = "Completed";
                    }
                });

                await customerOrder.save();
                syncedCustomerOrder = customerOrder;
            }
        } catch (custErr) {
            console.log("Error syncing customer order completion:", custErr);
        }

        if (isDelivery) {
            notifyCustomerOnDeliveryStatusUpdate({
                order,
                customerOrder: syncedCustomerOrder,
                orderStatus: "Delivered",
                driverName: order.assignedDriverName || actor,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on delivery status update:", notifyErr.message || notifyErr);
            });

            notifyCashiersOnDeliveryStatusUpdate({
                owner,
                order,
                orderStatus: "Delivered",
                driverName: order.assignedDriverName || actor,
                actorEmployeeId: null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying cashiers on delivery status update:", notifyErr.message || notifyErr);
            });
        } else {
            notifyCustomerOnOrderCompletion({
                order,
                customerOrder: syncedCustomerOrder,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on order completion:", notifyErr.message || notifyErr);
            });
        }

        evaluateAutoTierMembershipsForOrder({
            ownerDbConnection,
            owner,
            order,
            customerDb: syncedCustomerDb,
        }).catch((tierErr) => {
            console.error("[AutoTier] Error evaluating tier on order completion:", tierErr.message || tierErr);
        });

        const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
        const { creditLoyaltyPointsIfEligible } = require("../../../../utils/rewardValidator");
        const { creditCashbackIfEligible } = require("../../../../utils/cashbackValidator");
        const earnAdminDb = await resolveAdminConnection(req).catch(() => null);
        await creditLoyaltyPointsIfEligible({
            ownerDbConnection,
            adminDb: earnAdminDb,
            owner,
            order,
            customerDb: syncedCustomerDb,
        }).catch((earnErr) => {
            console.error("[LoyaltyEarn] Error crediting loyalty points on order completion:", earnErr?.message || earnErr);
        });
        await creditCashbackIfEligible({
            ownerDbConnection,
            adminDb: earnAdminDb,
            owner,
            order,
            customerDb: syncedCustomerDb,
        }).catch((cbErr) => {
            console.error("[CashbackEarn] Error crediting cashback on order completion:", cbErr?.message || cbErr);
        });

        return res.status(200).json({
            message: isDelivery ? "Order delivered successfully" : "Order completed successfully",
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
            },
        });
    } catch (error) {
        console.log("Error completing order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const mark_order_on_the_way = async (req, res) => {
    const { ownerId, id } = req.params;

    try {
        const { decodedToken, isManager, isOwner } = resolveOwnerAndManagerContext(req);
        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to update order status" });
        }

        const loaded = await loadOwnerAndOrderContext(req, ownerId, id);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, order } = loaded;

        const isDelivery = String(order.ordertype || "").trim().toLowerCase() === "delivery";
        if (!isDelivery) {
            return res.status(400).json({ message: "Only delivery orders can be marked as On the Way" });
        }

        if (order.orderstatus === "On the Way") {
            return res.status(400).json({ message: "Order is already on the way" });
        }

        if (order.orderstatus === "Delivered" || order.orderstatus === "Completed" || order.orderstatus === "Complete") {
            return res.status(400).json({ message: "Order is already completed or delivered" });
        }

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cancelled order cannot be marked as on the way" });
        }

        const actor = resolveDeliveryActorName(req, owner, decodedToken, { isManager, isOwner });
        const now = new Date().toISOString();

        order.orderstatus = "On the Way";
        order.updatedAt = now;

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: "On the Way",
            updatedByEmployeeName: actor,
            updatedAt: now,
        }, "newStatus");

        markAllKotsAndItemsCompleted(order, now, { deduplicateLogs: true });

        await order.save();

        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;
        try {
            const { customerDbConnection, customerOrder } = await findCustomerOrderForSync(order);
            syncedCustomerDb = customerDbConnection;
            if (customerOrder) {
                customerOrder.orderstatus = "On the Way";
                customerOrder.updatedAt = now;
                if (!Array.isArray(customerOrder.statusLogs)) {
                    customerOrder.statusLogs = [];
                }
                pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                    newStatus: "On the Way",
                    updatedByEmployeeName: actor,
                    updatedAt: now,
                }, "newStatus");

                await customerOrder.save();
                syncedCustomerOrder = customerOrder;
            }
        } catch (custErr) {
            console.log("Error syncing customer order On the Way status:", custErr);
        }

        notifyCustomerOnDeliveryStatusUpdate({
            order,
            customerOrder: syncedCustomerOrder,
            orderStatus: "On the Way",
            driverName: order.assignedDriverName || actor,
            owner,
            ownerDbConnection,
            customerDb: syncedCustomerDb,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on delivery status update:", notifyErr.message || notifyErr);
        });

        notifyCashiersOnDeliveryStatusUpdate({
            owner,
            order,
            orderStatus: "On the Way",
            driverName: order.assignedDriverName || actor,
            actorEmployeeId: null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying cashiers on delivery status update:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Order marked as On the Way successfully",
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
            },
        });
    } catch (error) {
        console.log("Error marking order on the way:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_delivery_driver_employees,
    assign_driver_to_order,
    complete_order,
    mark_order_on_the_way,
};
