const express = require("express");
const cartrouter_employee_cashier = express.Router();
const CartController = require("../../../controllers/Employee/Cashier/Cart/cart-controller");
const couponcontroller = require("../../../controllers/OwnerPanel/Marketing/coupon-controller");
const membershipcontroller = require("../../../controllers/OwnerPanel/Marketing/membership-controller");
const searchCustomerController = require("../../../controllers/Employee/Waiter/Cart/Searchcustomer-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

cartrouter_employee_cashier.route("/AddOrder/:employeeid/:branchid/:ownerid").post(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeid"), requireEmployeeTenantOwnership, CartController.add_order);
cartrouter_employee_cashier.route("/GetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, couponcontroller.get_branch_coupons_pos);
cartrouter_employee_cashier.route("/ValidateCoupon/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, couponcontroller.validate_coupon_pos);
cartrouter_employee_cashier.route("/ValidateMembership/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, membershipcontroller.validate_membership_pos);
cartrouter_employee_cashier.route("/GuestSummary/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, searchCustomerController.get_employee_guest_summary);

module.exports = cartrouter_employee_cashier;