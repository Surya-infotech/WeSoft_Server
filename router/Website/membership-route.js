const express = require("express");
const membershiprouter_website = express.Router();
const customerMembershipController = require("../../controllers/Customer/Membership/customer-membership-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");

membershiprouter_website.route("/GetPlans").get(roleMiddleware, customerMembershipController.get_website_plans);

membershiprouter_website.route("/MembershipHistory").get(roleMiddleware, customerMembershipController.get_website_membership_history);
membershiprouter_website.route("/MembershipHistory/:customerId").get(roleMiddleware, customerMembershipController.get_website_membership_history);

membershiprouter_website.route("/ValidateForCart/:branchId").post(roleMiddleware, customerMembershipController.validate_website_membership_for_cart);
membershiprouter_website.route("/ValidateForCart/:customerId/:branchId").post(roleMiddleware, customerMembershipController.validate_website_membership_for_cart);

membershiprouter_website.route("/EnrollFreeOrTier").post(roleMiddleware, customerMembershipController.enroll_website_free_or_tier);
membershiprouter_website.route("/CreatePaymentSession").post(roleMiddleware, customerMembershipController.create_website_membership_payment_session);
membershiprouter_website.route("/VerifyPaymentAndComplete").post(roleMiddleware, customerMembershipController.verify_website_membership_payment);

module.exports = membershiprouter_website;
