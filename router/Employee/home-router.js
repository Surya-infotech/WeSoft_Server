const express = require("express");
const homerouter_employee = express.Router();
const homecontroller = require("../../controllers/Employee/Home/home-controller");
const qrcodecontroller = require("../../controllers/Employee/Home/qrcode-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


homerouter_employee.route("/GetEmployeeDetails/:employeeId").get(roleMiddleware, homecontroller.get_employeedetails);
homerouter_employee.route("/GetItemcategory/:ownerId/:branchId").get(roleMiddleware, homecontroller.get_itemcategory);
homerouter_employee.route("/GetItemDetails/:ownerId/:itemId").get(roleMiddleware, homecontroller.get_itemdetails);
homerouter_employee.route("/GetTableDetails/:ownerId/:branchId/:tableId").get(roleMiddleware, qrcodecontroller.get_tabledetails);
homerouter_employee.route("/GetWaiterRequests/:ownerId/:branchId").get(roleMiddleware, homecontroller.get_waiter_requests);
homerouter_employee.route("/AcknowledgeWaiterRequest/:ownerId/:requestId").put(roleMiddleware, homecontroller.acknowledge_waiter_request);


module.exports = homerouter_employee;