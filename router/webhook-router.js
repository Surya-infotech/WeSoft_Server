const express = require("express");
const webhookRouter = express.Router();
const paymentCheckoutController = require("../controllers/Customer/Payment/payment-checkout-controller");

// Raw JSON body preserved for exact Stripe/Razorpay/PayPal webhook signature verification
webhookRouter
    .route("/CustomerPayment/:ownerId/:businessId/:provider")
    .post(
        express.raw({ type: "application/json" }),
        paymentCheckoutController.webhook_customer_payment
    );

module.exports = webhookRouter;
