const express = require("express");
const settingrouter_customer = express.Router();
const datetimecontroller = require("../../controllers/Customer/Setting/datetime-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


settingrouter_customer.route("/GetDateTime/:customerId").get(roleMiddleware, datetimecontroller.get_datetime);
settingrouter_customer.route("/EditDateTime/:customerId").put(roleMiddleware, datetimecontroller.edit_datetime);


module.exports = settingrouter_customer;