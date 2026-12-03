const express = require("express");
const marketingrouter_Owner = express.Router();
const bannercontroller = require("../../controllers/OwnerPanel/Marketing/banner-controller");
const couponcontroller = require("../../controllers/OwnerPanel/Marketing/coupon-controller");
const subscribercontroller = require("../../controllers/OwnerPanel/Marketing/subscriber-controller");
const membershipcontroller = require("../../controllers/OwnerPanel/Marketing/membership-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");

// Banner Management
marketingrouter_Owner.route("/GetBanners/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.get_banners);
marketingrouter_Owner.route("/AddBanner/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.add_banner);
marketingrouter_Owner.route("/GetBanner/:ownerId/:bannerId").get(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.edit_banner);
marketingrouter_Owner.route("/UpdateBanner_status/:ownerId/:bannerId").put(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.update_banner_status);
marketingrouter_Owner.route("/EditBanner/:ownerId/:bannerId").put(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.update_banner);
marketingrouter_Owner.route("/DeleteBanner/:ownerId/:bannerId").delete(roleMiddleware, authmiddleware.authmiddleware, bannercontroller.delete_banner);

// Order Coupon Management
marketingrouter_Owner.route("/GetAllCoupons/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.get_all_coupons);
marketingrouter_Owner.route("/AddCoupon/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.add_coupon);
marketingrouter_Owner.route("/UpdateCoupon/:ownerId/:couponId").put(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.update_coupon);
marketingrouter_Owner.route("/ToggleCouponStatus/:ownerId/:couponId").patch(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.toggle_coupon_status);
marketingrouter_Owner.route("/DeleteCoupon/:ownerId/:couponId").delete(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.delete_coupon);

// Newsletter Subscribers Management
marketingrouter_Owner.route("/GetSubscribers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, subscribercontroller.get_subscribers);
marketingrouter_Owner.route("/SendSubscriberEmail/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, subscribercontroller.send_subscriber_email);

// Membership Plans & Member Directory Management
marketingrouter_Owner.route("/GetMembershipFormDependencies/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_membership_form_dependencies);
marketingrouter_Owner.route("/GetMembershipPlans/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_membership_plans);
marketingrouter_Owner.route("/GetMembershipPlan/:ownerId/:planId").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_membership_plan_by_id);
marketingrouter_Owner.route("/AddMembershipPlan/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.add_membership_plan);
marketingrouter_Owner.route("/UpdateMembershipPlan/:ownerId/:planId").put(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.update_membership_plan);
marketingrouter_Owner.route("/ToggleMembershipPlanStatus/:ownerId/:planId").patch(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.toggle_membership_plan_status);
marketingrouter_Owner.route("/DeleteMembershipPlan/:ownerId/:planId").delete(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.delete_membership_plan);

marketingrouter_Owner.route("/GetMembers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_members);
marketingrouter_Owner.route("/GetMemberDetails/:ownerId/:membershipId").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_member_details);
marketingrouter_Owner.route("/CreateMembershipPaymentLink/:ownerId/:membershipId").post(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.create_membership_payment_link);
marketingrouter_Owner.route("/GetMembershipPaymentLinkStatus/:ownerId/:membershipId/:transactionRef").get(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.get_membership_payment_link_status);

module.exports = marketingrouter_Owner;
