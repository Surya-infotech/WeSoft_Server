const express = require("express");
const homerouter_employee_host = express.Router();
const homecontroller = require("../../../controllers/Employee/Host/Home/home-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");

homerouter_employee_host.route("/GetTableDetails/:ownerId/:branchId").get(roleMiddleware, homecontroller.get_tables_by_branch);


module.exports = homerouter_employee_host;