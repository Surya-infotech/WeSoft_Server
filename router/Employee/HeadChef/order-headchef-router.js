const express = require("express");
const orderrouter_employee_headchef = express.Router();
const ordercontroller = require("../../../controllers/Employee/HeadChef/Order/order_chef-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");


orderrouter_employee_headchef.route("/GetAssignedItem/:ownerId/:employeeId").get(roleMiddleware, ordercontroller.getAllAssignedOrders);
orderrouter_employee_headchef.route("/UpdateItemStatus/:ownerId").put(roleMiddleware, ordercontroller.updateItemStatus);


module.exports = orderrouter_employee_headchef;