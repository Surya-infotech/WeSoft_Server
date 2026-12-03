const express = require("express");
const cartRouter = express.Router();
const searchCustomerController = require("../../../controllers/Employee/Waiter/Cart/Searchcustomer-controller");
const OrderController = require("../../../controllers/Employee/Waiter/Cart/Order-controller");
const couponcontroller = require("../../../controllers/OwnerPanel/Marketing/coupon-controller");
const membershipcontroller = require("../../../controllers/OwnerPanel/Marketing/membership-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");

cartRouter.route("/SearchByMobile/:fullMobileNumber").get(roleMiddleware, searchCustomerController.searchCustomerByMobile);

cartRouter.route("/AddOrder/:employeeid/:branchid/:ownerid").post(roleMiddleware, OrderController.add_order);
cartRouter.route("/UpdateOrder/:employeeid/:branchid/:ownerid/:orderNo/:customerid").put(roleMiddleware, OrderController.update_order);
cartRouter.route("/GetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, couponcontroller.get_branch_coupons_pos);
cartRouter.route("/ValidateCoupon/:ownerId/:branchId").post(roleMiddleware, couponcontroller.validate_coupon_pos);
cartRouter.route("/ValidateMembership/:ownerId/:branchId").post(roleMiddleware, membershipcontroller.validate_membership_pos);

module.exports = cartRouter;