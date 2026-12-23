const express = require("express");
const membershiprouter_website = express.Router();
const customerMembershipController = require("../../controllers/Customer/Membership/customer-membership-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

membershiprouter_website.route("/GetPlans").get(roleMiddleware, customerMembershipController.get_website_plans);

membershiprouter_website.route("/MembershipHistory").get(roleMiddleware, requireCustomerSession, customerMembershipController.get_website_membership_history);
membershiprouter_website.route("/MembershipHistory/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, customerMembershipController.get_website_membership_history);

membershiprouter_website.route("/ValidateForCart/:branchId").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, customerMembershipController.validate_website_membership_for_cart);
membershiprouter_website.route("/ValidateForCart/:customerId/:branchId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, customerMembershipController.validate_website_membership_for_cart);

membershiprouter_website.route("/EnrollFreeOrTier").post(roleMiddleware, requireCustomerSession, customerMembershipController.enroll_website_free_or_tier);
membershiprouter_website.route("/CreatePaymentSession").post(roleMiddleware, requireCustomerSession, customerMembershipController.create_website_membership_payment_session);
membershiprouter_website.route("/VerifyPaymentAndComplete").post(roleMiddleware, customerMembershipController.verify_website_membership_payment);

module.exports = membershiprouter_website;
