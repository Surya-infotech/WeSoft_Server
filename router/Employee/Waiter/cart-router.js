const express = require("express");
const cartRouter = express.Router();
const searchCustomerController = require("../../../controllers/Employee/Waiter/Cart/Searchcustomer-controller");
const OrderController = require("../../../controllers/Employee/Waiter/Cart/Order-controller");
const couponcontroller = require("../../../controllers/OwnerPanel/Marketing/coupon-controller");
const membershipcontroller = require("../../../controllers/OwnerPanel/Marketing/membership-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../../middlewares/employeeSessionMiddleware");

cartRouter.route("/SearchByMobile/:fullMobileNumber").get(roleMiddleware, requireEmployeeSession, searchCustomerController.searchCustomerByMobile);
cartRouter.route("/GuestSummary/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, searchCustomerController.get_employee_guest_summary);

cartRouter.route("/AddOrder/:employeeid/:branchid/:ownerid").post(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeid"), requireEmployeeTenantOwnership, OrderController.add_order);
cartRouter.route("/UpdateOrder/:employeeid/:branchid/:ownerid/:orderNo/:customerid").put(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeid"), requireEmployeeTenantOwnership, OrderController.update_order);
cartRouter.route("/GetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, couponcontroller.get_branch_coupons_pos);
cartRouter.route("/ValidateCoupon/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, couponcontroller.validate_coupon_pos);
cartRouter.route("/ValidateMembership/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, membershipcontroller.validate_membership_pos);

module.exports = cartRouter;
