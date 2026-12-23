const express = require("express");
const marketingrouter_Owner = express.Router();
const bannercontroller = require("../../controllers/OwnerPanel/Marketing/banner-controller");
const couponcontroller = require("../../controllers/OwnerPanel/Marketing/coupon-controller");
const subscribercontroller = require("../../controllers/OwnerPanel/Marketing/subscriber-controller");
const membershipcontroller = require("../../controllers/OwnerPanel/Marketing/membership-controller");
const rewardcontroller = require("../../controllers/OwnerPanel/Marketing/reward-controller");
const giftcardcontroller = require("../../controllers/OwnerPanel/Marketing/giftcard-controller");
const cashbackcontroller = require("../../controllers/OwnerPanel/Marketing/cashback-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireCoupon = requireModule("coupon");
const requireMembership = requireModule("membership");
const requireRewards = requireModule("rewards");
const requireGiftCards = requireModule("giftcards");
const requireCashback = requireModule("cashback");

// Banner Management
marketingrouter_Owner.route("/GetBanners/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.get_banners);
marketingrouter_Owner.route("/AddBanner/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.add_banner);
marketingrouter_Owner.route("/GetBanner/:ownerId/:bannerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.edit_banner);
marketingrouter_Owner.route("/UpdateBanner_status/:ownerId/:bannerId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.update_banner_status);
marketingrouter_Owner.route("/EditBanner/:ownerId/:bannerId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.update_banner);
marketingrouter_Owner.route("/DeleteBanner/:ownerId/:bannerId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, bannercontroller.delete_banner);

// Order Coupon Management
marketingrouter_Owner.route("/GetAllCoupons/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponcontroller.get_all_coupons);
marketingrouter_Owner.route("/AddCoupon/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponcontroller.add_coupon);
marketingrouter_Owner.route("/UpdateCoupon/:ownerId/:couponId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponcontroller.update_coupon);
marketingrouter_Owner.route("/ToggleCouponStatus/:ownerId/:couponId").patch(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponcontroller.toggle_coupon_status);
marketingrouter_Owner.route("/DeleteCoupon/:ownerId/:couponId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponcontroller.delete_coupon);

// Newsletter Subscribers Management
marketingrouter_Owner.route("/GetSubscribers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscribercontroller.get_subscribers);
marketingrouter_Owner.route("/SendSubscriberEmail/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, subscribercontroller.send_subscriber_email);

// Membership Plans & Member Directory Management
marketingrouter_Owner.route("/GetMembershipFormDependencies/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_membership_form_dependencies);
marketingrouter_Owner.route("/GetMembershipPlans/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_membership_plans);
marketingrouter_Owner.route("/GetMembershipPlan/:ownerId/:planId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_membership_plan_by_id);
marketingrouter_Owner.route("/AddMembershipPlan/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.add_membership_plan);
marketingrouter_Owner.route("/UpdateMembershipPlan/:ownerId/:planId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.update_membership_plan);
marketingrouter_Owner.route("/ToggleMembershipPlanStatus/:ownerId/:planId").patch(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.toggle_membership_plan_status);
marketingrouter_Owner.route("/DeleteMembershipPlan/:ownerId/:planId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.delete_membership_plan);

marketingrouter_Owner.route("/GetMembers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_members);
marketingrouter_Owner.route("/GetMemberDetails/:ownerId/:membershipId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_member_details);
marketingrouter_Owner.route("/CreateMembershipPaymentLink/:ownerId/:membershipId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.create_membership_payment_link);
marketingrouter_Owner.route("/GetMembershipPaymentLinkStatus/:ownerId/:membershipId/:transactionRef").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipcontroller.get_membership_payment_link_status);

// Loyalty Points & Rewards Management
marketingrouter_Owner.route("/RewardProgram/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireRewards, rewardcontroller.get_reward_program);
marketingrouter_Owner.route("/RewardProgram/:ownerId/:businessId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireRewards, rewardcontroller.save_reward_program);

// Gift Cards Management
marketingrouter_Owner.route("/GiftCardSettings/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.get_gift_card_settings);
marketingrouter_Owner.route("/GiftCardSettings/:ownerId/:businessId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.save_gift_card_settings);
marketingrouter_Owner.route("/GetGiftCards/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.get_gift_cards);
marketingrouter_Owner.route("/GetGiftCardDetails/:ownerId/:giftCardId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.get_gift_card_details);
marketingrouter_Owner.route("/IssueGiftCard/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.issue_gift_card);
marketingrouter_Owner.route("/UpdateGiftCardStatus/:ownerId/:giftCardId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardcontroller.update_gift_card_status);

// Cashback & Customer Wallet Management
marketingrouter_Owner.route("/CashbackRules/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.get_cashback_rules);
marketingrouter_Owner.route("/CashbackRules/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.create_cashback_rule);
marketingrouter_Owner.route("/CashbackRules/:ownerId/:ruleId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.update_cashback_rule);
marketingrouter_Owner.route("/CashbackRules/:ownerId/:ruleId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.delete_cashback_rule);
marketingrouter_Owner.route("/GetWalletAccounts/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.get_wallet_accounts);
marketingrouter_Owner.route("/GetWalletLedger/:ownerId/:customerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackcontroller.get_wallet_ledger);

module.exports = marketingrouter_Owner;
