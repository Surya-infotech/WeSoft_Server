const express = require("express");
const cartrouter_employee_cashier = express.Router();
const CartController = require("../../../controllers/Employee/Cashier/Cart/cart-controller");
const couponcontroller = require("../../../controllers/OwnerPanel/Marketing/coupon-controller");
const membershipcontroller = require("../../../controllers/OwnerPanel/Marketing/membership-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");

cartrouter_employee_cashier.route("/AddOrder/:employeeid/:branchid/:ownerid").post(roleMiddleware, CartController.add_order);
cartrouter_employee_cashier.route("/GetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, couponcontroller.get_branch_coupons_pos);
cartrouter_employee_cashier.route("/ValidateCoupon/:ownerId/:branchId").post(roleMiddleware, couponcontroller.validate_coupon_pos);
cartrouter_employee_cashier.route("/ValidateMembership/:ownerId/:branchId").post(roleMiddleware, membershipcontroller.validate_membership_pos);

module.exports = cartrouter_employee_cashier;