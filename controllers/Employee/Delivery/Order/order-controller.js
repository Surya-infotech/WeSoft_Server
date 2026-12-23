const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Employee_Owner = require("../../../../models/Owner/HRMS/employee-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const {
    notifyCashiersOnDeliveryStatusUpdate,
    notifyCustomerOnDeliveryStatusUpdate,
} = require("../../../../utils/fcmNotificationService");
const { evaluateAutoTierMembershipsForOrder } = require("../../../../utils/membershipHelpers");

const DELIVERY_STATUS_TRANSITIONS = {
    "Driver Assigned": ["On the Way"],
    "On the Way": ["Delivered"],
};

const buildDriverOrderFilter = (ownerId, branchId, employeeId) => ({
    ownerid: parseInt(ownerId),
    branchid: parseInt(branchId),
    ordertype: "Delivery",
    orderstatus: { $ne: "Cancelled" },
    $or: [
        { assignedDriverId: parseInt(employeeId) },
        { employeeid: parseInt(employeeId) },
    ],
});

const get_delivery_orders = async (req, res) => {
    try {
        const { employeeId, ownerId, branchId } = req.params;

        if (!employeeId || !ownerId || !branchId) {
            return res.status(400).json({ message: "employeeId, ownerId, and branchId are required." });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

        const allOrders = await OrderModel.find({
            ...buildDriverOrderFilter(ownerId, branchId, employeeId),
            createdAt: { $gte: cutoffIso },
        }).sort({ orderno: -1 });

        return res.status(200).json({ allOrders });
    } catch (error) {
        console.log("Error fetching delivery orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_delivery_order_status = async (req, res) => {
    try {
        const { orderId, ownerId, branchId, employeeId } = req.params;
        const { orderStatus } = req.body;

        if (!orderId || !ownerId || !branchId || !employeeId) {
            return res.status(400).json({ message: "orderId, ownerId, branchId, and employeeId are required." });
        }

        if (!orderStatus) {
            return res.status(400).json({ message: "orderStatus is required in request body." });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const driver = await EmployeeModel.findOne({
            employeeid: employeeId,
            ownerid: parseInt(ownerId),
            branchid: parseInt(branchId),
            role: "Delivery Driver",
            status: true,
            availabilitystatus: "Active",
        });

        if (!driver) {
            return res.status(404).json({ message: "Delivery driver not found or not active for this branch." });
        }

        const driverFullName = `${driver.employeefirstname} ${driver.employeelastname}`;
        const updatedAt = new Date().toISOString();

        const existingOrder = await OrderModel.findOne({
            _id: orderId,
            ...buildDriverOrderFilter(ownerId, branchId, employeeId),
        });

        if (!existingOrder) {
            return res.status(404).json({ message: "Order not found or not assigned to this driver." });
        }

        const allowedNextStatuses = DELIVERY_STATUS_TRANSITIONS[existingOrder.orderstatus];
        if (!allowedNextStatuses || !allowedNextStatuses.includes(orderStatus)) {
            return res.status(400).json({
                message: `Cannot change order status from "${existingOrder.orderstatus}" to "${orderStatus}".`,
            });
        }

        const updatedOwnerOrder = await OrderModel.findOneAndUpdate(
            { _id: orderId },
            {
                $set: {
                    orderstatus: orderStatus,
                    updatedAt,
                },
                $push: {
                    statusLogs: {
                        newStatus: orderStatus,
                        updatedByEmployeeName: driverFullName,
                        updatedAt,
                    },
                },
            },
            { new: true }
        );

        if (!updatedOwnerOrder) {
            return res.status(404).json({ message: "Order not found or could not be updated in owner's database." });
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        let updatedCustomerOrder = null;

        if (!customerDbConnection) {
            return res.status(500).json({ message: "Failed to connect to customer database." });
        }

        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
        updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
            {
                orderno: updatedOwnerOrder.orderno,
                customerid: updatedOwnerOrder.customerid,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                branchid: updatedOwnerOrder.branchid,
            },
            {
                $set: {
                    orderstatus: orderStatus,
                    updatedAt,
                },
                $push: {
                    statusLogs: {
                        newStatus: orderStatus,
                        updatedAt,
                    },
                },
            },
            { new: true }
        );

        if (!updatedCustomerOrder) {
            console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}) not found or could not be updated in customer DB.`);
        }

        notifyCashiersOnDeliveryStatusUpdate({
            owner,
            order: updatedOwnerOrder,
            orderStatus,
            driverName: driverFullName,
            actorEmployeeId: driver.employeeid,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying cashiers on delivery status update:", notifyErr.message || notifyErr);
        });

        notifyCustomerOnDeliveryStatusUpdate({
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
            orderStatus,
            driverName: driverFullName,
            owner,
            ownerDbConnection,
            customerDb: customerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on delivery status update:", notifyErr.message || notifyErr);
        });

        if (orderStatus === "Delivered") {
            evaluateAutoTierMembershipsForOrder({
                ownerDbConnection,
                owner,
                order: updatedOwnerOrder,
                customerDb: customerDbConnection,
            }).catch((tierErr) => {
                console.error("[AutoTier] Error evaluating tier on delivery completion:", tierErr.message || tierErr);
            });

            const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
            const { creditLoyaltyPointsIfEligible } = require("../../../../utils/rewardValidator");
            const { creditCashbackIfEligible } = require("../../../../utils/cashbackValidator");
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
                    console.error("[Loyalty/Cashback] Error crediting on delivery completion:", earnErr?.message || earnErr);
                });
        }

        return res.status(200).json({
            message: `Order status updated to ${orderStatus} successfully.`,
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
        });
    } catch (error) {
        console.log("Error updating delivery order status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_delivery_orders, update_delivery_order_status };