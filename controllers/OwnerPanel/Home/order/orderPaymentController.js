const { notifyCustomerOnPaymentStatusUpdate } = require("../../../../utils/fcmNotificationService");
const { pushStatusLogIfNotDuplicate } = require("../../../../utils/ownerOrderServiceHelper");
const {
    resolveOrderActorIdentity,
    buildSettlementAttributionFields,
} = require("../../../../utils/orderAttributionHelper");
const {
    loadOwnerAndOrderContext,
    releaseOrderTables,
    findCustomerOrderForSync,
} = require("./orderSharedHelper");

const updatePaymentStatus = async (req, res) => {
    const { ownerId, id } = req.params;
    const { paymentStatus } = req.body;

    try {
        const loaded = await loadOwnerAndOrderContext(req, ownerId, id);
        if (loaded.errorStatus) return res.status(loaded.errorStatus).json({ message: loaded.errorMessage });
        const { owner, ownerDbConnection, OrderModel, order } = loaded;

        if (order.orderstatus === "Complete" || order.orderstatus === "Completed") {
            const { actorId, actorName: actor } = resolveOrderActorIdentity(req, owner);

            const now = new Date().toISOString();
            if (!Array.isArray(order.statusLogs)) {
                order.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(order.statusLogs, {
                newStatus: paymentStatus,
                updatedByEmployeeName: actor,
                updatedAt: now,
            }, "newStatus");

            const previousPaymentStatus = order.paymentstatus;
            order.paymentstatus = paymentStatus;
            const settlementFields = buildSettlementAttributionFields({
                employeeId: actorId,
                employeeName: actor,
            });
            order.paymentconfirmemployee = settlementFields.paymentconfirmemployee;
            if (paymentStatus === "Paid") {
                order.settledByEmployeeId = settlementFields.settledByEmployeeId;
                order.settledByEmployeeName = settlementFields.settledByEmployeeName;
                if (order.balanceDue != null) {
                    order.remainingPaidAmount = Number(order.balanceDue) || 0;
                    order.balanceDue = 0;
                }
            }
            order.updatedAt = now;

            if (paymentStatus === "Paid") {
                const { settleReservationDepositOnOrderPaid } = require("../../../../utils/reservationDepositHelper");
                await settleReservationDepositOnOrderPaid({
                    ownerDbConnection,
                    orderDoc: order,
                    settledByName: actor,
                }).catch((depErr) => {
                    console.warn("Unable to settle reservation deposit on Owner order Paid update:", depErr?.message || depErr);
                });
            }

            await releaseOrderTables(ownerDbConnection, OrderModel, order, {
                checkOtherActive: true,
                logContext: "payment update",
            });

            await order.save();

            let syncedCustomerDb = null;
            let syncedCustomerOrder = null;
            try {
                const { customerDbConnection, customerOrder } = await findCustomerOrderForSync(order);
                syncedCustomerDb = customerDbConnection;
                if (customerOrder) {
                    customerOrder.paymentstatus = paymentStatus;
                    customerOrder.paymentconfirmemployee = actor;
                    if (paymentStatus === "Paid" && order.balanceDue != null) {
                        customerOrder.remainingPaidAmount = order.remainingPaidAmount;
                        customerOrder.balanceDue = 0;
                    }
                    customerOrder.updatedAt = now;
                    if (!Array.isArray(customerOrder.statusLogs)) {
                        customerOrder.statusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                        newStatus: paymentStatus,
                        updatedByEmployeeName: actor,
                        updatedAt: now,
                    }, "newStatus");

                    await customerOrder.save();
                    syncedCustomerOrder = customerOrder;
                } else if (customerDbConnection) {
                    console.warn(`Customer order #${order.orderno} not found in CustomerDB for payment update.`);
                }
            } catch (custErr) {
                console.log("Error syncing customer order payment status:", custErr);
            }

            if (
                String(previousPaymentStatus || "").trim().toLowerCase()
                !== String(paymentStatus || "").trim().toLowerCase()
            ) {
                notifyCustomerOnPaymentStatusUpdate({
                    order,
                    customerOrder: syncedCustomerOrder,
                    previousPaymentStatus,
                    paymentStatus,
                    owner,
                    ownerDbConnection,
                    customerDb: syncedCustomerDb,
                }).catch((notifyErr) => {
                    console.error("[Notification] Error notifying customer on payment status update:", notifyErr.message || notifyErr);
                });
            }

            if (String(paymentStatus || "").trim().toLowerCase() === "paid") {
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
                    console.error("[LoyaltyEarn] Error crediting loyalty points on payment update:", earnErr?.message || earnErr);
                });
                await creditCashbackIfEligible({
                    ownerDbConnection,
                    adminDb: earnAdminDb,
                    owner,
                    order,
                    customerDb: syncedCustomerDb,
                }).catch((cbErr) => {
                    console.error("[CashbackEarn] Error crediting cashback on payment update:", cbErr?.message || cbErr);
                });
            }

            return res.status(200).json({
                message: `Payment status updated to ${paymentStatus}`,
                order: {
                    ...order.toObject(),
                    orderStatus: order.orderstatus,
                    paymentStatus: order.paymentstatus,
                },
            });
        }

        return res.status(400).json({ message: "Payment can only be marked as Paid when order is Complete" });
    } catch (error) {
        console.log("Error updating payment status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    updatePaymentStatus,
};
