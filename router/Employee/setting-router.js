const express = require("express");
const settingrouter_employee = express.Router();
const datetimecontroller = require("../../controllers/Employee/Setting/datetime-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


settingrouter_employee.route("/GetDateTime/:employeeId").get(roleMiddleware, datetimecontroller.get_datetime);
settingrouter_employee.route("/EditDateTime/:employeeId").put(roleMiddleware, datetimecontroller.edit_datetime);


module.exports = settingrouter_employee;