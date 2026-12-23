const express = require("express");
const homerouter_employee_chef = express.Router();
const homecontroller = require("../../../controllers/Employee/Chef/Home/home-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

homerouter_employee_chef.route("/GetOrderCounts/:ownerId/:branchId/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), requireEmployeeTenantOwnership, homecontroller.get_chef_dashboard_counts);
homerouter_employee_chef.route("/GetMonthlyKOTCount/:ownerId/:branchId/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), requireEmployeeTenantOwnership, homecontroller.get_employee_item_counts_weekly);

module.exports = homerouter_employee_chef;
