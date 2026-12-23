const express = require("express");
const settingrouter_customer = express.Router();
const datetimecontroller = require("../../controllers/Customer/Setting/datetime-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

settingrouter_customer.route("/GetDateTime/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, datetimecontroller.get_datetime);
settingrouter_customer.route("/EditDateTime/:customerId").put(roleMiddleware, requireCustomerSession, requireSelfCustomer, datetimecontroller.edit_datetime);

module.exports = settingrouter_customer;