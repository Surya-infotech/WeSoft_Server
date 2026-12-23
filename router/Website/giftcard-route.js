const express = require("express");
const giftcardRouterWebsite = express.Router();
const websiteGiftCardController = require("../../controllers/Website/GiftCards/website-giftcard-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
} = require("../../middlewares/customerSessionMiddleware");

giftcardRouterWebsite.route("/GetGiftCardConfig").get(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteGiftCardController.get_gift_card_config);
giftcardRouterWebsite.route("/CreateGiftCardPaymentSession").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteGiftCardController.create_gift_card_payment_session);
giftcardRouterWebsite.route("/VerifyGiftCardPayment").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteGiftCardController.verify_gift_card_payment);
giftcardRouterWebsite.route("/CheckGiftCardBalance").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, websiteGiftCardController.check_gift_card_balance);
giftcardRouterWebsite.route("/MyGiftCards").get(roleMiddleware, requireCustomerSession, websiteGiftCardController.get_my_gift_cards);

module.exports = giftcardRouterWebsite;
