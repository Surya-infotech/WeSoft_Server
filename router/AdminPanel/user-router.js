const express = require("express");
const userrouter = express.Router();
const ownercontroller = require("../../controllers/AdminPanel/Users/owner-coontroller");
const employeecontroller = require("../../controllers/AdminPanel/Users/employee-controller");
const customercontroller = require("../../controllers/AdminPanel/Users/customer-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireAdmin } = require("../../middlewares/tenantMiddleware");


userrouter.route("/GetOwners").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, ownercontroller.get_owner);
userrouter.route("/UpdateOwner_status/:ownerid").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, ownercontroller.updateowner_status);
userrouter.route("/ImpersonateOwner/:ownerid").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, ownercontroller.impersonate_owner);


userrouter.route("/GetEmployees").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, employeecontroller.get_employee_details);
userrouter.route("/UpdateEmployee_status/:employeeid").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, employeecontroller.updateemployee_status);


userrouter.route("/GetCustomers").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, customercontroller.get_customer_details);
userrouter.route("/UpdateCustomer_status/:customerid").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, customercontroller.update_customer_status);

module.exports = userrouter;