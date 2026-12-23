const express = require("express");
const settingrouter_website = express.Router();
const datetimecontroller = require("../../controllers/Customer/Setting/datetime-controller");
const deletecustomercontroller = require("../../controllers/Customer/Partials/delete-customer-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

settingrouter_website.route("/GetActivePaymentGateways/:branchId").get(roleMiddleware, paymentcheckoutcontroller.get_active_payment_gateways);

// Date and Time settings for website
settingrouter_website.route("/GetDateTime/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, datetimecontroller.get_datetime);
settingrouter_website.route("/EditDateTime/:customerId").put(roleMiddleware, requireCustomerSession, requireSelfCustomer, datetimecontroller.edit_datetime);

// Delete Account for website
settingrouter_website.route("/DeleteAccountSendOtp/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, deletecustomercontroller.sendDeleteAccountOtp);
settingrouter_website.route("/DeleteAccountVerifyAndDelete/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, deletecustomercontroller.verifyOtpAndDeleteAccount);

module.exports = settingrouter_website;