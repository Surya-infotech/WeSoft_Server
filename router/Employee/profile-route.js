const express = require("express");
const profile_employee_router = express.Router();
const jobhistorycontroller = require("../../controllers/Employee/Profile/jobhistory-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


profile_employee_router.route("/GetJobHistory/:employeeId").get(roleMiddleware, jobhistorycontroller.getJobHistoryByEmployeeId);


module.exports = profile_employee_router;