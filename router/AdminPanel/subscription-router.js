const express = require("express");
const subscriptionrouter_admin = express.Router();
const plancontroller = require("../../controllers/AdminPanel/Subscription/plan-controller");
const couponcontroller = require("../../controllers/AdminPanel/Subscription/coupon-controller");
const addoncontroller = require("../../controllers/AdminPanel/Subscription/addon-controller");
const subscriptionhistorycontroller = require("../../controllers/AdminPanel/Subscription/subscriptionhistory-controller");
const referralcontroller = require("../../controllers/AdminPanel/Subscription/referral-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireAdmin, requireTenantOwnership } = require("../../middlewares/tenantMiddleware");

// Plan Routes
subscriptionrouter_admin.route("/GetPlans").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.get_plans);
subscriptionrouter_admin.route("/GetPlans_landingpage").get(roleMiddleware, plancontroller.get_plans_landingpage);
subscriptionrouter_admin.route("/AddPlan").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.add_plan);
subscriptionrouter_admin.route("/EditPlan/:planId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.edit_plan);
subscriptionrouter_admin.route("/UpdatePlan_status/:planId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.update_plan_status);
subscriptionrouter_admin.route("/UpdatePlan/:planId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.update_plan);
subscriptionrouter_admin.route("/DeletePlan/:planId").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, plancontroller.delete_plan);

// Coupon Routes
subscriptionrouter_admin.route("/GetCoupons").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.get_coupons);
subscriptionrouter_admin.route("/AddCoupon").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.add_coupon);
subscriptionrouter_admin.route("/EditCoupon/:couponId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.edit_coupon);
subscriptionrouter_admin.route("/UpdateCoupon/:couponId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.update_coupon);
subscriptionrouter_admin.route("/UpdateCoupon_status/:couponId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.update_coupon_status);
subscriptionrouter_admin.route("/DeleteCoupon/:couponId").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, couponcontroller.delete_coupon);
subscriptionrouter_admin.route("/GetCouponsByPlan/:planId").get(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.get_coupons_by_plan);

// Addon Routes
subscriptionrouter_admin.route("/GetAddons").get(roleMiddleware, authmiddleware.authmiddleware, addoncontroller.get_addons);
subscriptionrouter_admin.route("/AddAddon").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, addoncontroller.add_addon);
subscriptionrouter_admin.route("/EditAddon/:addonId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, addoncontroller.edit_addon);
subscriptionrouter_admin.route("/UpdateAddon_status/:addonId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, addoncontroller.update_addon_status);
subscriptionrouter_admin.route("/UpdateAddon/:addonId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, addoncontroller.update_addon);
subscriptionrouter_admin.route("/DeleteAddon/:addonId").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, addoncontroller.delete_addon);

// Subscription History Routes
subscriptionrouter_admin.route("/GetAllSubscriptionHistory/:fiscalYearId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, subscriptionhistorycontroller.get_all_subscription_history);
subscriptionrouter_admin.route("/GetSubscriptionHistory/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.get_owner_subscription_history);
subscriptionrouter_admin.route("/GetSubscriptionById/:subscriptionId").get(roleMiddleware, authmiddleware.authmiddleware, subscriptionhistorycontroller.get_subscription_by_id);
subscriptionrouter_admin.route("/GetSubscriptionHistoryDetails/:subscriptionId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, subscriptionhistorycontroller.get_admin_subscription_history_details);
subscriptionrouter_admin.route("/PurchasePlan/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.add_subscription_history);
subscriptionrouter_admin.route("/GetPaymentGateways").get(roleMiddleware, authmiddleware.authmiddleware, subscriptionhistorycontroller.get_active_payment_gateways);
subscriptionrouter_admin.route("/CreateRazorpayOrder/:ownerId/:planId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.create_razorpay_order);
subscriptionrouter_admin.route("/VerifyRazorpayPayment").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.verify_razorpay_payment_and_subscribe);
subscriptionrouter_admin.route("/CreatePaypalOrder/:ownerId/:planId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.create_paypal_order);
subscriptionrouter_admin.route("/VerifyPaypalPayment").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.verify_paypal_payment_and_subscribe);
subscriptionrouter_admin.route("/CreateStripeSession/:ownerId/:planId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.create_stripe_checkout_session);
subscriptionrouter_admin.route("/VerifyStripePayment").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.verify_stripe_payment_and_subscribe);
subscriptionrouter_admin.route("/CancelPlan/:ownerId/:subscriptionId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscriptionhistorycontroller.cancel_plan);

// Referral
subscriptionrouter_admin.route("/GetReferralHistory").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, referralcontroller.get_all_referral_history);
subscriptionrouter_admin.route("/GetReferralDetails/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, referralcontroller.get_owner_referral_details);

module.exports = subscriptionrouter_admin;