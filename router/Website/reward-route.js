const express = require("express");
const rewardRouterWebsite = express.Router();
const websiteRewardController = require("../../controllers/Website/Rewards/website-reward-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
} = require("../../middlewares/customerSessionMiddleware");

rewardRouterWebsite.route("/GetProgramAndBalance").get(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteRewardController.get_program_and_balance);
rewardRouterWebsite.route("/GetHistory").get(roleMiddleware, requireCustomerSession, websiteRewardController.get_history);
rewardRouterWebsite.route("/ValidateCheckoutReward").post(roleMiddleware, requireCustomerSession, websiteRewardController.validate_checkout_reward);

module.exports = rewardRouterWebsite;
