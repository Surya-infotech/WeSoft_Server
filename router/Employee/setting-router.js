const express = require("express");
const settingrouter_employee = express.Router();
const datetimecontroller = require("../../controllers/Employee/Setting/datetime-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireSelfEmployeeParam } = require("../../middlewares/employeeSessionMiddleware");

const requireSelfEmployee = requireSelfEmployeeParam("employeeId");

settingrouter_employee.route("/GetDateTime/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployee, datetimecontroller.get_datetime);
settingrouter_employee.route("/EditDateTime/:employeeId").put(roleMiddleware, requireEmployeeSession, requireSelfEmployee, datetimecontroller.edit_datetime);

module.exports = settingrouter_employee;