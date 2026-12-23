const express = require("express");
const cashbackRouterCustomer = express.Router();
const customerCashbackController = require("../../controllers/Customer/Cashback/customer-cashback-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

cashbackRouterCustomer.use(roleMiddleware);

cashbackRouterCustomer.route("/GetCashbackConfig/:businessId/:branchId").get(verifyCustomerSessionIfTokenPresent, customerCashbackController.get_cashback_config);
cashbackRouterCustomer.route("/GetCashbackConfig/:businessId").get(verifyCustomerSessionIfTokenPresent, customerCashbackController.get_cashback_config);
cashbackRouterCustomer.route("/MyWallet").get(requireCustomerSession, customerCashbackController.get_my_wallet);
cashbackRouterCustomer.route("/MyWallet/:customerId").get(requireCustomerSession, requireSelfCustomer, customerCashbackController.get_my_wallet);

module.exports = cashbackRouterCustomer;
