const express = require("express");
const homerouter_employee_delivery = express.Router();
const homecontroller = require("../../../controllers/Employee/Delivery/Home/home-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

homerouter_employee_delivery.route("/GetDeliveryDashboard/:ownerId/:branchId/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), requireEmployeeTenantOwnership, homecontroller.get_delivery_dashboard);

module.exports = homerouter_employee_delivery;
