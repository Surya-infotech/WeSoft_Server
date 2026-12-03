const express = require("express");
const homerouter_employee_delivery = express.Router();
const homecontroller = require("../../../controllers/Employee/Delivery/Home/home-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");

homerouter_employee_delivery.route("/GetDeliveryDashboard/:ownerId/:branchId/:employeeId").get(roleMiddleware, homecontroller.get_delivery_dashboard);

module.exports = homerouter_employee_delivery;