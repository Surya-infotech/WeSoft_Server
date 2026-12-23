const express = require("express");
const orderrouter_employee = express.Router();
const ordercontroller = require("../../controllers/Employee/Order/order-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../middlewares/employeeSessionMiddleware");

orderrouter_employee.route("/GetDineInOrders/:branchId/:ownerId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.get_dine_in_orders);
orderrouter_employee.route("/GetOrderByOrderNo/:orderId/:ownerId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.get_orderdetails);
orderrouter_employee.route("/AddTableToOrder/:ownerId/:branchId/:tableId/:orderId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.add_table_to_order);
orderrouter_employee.route("/UpdateOrderItemStatus/:ownerId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.updateItemStatus);
orderrouter_employee.route("/UpdateKotStatus/:ownerId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.updateKotStatus);
orderrouter_employee.route("/UpdateOrderStatus/:orderId/:ownerId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, ordercontroller.complete_order);
orderrouter_employee.route("/CreatePaymentLink/:orderId/:ownerId/:employeeId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireSelfEmployeeParam("employeeId"), paymentcheckoutcontroller.create_existing_order_payment_link);
orderrouter_employee.route("/OrderPaymentLinkStatus/:orderId/:ownerId/:transactionRef").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, paymentcheckoutcontroller.get_existing_order_payment_link_status);

module.exports = orderrouter_employee;