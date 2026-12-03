const express = require("express");
const orderrouter_website = express.Router();
const ordercontroller = require("../../controllers/Customer/Order/order-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");

// Separate website order API routes powered by the User App's order controller
orderrouter_website.route("/AddOrder/:customerid/:branchid").post(roleMiddleware, ordercontroller.add_order);
orderrouter_website.route("/CreatePaymentSession/:customerid/:branchid").post(roleMiddleware, paymentcheckoutcontroller.create_order_payment_session);
orderrouter_website.route("/VerifyPaymentAndComplete").post(roleMiddleware, paymentcheckoutcontroller.verify_order_payment_and_complete);
orderrouter_website.route("/UpdateOrder/:customerid/:branchid/:orderNo").put(roleMiddleware, ordercontroller.update_order);
orderrouter_website.route("/GetAvailableCoupons/:branchid").get(roleMiddleware, ordercontroller.get_available_coupons);
orderrouter_website.route("/GetAvailableCoupons/:customerid/:branchid").get(roleMiddleware, ordercontroller.get_available_coupons);
orderrouter_website.route("/ValidateCoupon/:branchid").post(roleMiddleware, ordercontroller.validate_coupon);
orderrouter_website.route("/ValidateCoupon/:customerid/:branchid").post(roleMiddleware, ordercontroller.validate_coupon);
orderrouter_website.route("/GetOrder/:customerId").get(roleMiddleware, ordercontroller.get_order);
orderrouter_website.route("/GetOrderByOrderNo/:orderId").get(roleMiddleware, ordercontroller.get_orderdetails);

orderrouter_website.route("/SaveOrderReview/:orderId/:ownerId").post(roleMiddleware, ordercontroller.save_order_review);
orderrouter_website.route("/UpdateOrderReview/:orderId/:ownerId/:reviewId").put(roleMiddleware, ordercontroller.edit_order_review);
orderrouter_website.route("/DeleteOrderReview/:orderId/:ownerId/:reviewId").delete(roleMiddleware, ordercontroller.delete_order_review);
orderrouter_website.route("/GetOrderReview/:orderId").get(roleMiddleware, ordercontroller.get_order_review);

module.exports = orderrouter_website;