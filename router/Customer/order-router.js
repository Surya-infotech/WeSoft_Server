const express = require("express");
const orderrouter_customer = express.Router();
const ordercontroller = require("../../controllers/Customer/Order/order-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


orderrouter_customer.route("/AddOrder/:customerid/:branchid").post(roleMiddleware, ordercontroller.add_order);
orderrouter_customer.route("/CreatePaymentSession/:customerid/:branchid").post(roleMiddleware, paymentcheckoutcontroller.create_order_payment_session);
orderrouter_customer.route("/VerifyPaymentAndComplete").post(roleMiddleware, paymentcheckoutcontroller.verify_order_payment_and_complete);
orderrouter_customer.route("/RazorpayHostedCheckout/:branchId/:transactionRef").get(paymentcheckoutcontroller.render_razorpay_hosted_checkout);
orderrouter_customer.route("/AppPaymentCallback").get(paymentcheckoutcontroller.render_app_payment_callback);
orderrouter_customer.route("/PayLink/:branchId/:transactionRef").get(paymentcheckoutcontroller.render_public_pay_link_page);
orderrouter_customer.route("/PayLinkCallback").get(paymentcheckoutcontroller.render_public_pay_link_callback);
orderrouter_customer.route("/UpdateOrder/:customerid/:branchid/:orderNo").put(roleMiddleware, ordercontroller.update_order);
orderrouter_customer.route("/GetAvailableCoupons/:branchid").get(roleMiddleware, ordercontroller.get_available_coupons);
orderrouter_customer.route("/GetAvailableCoupons/:customerid/:branchid").get(roleMiddleware, ordercontroller.get_available_coupons);
orderrouter_customer.route("/ValidateCoupon/:branchid").post(roleMiddleware, ordercontroller.validate_coupon);
orderrouter_customer.route("/ValidateCoupon/:customerid/:branchid").post(roleMiddleware, ordercontroller.validate_coupon);
orderrouter_customer.route("/GetOrder/:customerId").get(roleMiddleware, ordercontroller.get_order);
orderrouter_customer.route("/GetOrderByOrderNo/:orderId").get(roleMiddleware, ordercontroller.get_orderdetails);

orderrouter_customer.route("/SaveOrderReview/:orderId/:ownerId").post(roleMiddleware, ordercontroller.save_order_review);
orderrouter_customer.route("/UpdateOrderReview/:orderId/:ownerId/:reviewId").put(roleMiddleware, ordercontroller.edit_order_review);
orderrouter_customer.route("/DeleteOrderReview/:orderId/:ownerId/:reviewId").delete(roleMiddleware, ordercontroller.delete_order_review);
orderrouter_customer.route("/GetOrderReview/:orderId").get(roleMiddleware, ordercontroller.get_order_review);

module.exports = orderrouter_customer;