const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Employee_Owner = require("../../../../models/Owner/HRMS/employee-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const {
    notifyCustomerOnDriverAssigned,
    notifyCustomerOnPaymentStatusUpdate,
    notifyDriverOnOrderAssigned,
} = require("../../../../utils/fcmNotificationService");
const { buildSettlementAttributionFields } = require("../../../../utils/orderAttributionHelper");

const get_all_cashier_orders = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

        const orders = await OrderModel.find({
            branchid: branchId,
            createdAt: { $gte: cutoffIso }
        }).sort({ createdAt: -1 }).lean();

        const formattedOrders = orders.map(order => {
            let totalPrice = order.totalprice;
            if (order.orderstatus === "Cancelled" && (!totalPrice || Number(totalPrice) === 0)) {
                let subtotal = 0;
                (order.kotDetails || []).forEach(k => {
                    (k.kotItems || []).forEach(i => {
                        const itemQty = Number(i.qty ?? i.quantity) || 1;
                        const itemPrice = parseFloat(i.price || 0);
                        const selectedAddons = (i.addons || []).filter(a => a.selected === true || a.selected === undefined);
                        const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                        subtotal += (itemPrice * itemQty + addonsTotal);
                    });
                });
                if (subtotal > 0) {
                    totalPrice = parseFloat((subtotal + (Number(order.totaltax) || 0)).toFixed(order.decimal || 2));
                }
            }
            // Exclude heavy kotDetails and status logs from order list payload to keep response lightweight (<30KB vs 2MB+)
            const { kotDetails: _kotDetails, statusHistory: _statusHistory, kotstatusLogs: _kotstatusLogs, ...lightOrder } = order;
            return {
                ...lightOrder,
                totalprice: totalPrice
            };
        });

        return res.status(200).json(formattedOrders);

    } catch (error) {
        console.log("Error fetching all orders for branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const confirm_payment = async (req, res) => {
    try {
        const { orderId, ownerId, employeeId } = req.params;
        const { paymentmethod } = req.body;

        if (!orderId || !ownerId || !employeeId) return res.status(400).json({ message: "Missing required parameters: orderId, ownerId, and employeeId are required." });

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const TableModel = ownerDbConnection.model("Table", Table);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const employee = await EmployeeModel.findOne({ employeeid: employeeId, status: true, availabilitystatus: "Active" });
        if (!employee) return res.status(404).json({ message: "Employee not found." });

        const existingOrder = await OrderModel.findOne({ _id: orderId, ownerid: ownerId });
        if (!existingOrder) return res.status(404).json({ message: "Order not found." });
        if (existingOrder.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cannot confirm payment for a cancelled order." });
        }
        const previousPaymentStatus = existingOrder.paymentstatus;

        const employeeFullName = `${employee.employeefirstname} ${employee.employeelastname}`;
        const confirmedAt = new Date().toISOString();
        const settlementFields = buildSettlementAttributionFields({
            employeeId: employee.employeeid,
            employeeName: employeeFullName,
        });
        const hasSplitPrepaid =
            Number(existingOrder.giftCardPaidAmount || 0) > 0 ||
            Number(existingOrder.walletPaidAmount || 0) > 0;
        const resolvedMethod = hasSplitPrepaid ? "Split" : paymentmethod;
        const remainingPaidAmt = existingOrder.balanceDue != null
            ? Number(existingOrder.balanceDue)
            : Math.max(0, Number(existingOrder.totalprice || 0) - Number(existingOrder.reservationDepositApplied || 0) - Number(existingOrder.giftCardPaidAmount || 0) - Number(existingOrder.walletPaidAmount || 0));

        const updatedOwnerOrder = await OrderModel.findOneAndUpdate(
            { _id: orderId, ownerid: ownerId },
            {
                $set: {
                    paymentstatus: "Paid",
                    paymentmethod: resolvedMethod,
                    remainingPaymentMethod: paymentmethod,
                    remainingPaidAmount: Math.max(0, Math.round((remainingPaidAmt + Number.EPSILON) * 100) / 100),
                    balanceDue: 0,
                    ...settlementFields,
                    updatedAt: confirmedAt,
                },
                $push: {
                    statusLogs: {
                        newStatus: "Payment Confirmed",
                        updatedByEmployeeName: employeeFullName,
                        updatedAt: confirmedAt,
                    },
                },
            },
            { new: true }
        );

        if (!updatedOwnerOrder) return res.status(404).json({ message: "Order not found or could not be updated in owner's database." });

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.log("Failed to get customer database connection for payment update.");
            return res.status(500).json({ message: "Internal server error: Could not connect to customer database." });
        }
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const updatedCustomerOrder = await CustomerOrderModel.findOneAndUpdate(
            {
                orderno: updatedOwnerOrder.orderno,
                customerid: updatedOwnerOrder.customerid,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                branchid: updatedOwnerOrder.branchid,
            },
            {
                $set: {
                    paymentstatus: "Paid",
                    paymentmethod: resolvedMethod,
                    remainingPaymentMethod: paymentmethod,
                    remainingPaidAmount: updatedOwnerOrder.remainingPaidAmount,
                    balanceDue: 0,
                    updatedAt: confirmedAt,
                },
                $push: {
                    statusLogs: {
                        newStatus: "Payment Confirmed",
                        updatedByEmployeeName: employeeFullName,
                        updatedAt: confirmedAt,
                    },
                },
            },
            { new: true }
        );

        if (!updatedCustomerOrder) console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}, customerid: ${updatedOwnerOrder.customerid}) not found or could not be updated in customer DB.`);

        const tableIds = (updatedOwnerOrder.areatabledetails || []).flatMap(area =>
            (area.tables || []).map(t => t.tableid)
        );
        if (tableIds.length > 0) {
            await TableModel.updateMany(
                { branchid: updatedOwnerOrder.branchid, tableid: { $in: tableIds } },
                { availiblity: "Available" }
            );
        }

        const { settleReservationDepositOnOrderPaid } = require("../../../../utils/reservationDepositHelper");
        const settleRes = await settleReservationDepositOnOrderPaid({
            ownerDbConnection,
            orderDoc: updatedOwnerOrder,
            settledByName: employeeFullName,
        }).catch((depErr) => {
            console.warn("Unable to settle reservation deposit on cashier confirm_payment:", depErr?.message || depErr);
            return null;
        });

        const excessRefundPrompt = settleRes?.summary?.requiresExcessRefund
            ? {
                reservationId: String(settleRes.reservation?._id || ""),
                reservationNo: settleRes.reservation?.reservationid ?? null,
                depositAmount: settleRes.summary.paidDepositAmount,
                orderTotal: settleRes.summary.grossTotal,
                excessAmount: settleRes.summary.excessAmount,
                policy: "refund_difference",
            }
            : null;

        if (String(previousPaymentStatus || "").trim().toLowerCase() !== "paid") {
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
                    console.error("[Loyalty/Cashback] Error crediting on cashier payment confirm:", earnErr?.message || earnErr);
                });

            notifyCustomerOnPaymentStatusUpdate({
                order: updatedOwnerOrder,
                customerOrder: updatedCustomerOrder,
                previousPaymentStatus,
                paymentStatus: "Paid",
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on cashier payment confirmation:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            message: "Payment status updated to Paid successfully in both databases.",
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
            paymentmethod,
            ...(excessRefundPrompt ? { depositExcessRefundPrompt: excessRefundPrompt } : {}),
        });

    } catch (error) {
        console.log("Error confirming payment:", error);
        return res.status(500).json({ message: "Server error" });
    }
};


const get_delivery_driver_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) {
            return res.status(400).json({ message: "Owner ID and Branch ID are required." });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const drivers = await EmployeeModel.find(
            {
                ownerid: parseInt(ownerId),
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
        const assignedAt = new Date().toISOString();

        const existingOrder = await OrderModel.findOne({
            _id: orderId,
            ownerid: parseInt(ownerId),
            branchid: parseInt(branchId),
        });

        if (!existingOrder) {
            return res.status(404).json({ message: "Order not found." });
        }

        if (existingOrder.ordertype !== "Delivery") {
            return res.status(400).json({ message: "Driver can only be assigned to Delivery orders." });
        }

        const cashierFirst = req.user?.employeefirstname || "";
        const cashierLast = req.user?.employeelastname || "";
        const cashierFullName = `${cashierFirst} ${cashierLast}`.trim() || req.user?.employeename || "Cashier";

        const previousDriverId = existingOrder.assignedDriverId;
        const previousOrderStatus = existingOrder.orderstatus;
        const isReassigned = Boolean(previousDriverId && Number(previousDriverId) !== Number(driver.employeeid));
        const shouldNotifyDriverAssigned =
            !previousDriverId ||
            Number(previousDriverId) !== Number(driver.employeeid) ||
            previousOrderStatus !== "Driver Assigned";

        existingOrder.orderstatus = "Driver Assigned";
        if (!existingOrder.employeename) {
            existingOrder.employeeid = req.user?.employeeid;
            existingOrder.employeename = cashierFullName;
        }
        existingOrder.assignedDriverId = driver.employeeid;
        existingOrder.assignedDriverName = driverFullName;
        existingOrder.driverAssignedAt = assignedAt;
        existingOrder.updatedAt = assignedAt;
        existingOrder.statusLogs.push({
            newStatus: "Driver Assigned",
            updatedByEmployeeName: cashierFullName,
            updatedAt: assignedAt,
        });

        (existingOrder.kotDetails || []).forEach((kot) => {
            const isKotCancelled = String(kot.kotStatus || "").toLowerCase() === "cancelled";
            if (!isKotCancelled && kot.kotStatus !== "Completed") {
                kot.kotStatus = "Completed";
                kot.kotstatusLogs.push({
                    newkotStatus: "Completed",
                    updatedAt: assignedAt,
                });
            }

            if (!isKotCancelled) {
                (kot.kotItems || []).forEach((item) => {
                    const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled";
                    if (!isItemCancelled && item.itemStatus !== "Completed") {
                        item.itemStatus = "Completed";
                        item.itemstatusLogs.push({
                            newitemStatus: "Completed",
                            updatedAt: assignedAt,
                        });
                    }
                });
            }
        });

        await existingOrder.save();

        const updatedOwnerOrder = existingOrder;

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        let updatedCustomerOrder = null;

        if (customerDbConnection) {
            const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
            const customerOrder = await CustomerOrderModel.findOne({
                orderno: updatedOwnerOrder.orderno,
                customerid: updatedOwnerOrder.customerid,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                branchid: updatedOwnerOrder.branchid,
            });

            if (customerOrder) {
                customerOrder.orderstatus = "Driver Assigned";
                if (!customerOrder.employeename) {
                    customerOrder.employeeid = req.user?.employeeid;
                    customerOrder.employeename = cashierFullName;
                }
                customerOrder.assignedDriverId = driver.employeeid;
                customerOrder.assignedDriverName = driverFullName;
                customerOrder.driverAssignedAt = assignedAt;
                customerOrder.updatedAt = assignedAt;
                customerOrder.statusLogs.push({
                    newStatus: "Driver Assigned",
                    updatedByEmployeeName: cashierFullName,
                    updatedAt: assignedAt,
                });

                (customerOrder.items || []).forEach((item) => {
                    item.itemStatus = "Completed";
                });

                updatedCustomerOrder = await customerOrder.save();
            } else {
                console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}) not found or could not be updated in customer DB.`);
            }
        } else {
            console.log("Failed to get customer database connection for driver assignment.");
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
                console.error("[Notification] Error notifying customer on cashier driver assignment:", notifyErr.message || notifyErr);
            });

            notifyDriverOnOrderAssigned({
                owner,
                order: updatedOwnerOrder,
                driverId: driver.employeeid,
                driverName: driverFullName,
                previousDriverId,
                isReassigned,
                assignedByName: cashierFullName,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying driver on cashier driver assignment:", notifyErr.message || notifyErr);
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

const apply_coupon_to_order = async (req, res) => {
    try {
        const { orderId, ownerId, employeeId } = req.params;
        const { couponcode, couponCode, removeCoupon = false, channel = "employee_app" } = req.body;

        if (!orderId || !ownerId) {
            return res.status(400).json({ message: "orderId and ownerId are required." });
        }
        if (!/^[0-9a-fA-F]{24}$/.test(String(orderId || ""))) {
            return res.status(400).json({ message: "Invalid order ID." });
        }

        const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
        const {
            applyOrRemoveCouponOnOrder,
            syncBillingFieldsToCustomerOrder,
        } = require("../../../../utils/orderCouponHelper");
        const Branch = require("../../../../models/Owner/Main/branch-model");
        const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
        const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
        const Item = require("../../../../models/Owner/Menu/item-model");

        const adminDb = await resolveAdminConnection(req);
        const ownerQuery = /^[0-9a-fA-F]{24}$/.test(String(ownerId))
            ? { _id: ownerId }
            : { ownerid: Number(ownerId) };
        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);

        if (employeeId) {
            const EmployeeModel = ownerDbConnection.models.Employee || ownerDbConnection.model("Employee", Employee_Owner);
            const emp = await EmployeeModel.findOne({ employeeid: Number(employeeId), status: true });
            if (!emp) return res.status(404).json({ message: "Employee not found." });
        }

        const existingOrder = await OrderModel.findOne({ _id: orderId, ownerid: owner.ownerid });
        if (!existingOrder) return res.status(404).json({ message: "Order not found." });

        const [branchData, branchSetting, miscSetting, catalogItems] = await Promise.all([
            BranchModel.findOne({ branchid: existingOrder.branchid }).lean(),
            BranchSettingModel.findOne({ branchid: existingOrder.branchid, businessid: existingOrder.businessid }).lean()
                || BranchSettingModel.findOne({ branchid: existingOrder.branchid }).lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            ItemModel.find().lean(),
        ]);

        const applyResult = await applyOrRemoveCouponOnOrder({
            ownerDbConnection,
            adminDb,
            ownerId: owner.ownerid,
            order: existingOrder,
            branchSetting: branchSetting || {},
            branchData: branchData || {},
            catalogItems,
            couponCode: couponcode ?? couponCode ?? "",
            removeCoupon: Boolean(removeCoupon),
            channel,
            timeZone: miscSetting?.timeZone || "UTC",
            decimalPlaces: branchData?.decimal ?? existingOrder.decimal ?? 2,
        });

        if (applyResult.errorStatus) {
            return res.status(applyResult.errorStatus).json({ message: applyResult.errorMessage });
        }

        const updatedOwnerOrder = applyResult.order;

        let updatedCustomerOrder = null;
        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection && updatedOwnerOrder.customerid) {
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const custOrder = await CustomerOrderModel.findOne({
                    orderno: updatedOwnerOrder.orderno,
                    customerid: updatedOwnerOrder.customerid,
                    fiscalyearid: updatedOwnerOrder.fiscalyearid,
                    branchid: updatedOwnerOrder.branchid,
                });
                if (custOrder) {
                    syncBillingFieldsToCustomerOrder(updatedOwnerOrder, custOrder);
                    custOrder.updatedAt = updatedOwnerOrder.updatedAt;
                    await custOrder.save();
                    updatedCustomerOrder = custOrder;
                }
            }
        } catch (syncErr) {
            console.warn("CustomerOrder coupon sync warning in Cashier:", syncErr.message || syncErr);
        }

        return res.status(200).json({
            message: applyResult.message,
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
            discountAmount: updatedOwnerOrder.discountAmount || 0,
            coupon: updatedOwnerOrder.coupon || null,
            membershipDiscountAmount: updatedOwnerOrder.membershipDiscountAmount || 0,
            membership: updatedOwnerOrder.membership || null,
        });
    } catch (error) {
        console.log("Error applying coupon in Cashier order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_all_cashier_orders,
    confirm_payment,
    get_delivery_driver_employees,
    assign_driver_to_order,
    apply_coupon_to_order,
};