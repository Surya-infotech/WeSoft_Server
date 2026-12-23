const express = require("express");
const homerouter_employee_headchef = express.Router();
const homecontroller = require("../../../controllers/Employee/HeadChef/Home/home-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireEmployeeTenantOwnership } = require("../../../middlewares/employeeSessionMiddleware");

homerouter_employee_headchef.route("/GetOrderCounts/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_head_chef_dashboard_counts);
homerouter_employee_headchef.route("/GetMonthlyKOTCount/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_current_month_kot_counts);

module.exports = homerouter_employee_headchef;
