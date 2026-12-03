const express = require("express");
const homerouter_owner = express.Router();
const dashboardcontroller = require("../../controllers/OwnerPanel/Home/dashboard-controller");
const kotcontroller = require("../../controllers/OwnerPanel/Home/kot-controller");
const ordercontroller = require("../../controllers/OwnerPanel/Home/order-controller");
const tablereservationcontroller = require("../../controllers/OwnerPanel/Home/tablereservation-controller");
const poscontroller = require("../../controllers/OwnerPanel/Home/pos-controller");
const publicposcontroller = require("../../controllers/OwnerPanel/Home/public-pos-controller");
const tableorderscontroller = require("../../controllers/OwnerPanel/Home/tableorders-controller");
const posregistershiftcontroller = require("../../controllers/OwnerPanel/Home/posregistershift-controller");
const customerdisplaycontroller = require("../../controllers/OwnerPanel/Home/customerdisplay-controller");
const couponcontroller = require("../../controllers/OwnerPanel/Marketing/coupon-controller");
const membershipcontroller = require("../../controllers/OwnerPanel/Marketing/membership-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");


homerouter_owner.route("/GetAllFiscalYear/:ownerId").get(publicposcontroller.public_get_fiscalyear);
homerouter_owner.route("/GetDashboard/:ownerId/:selectedBranch/:selectedFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, dashboardcontroller.getdashboardCount);

homerouter_owner.route("/GetKotDetails/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, kotcontroller.getkotdetails);
homerouter_owner.route("/PublicKotDisplay/:ownerId/:branchId/:stationId").get(kotcontroller.getAllKotDetails);
homerouter_owner.route("/BumpKotStatus/:ownerId/:branchId").put(roleMiddleware, authmiddleware.authmiddleware, kotcontroller.bumpKotStatus);
homerouter_owner.route("/PublicBumpKotStatus/:ownerId/:branchId").put(kotcontroller.bumpKotStatus);
homerouter_owner.route("/PublicRecentCompletedKots/:ownerId/:branchId").get(kotcontroller.getRecentCompletedKots);
homerouter_owner.route("/RecentCompletedKots/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, kotcontroller.getRecentCompletedKots);
homerouter_owner.route("/RecentCancelledKots/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, kotcontroller.getRecentCancelledKots);
homerouter_owner.route("/PublicRecentCancelledKots/:ownerId/:branchId").get(kotcontroller.getRecentCancelledKots);

homerouter_owner.route("/GetItemDetails/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, poscontroller.get_itemcategory);
homerouter_owner.route("/PosAddOrder/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, poscontroller.add_order);
homerouter_owner.route("/PosGetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.get_branch_coupons_pos);
homerouter_owner.route("/PosValidateCoupon/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, couponcontroller.validate_coupon_pos);
homerouter_owner.route("/PosValidateMembership/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, membershipcontroller.validate_membership_pos);
homerouter_owner.route("/ApplyCoupon/:ownerId/:orderId").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.apply_coupon_to_order);

// Public POS Endpoints (No login required)
homerouter_owner.route("/PublicPosGetItemDetails/:ownerId/:branchId").get(publicposcontroller.public_get_itemcategory);
homerouter_owner.route("/PublicPosAddOrder/:ownerId/:branchId").post(publicposcontroller.public_add_order);
homerouter_owner.route("/PublicPosGetAvailableCoupons/:ownerId/:branchId").get(couponcontroller.get_branch_coupons_pos);
homerouter_owner.route("/PublicPosValidateCoupon/:ownerId/:branchId").post(couponcontroller.validate_coupon_pos);
homerouter_owner.route("/PublicPosValidateMembership/:ownerId/:branchId").post(membershipcontroller.validate_membership_pos);
homerouter_owner.route("/PublicPosGetBranches/:ownerId").get(publicposcontroller.public_get_branches_statustrue);
homerouter_owner.route("/PublicPosGetFiscalYear/:ownerId").get(publicposcontroller.public_get_fiscalyear);
homerouter_owner.route("/PublicPosGetTables/:ownerId/:branchId").get(publicposcontroller.public_get_tables);
homerouter_owner.route("/PublicPosGetBranchEmployees/:ownerId/:branchId").get(publicposcontroller.public_get_branch_employees);
homerouter_owner.route("/GetPosBranchEmployees/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, publicposcontroller.public_get_branch_employees);

homerouter_owner.route("/GetAllOrderStatusDetails/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.getAllOrderStatusDetails);
homerouter_owner.route("/GetOrderDetail/:ownerId/:id").get(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.getOrderDetail);
homerouter_owner.route("/UpdatePaymentStatus/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.updatePaymentStatus);
homerouter_owner.route("/CreateOrderPaymentLink/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, paymentcheckoutcontroller.create_existing_order_payment_link);
homerouter_owner.route("/OrderPaymentLinkStatus/:ownerId/:id/:transactionRef").get(roleMiddleware, authmiddleware.authmiddleware, paymentcheckoutcontroller.get_existing_order_payment_link_status);
homerouter_owner.route("/PublicCreateOrderPaymentLink/:ownerId/:id").post(paymentcheckoutcontroller.create_existing_order_payment_link);
homerouter_owner.route("/PublicOrderPaymentLinkStatus/:ownerId/:id/:transactionRef").get(paymentcheckoutcontroller.get_existing_order_payment_link_status);
homerouter_owner.route("/PublicPosGetActivePaymentGateways/:ownerId/:branchId").get(paymentcheckoutcontroller.get_active_payment_gateways);
homerouter_owner.route("/PublicPosGetActivePaymentGateways/:branchId").get(paymentcheckoutcontroller.get_active_payment_gateways);
homerouter_owner.route("/CompleteOrder/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.complete_order);
homerouter_owner.route("/MarkOrderOnTheWay/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.mark_order_on_the_way);
homerouter_owner.route("/CancelOrder/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.cancel_order);
homerouter_owner.route("/CancelKot/:ownerId/:orderId").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.cancel_kot);
homerouter_owner.route("/CancelKotItem/:ownerId/:orderId").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.cancel_kot_item);
homerouter_owner.route("/GetDeliveryDrivers/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.get_delivery_driver_employees);
homerouter_owner.route("/AssignDriverToOrder/:orderId/:ownerId/:branchId").put(roleMiddleware, authmiddleware.authmiddleware, ordercontroller.assign_driver_to_order);


homerouter_owner.route("/GetAllTableReservations/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, tablereservationcontroller.get_tablereservations);
homerouter_owner.route("/GetTableReservationDetail/:ownerId/:id").get(roleMiddleware, authmiddleware.authmiddleware, tablereservationcontroller.get_tablereservation_details);
homerouter_owner.route("/UpdateTableReservationStatus/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, tablereservationcontroller.update_tablereservation_status);
homerouter_owner.route("/AssignReservationTable/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, tablereservationcontroller.assign_tablereservation_table);

homerouter_owner.route("/GetTableOrders/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, tableorderscontroller.get_table_orders);

// POS Register Shifts (Cash Drawer Management & Z-Reports)
homerouter_owner.route("/GetActiveShift/:ownerId/:branchId/:posStationId").get(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.get_active_shift);
homerouter_owner.route("/OpenRegisterShift/:ownerId/:branchId/:posStationId").post(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.open_shift);
homerouter_owner.route("/AddCashMovement/:ownerId/:branchId/:shiftId").post(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.add_cash_movement);
homerouter_owner.route("/GetShiftSummary/:ownerId/:branchId/:shiftId").get(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.get_shift_summary);
homerouter_owner.route("/CloseRegisterShift/:ownerId/:branchId/:shiftId").post(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.close_shift);
homerouter_owner.route("/GetShiftHistory/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, posregistershiftcontroller.get_shift_history);

// Public POS Shift Endpoints
homerouter_owner.route("/PublicGetActiveShift/:ownerId/:branchId/:posStationId").get(posregistershiftcontroller.get_active_shift);
homerouter_owner.route("/PublicOpenRegisterShift/:ownerId/:branchId/:posStationId").post(posregistershiftcontroller.open_shift);
homerouter_owner.route("/PublicAddCashMovement/:ownerId/:branchId/:shiftId").post(posregistershiftcontroller.add_cash_movement);
homerouter_owner.route("/PublicGetShiftSummary/:ownerId/:branchId/:shiftId").get(posregistershiftcontroller.get_shift_summary);
homerouter_owner.route("/PublicCloseRegisterShift/:ownerId/:branchId/:shiftId").post(posregistershiftcontroller.close_shift);
homerouter_owner.route("/PublicGetShiftHistory/:ownerId/:branchId").get(posregistershiftcontroller.get_shift_history);

// Public Customer Facing Display Endpoints (No login required)
homerouter_owner.route("/PublicCustomerDisplay/:ownerId/:branchId/:stationId").get(customerdisplaycontroller.public_get_customer_display);
homerouter_owner.route("/PublicSyncCustomerDisplay/:ownerId/:branchId/:stationId").post(customerdisplaycontroller.public_sync_customer_display);

module.exports = homerouter_owner;