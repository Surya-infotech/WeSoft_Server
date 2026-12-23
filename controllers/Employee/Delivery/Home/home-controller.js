const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const get_delivery_dashboard = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
        const employeeId = parseInt(req.params.employeeId);
        const ownerId = parseInt(req.params.ownerId);

        if (!employeeId || !ownerId || !branchId || isNaN(employeeId) || isNaN(ownerId) || isNaN(branchId)) {
            return res.status(400).json({ message: "employeeId, ownerId, and branchId are required." });
        }

        const now = new Date();
        const last12HoursIso = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
        const nowIso = now.toISOString();

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const driverOrderMatch = {
            ownerid: ownerId,
            branchid: branchId,
            ordertype: "Delivery",
            orderstatus: { $ne: "Cancelled" },
            $or: [
                { assignedDriverId: employeeId },
                { employeeid: employeeId },
            ],
            createdAt: { $gte: last12HoursIso, $lte: nowIso },
        };

        const countResults = await OrderModel.aggregate([
            { $match: driverOrderMatch },
            {
                $group: {
                    _id: null,
                    driverAssigned: {
                        $sum: { $cond: [{ $eq: ["$orderstatus", "Driver Assigned"] }, 1, 0] },
                    },
                    onTheWay: {
                        $sum: { $cond: [{ $eq: ["$orderstatus", "On the Way"] }, 1, 0] },
                    },
                    delivered: {
                        $sum: { $cond: [{ $eq: ["$orderstatus", "Delivered"] }, 1, 0] },
                    },
                    totalOrders: { $sum: 1 },
                },
            },
            {
                $project: {
                    _id: 0,
                    ordercount: {
                        driverAssigned: "$driverAssigned",
                        onTheWay: "$onTheWay",
                        delivered: "$delivered",
                        totalOrders: "$totalOrders",
                    },
                },
            },
        ]);

        const counts = countResults.length > 0
            ? countResults[0]
            : {
                ordercount: {
                    driverAssigned: 0,
                    onTheWay: 0,
                    delivered: 0,
                    totalOrders: 0,
                },
            };

        const recentDeliveries = await OrderModel.find({
            ...driverOrderMatch,
            orderstatus: { $in: ["Driver Assigned", "On the Way"] },
        }).sort({ createdAt: -1 });

        return res.status(200).json({
            ...counts,
            recentDeliveries,
        });
    } catch (error) {
        console.log("Error fetching delivery dashboard:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_delivery_dashboard };