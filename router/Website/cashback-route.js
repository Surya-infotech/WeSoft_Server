const express = require("express");
const cashbackRouterWebsite = express.Router();
const websiteCashbackController = require("../../controllers/Website/Cashback/website-cashback-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
} = require("../../middlewares/customerSessionMiddleware");

cashbackRouterWebsite.route("/GetCashbackConfig").get(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteCashbackController.get_cashback_config);
cashbackRouterWebsite.route("/MyWallet").get(roleMiddleware, requireCustomerSession, websiteCashbackController.get_my_wallet);

module.exports = cashbackRouterWebsite;
