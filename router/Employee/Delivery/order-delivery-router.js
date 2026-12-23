const express = require("express");
const orderrouter_employee_delivery = express.Router();
const ordercontroller = require("../../../controllers/Employee/Delivery/Order/order-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

orderrouter_employee_delivery.route("/GetDeliveryOrders/:ownerId/:branchId/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), requireEmployeeTenantOwnership, ordercontroller.get_delivery_orders);
orderrouter_employee_delivery.route("/UpdateDeliveryOrderStatus/:orderId/:ownerId/:branchId/:employeeId").put(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), requireEmployeeTenantOwnership, ordercontroller.update_delivery_order_status);

module.exports = orderrouter_employee_delivery;
