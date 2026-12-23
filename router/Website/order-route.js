const express = require("express");
const orderrouter_website = express.Router();
const ordercontroller = require("../../controllers/Customer/Order/order-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomerLower = requireSelfCustomerParam("customerid");
const requireSelfCustomerCamel = requireSelfCustomerParam("customerId");

// Separate website order API routes powered by the User App's order controller
orderrouter_website.route("/AddOrder/:customerid/:branchid").post(roleMiddleware, requireCustomerSession, requireSelfCustomerLower, ordercontroller.add_order);
orderrouter_website.route("/CreatePaymentSession/:customerid/:branchid").post(roleMiddleware, requireCustomerSession, requireSelfCustomerLower, paymentcheckoutcontroller.create_order_payment_session);
orderrouter_website.route("/QuoteExistingOrderPayment/:customerId/:orderId").post(roleMiddleware, requireCustomerSession, requireSelfCustomerCamel, paymentcheckoutcontroller.quote_customer_existing_order_settlement);
orderrouter_website.route("/SettleExistingOrder/:customerId/:orderId").post(roleMiddleware, requireCustomerSession, requireSelfCustomerCamel, paymentcheckoutcontroller.create_customer_existing_order_payment_session);
orderrouter_website.route("/VerifyPaymentAndComplete").post(roleMiddleware, paymentcheckoutcontroller.verify_order_payment_and_complete);
orderrouter_website.route("/UpdateOrder/:customerid/:branchid/:orderNo").put(roleMiddleware, requireCustomerSession, requireSelfCustomerLower, ordercontroller.update_order);
orderrouter_website.route("/GetAvailableCoupons/:branchid").get(roleMiddleware, verifyCustomerSessionIfTokenPresent, ordercontroller.get_available_coupons);
orderrouter_website.route("/GetAvailableCoupons/:customerid/:branchid").get(roleMiddleware, requireCustomerSession, requireSelfCustomerLower, ordercontroller.get_available_coupons);
orderrouter_website.route("/ValidateCoupon/:branchid").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, ordercontroller.validate_coupon);
orderrouter_website.route("/ValidateCoupon/:customerid/:branchid").post(roleMiddleware, requireCustomerSession, requireSelfCustomerLower, ordercontroller.validate_coupon);
orderrouter_website.route("/GetOrder/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomerCamel, ordercontroller.get_order);
orderrouter_website.route("/GetOrderByOrderNo/:orderId").get(roleMiddleware, requireCustomerSession, ordercontroller.get_orderdetails);

orderrouter_website.route("/SaveOrderReview/:orderId/:ownerId").post(roleMiddleware, requireCustomerSession, ordercontroller.save_order_review);
orderrouter_website.route("/UpdateOrderReview/:orderId/:ownerId/:reviewId").put(roleMiddleware, requireCustomerSession, ordercontroller.edit_order_review);
orderrouter_website.route("/DeleteOrderReview/:orderId/:ownerId/:reviewId").delete(roleMiddleware, requireCustomerSession, ordercontroller.delete_order_review);
orderrouter_website.route("/GetOrderReview/:orderId").get(roleMiddleware, ordercontroller.get_order_review);

module.exports = orderrouter_website;