const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const { notifyHeadChefOnItemReady } = require("../../../../utils/fcmNotificationService");
const { isComboOrUnlimitedItem } = require("../../../../utils/dealValidation");

const getAllAssignedOrders = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

        const queryConditions = {
            "kotDetails.kotItems": { $elemMatch: { assignedToEmployeeId: Number(req.params.employeeId) } },
            createdAt: { $gte: cutoffIso }
        };

        const orders = await OrderModel.find(queryConditions);

        return res.status(200).json({ orders });
    } catch (error) {
        console.log("Error fetching chef-specific orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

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

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection after successful owner update.");
            return res.status(500).json({ message: "Internal server error: Could not connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const targetKot = (updatedOwnerOrder.kotDetails || []).find((kot) => kot.kotNo == kotNo);
        const targetItem = (targetKot?.kotItems || []).find((item) => String(item?._id) === String(itemId));

        const isDealOrCombo = isComboOrUnlimitedItem(targetItem);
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
                        "items.$.itemStatus": newStatus,
                    },
                },
                { new: true }
            );

            if (!updatedCustomerOrder) {
                console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}, customerid: ${updatedOwnerOrder.customerid}, itemId: ${itemId}) not found or item not updated in customer DB.`);
            }
        } else {
            // For combo/unlimited meal items, do not change customer database for individual item/station status
            updatedCustomerOrder = await CustomerOrderModel.findOne({
                orderno: updatedOwnerOrder.orderno,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                customerid: updatedOwnerOrder.customerid,
                branchid: updatedOwnerOrder.branchid,
            });
        }

        if (String(newStatus || "").trim().toLowerCase() === "ready to serve") {
            const targetKot = (updatedOwnerOrder.kotDetails || []).find((kot) => kot.kotNo == kotNo);
            const targetItem = (targetKot?.kotItems || []).find((item) => String(item?._id) === String(itemId));
            const actorFirst = req.user?.employeefirstname || "";
            const actorLast = req.user?.employeelastname || "";
            const actorName = `${actorFirst} ${actorLast}`.trim() || req.user?.employeename || "";

            notifyHeadChefOnItemReady({
                owner,
                order: updatedOwnerOrder,
                kotNo,
                item: targetItem,
                chefName: actorName || targetItem?.assignedToEmployeeName || "",
                actorEmployeeId: req.user?.employeeid || req.body?.employeeId || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying head chef on item Ready to Serve:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            message: "Item status updated successfully in both databases.",
            ownerOrder: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder
        });

    } catch (error) {
        console.log("Error updating item status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getAllAssignedOrders, updateItemStatus };