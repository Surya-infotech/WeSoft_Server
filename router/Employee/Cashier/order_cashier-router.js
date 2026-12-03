const express = require("express");
const orderrouter_employee_cashier = express.Router();
const ordercontroller = require("../../../controllers/Employee/Cashier/Order/order-controller_cashier");
const paymentcheckoutcontroller = require("../../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");

orderrouter_employee_cashier.route("/GetAllOrders/:branchId/:ownerId").get(roleMiddleware, ordercontroller.get_all_cashier_orders);
orderrouter_employee_cashier.route("/ApplyCoupon/:orderId/:ownerId/:employeeId").put(roleMiddleware, ordercontroller.apply_coupon_to_order);
orderrouter_employee_cashier.route("/ConfirmPayment/:orderId/:ownerId/:employeeId").put(roleMiddleware, ordercontroller.confirm_payment);
orderrouter_employee_cashier.route("/CreatePaymentLink/:orderId/:ownerId/:employeeId").post(roleMiddleware, paymentcheckoutcontroller.create_existing_order_payment_link);
orderrouter_employee_cashier.route("/OrderPaymentLinkStatus/:orderId/:ownerId/:transactionRef").get(roleMiddleware, paymentcheckoutcontroller.get_existing_order_payment_link_status);
orderrouter_employee_cashier.route("/GetDeliveryDrivers/:ownerId/:branchId").get(roleMiddleware, ordercontroller.get_delivery_driver_employees);
orderrouter_employee_cashier.route("/AssignDriverToOrder/:orderId/:ownerId/:branchId").put(roleMiddleware, ordercontroller.assign_driver_to_order);

module.exports = orderrouter_employee_cashier;