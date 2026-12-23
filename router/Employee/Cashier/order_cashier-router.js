const express = require("express");
const orderrouter_employee_cashier = express.Router();
const ordercontroller = require("../../../controllers/Employee/Cashier/Order/order-controller_cashier");
const paymentcheckoutcontroller = require("../../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

orderrouter_employee_cashier.route("/GetAllOrders/:branchId/:ownerId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.get_all_cashier_orders);
orderrouter_employee_cashier.route("/ApplyCoupon/:orderId/:ownerId/:employeeId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireSelfEmployeeParam("employeeId"), ordercontroller.apply_coupon_to_order);
orderrouter_employee_cashier.route("/ConfirmPayment/:orderId/:ownerId/:employeeId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireSelfEmployeeParam("employeeId"), ordercontroller.confirm_payment);
orderrouter_employee_cashier.route("/CreatePaymentLink/:orderId/:ownerId/:employeeId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireSelfEmployeeParam("employeeId"), paymentcheckoutcontroller.create_existing_order_payment_link);
orderrouter_employee_cashier.route("/OrderPaymentLinkStatus/:orderId/:ownerId/:transactionRef").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, paymentcheckoutcontroller.get_existing_order_payment_link_status);
orderrouter_employee_cashier.route("/GetDeliveryDrivers/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.get_delivery_driver_employees);
orderrouter_employee_cashier.route("/AssignDriverToOrder/:orderId/:ownerId/:branchId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.assign_driver_to_order);

module.exports = orderrouter_employee_cashier;
