const express = require("express");
const profile_employee_router = express.Router();
const jobhistorycontroller = require("../../controllers/Employee/Profile/jobhistory-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireSelfEmployeeParam } = require("../../middlewares/employeeSessionMiddleware");

profile_employee_router.route("/GetJobHistory/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), jobhistorycontroller.getJobHistoryByEmployeeId);

module.exports = profile_employee_router;