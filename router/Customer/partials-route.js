const express = require("express");
const partialsrouter_customer = express.Router();
const authmiddleware = require("../../src/auth");
const signincontroller = require("../../controllers/Customer/Partials/signin-controller");
const profilecontroller = require("../../controllers/Customer/Partials/profile-controller");
const deletecustomercontroller = require("../../controllers/Customer/Partials/delete-customer-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

partialsrouter_customer.route("/SigninPhoneSendOtp").post(roleMiddleware, signincontroller.signinWithPhoneSendOtp);
partialsrouter_customer.route("/VerifySignInPhoneOtp").post(roleMiddleware, signincontroller.signinWithPhoneVerify);
partialsrouter_customer.route("/Logout").post(roleMiddleware, signincontroller.logoutCustomer);
partialsrouter_customer.route("/save-fcm-token").post(roleMiddleware, authmiddleware.authmiddleware, signincontroller.saveCustomerFcmToken);

partialsrouter_customer.route("/GetProfile/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, profilecontroller.getCustomer);
partialsrouter_customer.route("/UpdateProfile/:customerId").put(roleMiddleware, requireCustomerSession, requireSelfCustomer, profilecontroller.updateCustomer);

partialsrouter_customer.route("/DeleteAccountSendOtp/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, deletecustomercontroller.sendDeleteAccountOtp);
partialsrouter_customer.route("/DeleteAccountVerifyAndDelete/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, deletecustomercontroller.verifyOtpAndDeleteAccount);

module.exports = partialsrouter_customer;