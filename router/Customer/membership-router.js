const express = require("express");
const membershiprouter_customer = express.Router();
const customerMembershipController = require("../../controllers/Customer/Membership/customer-membership-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

membershiprouter_customer.route("/GetBusinessPlans/:ownerId/:businessId").get(roleMiddleware, customerMembershipController.get_customer_business_plans);
membershiprouter_customer.route("/GetPlansByBranch/:branchId").get(roleMiddleware, customerMembershipController.get_customer_business_plans);

membershiprouter_customer.route("/MyMemberships/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, customerMembershipController.get_customer_my_memberships);
membershiprouter_customer.route("/MyMembershipForBusiness/:customerId/:ownerId/:businessId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, customerMembershipController.get_customer_business_membership);

membershiprouter_customer.route("/ValidateForCart/:customerId/:branchId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, customerMembershipController.validate_customer_membership_for_cart);
membershiprouter_customer.route("/ValidateForCart/:branchId").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, customerMembershipController.validate_customer_membership_for_cart);

membershiprouter_customer.route("/EnrollFreeOrTier").post(roleMiddleware, requireCustomerSession, customerMembershipController.enroll_customer_free_or_tier);
membershiprouter_customer.route("/CreatePaymentSession").post(roleMiddleware, requireCustomerSession, customerMembershipController.create_customer_membership_payment_session);
membershiprouter_customer.route("/VerifyPaymentAndComplete").post(roleMiddleware, customerMembershipController.verify_customer_membership_payment);

module.exports = membershiprouter_customer;
