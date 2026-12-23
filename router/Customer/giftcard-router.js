const express = require("express");
const giftcardRouterCustomer = express.Router();
const customerGiftCardController = require("../../controllers/Customer/GiftCards/customer-giftcard-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

giftcardRouterCustomer.use(roleMiddleware);

giftcardRouterCustomer.route("/GetGiftCardConfig/:businessId/:branchId").get(verifyCustomerSessionIfTokenPresent, customerGiftCardController.get_gift_card_config);
giftcardRouterCustomer.route("/GetGiftCardConfig/:businessId").get(verifyCustomerSessionIfTokenPresent, customerGiftCardController.get_gift_card_config);
giftcardRouterCustomer.route("/CreateGiftCardPaymentSession").post(verifyCustomerSessionIfTokenPresent, customerGiftCardController.create_gift_card_payment_session);
giftcardRouterCustomer.route("/VerifyGiftCardPayment").post(verifyCustomerSessionIfTokenPresent, customerGiftCardController.verify_gift_card_payment);
giftcardRouterCustomer.route("/CheckGiftCardBalance").post(verifyCustomerSessionIfTokenPresent, customerGiftCardController.check_gift_card_balance);
giftcardRouterCustomer.route("/MyGiftCards").get(requireCustomerSession, customerGiftCardController.get_my_gift_cards);
giftcardRouterCustomer.route("/MyGiftCards/:customerId").get(requireCustomerSession, requireSelfCustomer, customerGiftCardController.get_my_gift_cards);

module.exports = giftcardRouterCustomer;
