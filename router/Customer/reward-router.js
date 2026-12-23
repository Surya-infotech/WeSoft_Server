const express = require("express");
const rewardRouterCustomer = express.Router();
const customerRewardController = require("../../controllers/Customer/Rewards/customer-reward-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

rewardRouterCustomer.use(roleMiddleware);

rewardRouterCustomer.route("/MyBalances").get(requireCustomerSession, customerRewardController.get_my_balances);
rewardRouterCustomer.route("/MyBalances/:customerId").get(requireCustomerSession, requireSelfCustomer, customerRewardController.get_my_balances);
rewardRouterCustomer.route("/GetBusinessProgram/:businessId/:branchId").get(verifyCustomerSessionIfTokenPresent, customerRewardController.get_business_program);
rewardRouterCustomer.route("/GetBusinessProgram/:businessId").get(verifyCustomerSessionIfTokenPresent, customerRewardController.get_business_program);
rewardRouterCustomer.route("/GetBusinessLedger/:businessId").get(requireCustomerSession, customerRewardController.get_business_ledger);
rewardRouterCustomer.route("/ValidateCheckoutReward").post(requireCustomerSession, customerRewardController.validate_customer_checkout_reward);

module.exports = rewardRouterCustomer;
