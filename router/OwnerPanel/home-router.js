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
const rewardcontroller = require("../../controllers/OwnerPanel/Marketing/reward-controller");
const giftcardcontroller = require("../../controllers/OwnerPanel/Marketing/giftcard-controller");
const cashbackcontroller = require("../../controllers/OwnerPanel/Marketing/cashback-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const { requirePublicKioskScope } = require("../../middlewares/publicKioskMiddleware");
const requireTableReservation = requireModule("tablereservation");

const publicOwnerBranchScope = requirePublicKioskScope();
const publicKotDisplayScope = requirePublicKioskScope({ stationType: "kot", stationParam: "stationId", allowAllStation: true });
const publicKotBumpScope = requirePublicKioskScope({ validateBodyKotStation: true });
const publicPosOrderScope = requirePublicKioskScope({ validateBodyPosStation: true });
const publicPosStationParamScope = requirePublicKioskScope({ stationType: "pos", stationParam: "posStationId" });
const publicPosShiftScope = requirePublicKioskScope({ requireShiftParam: "shiftId" });
const publicCustomerDisplayScope = requirePublicKioskScope({ stationType: "pos", stationParam: "stationId" });
const publicBranchGatewayScope = requirePublicKioskScope({ allowBranchOnlyGatewayLookup: true });


homerouter_owner.route("/GetAllFiscalYear/:ownerId").get(publicposcontroller.public_get_fiscalyear);
homerouter_owner.route("/GetDashboard/:ownerId/:selectedBranch/:selectedFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dashboardcontroller.getdashboardCount);

homerouter_owner.route("/GetKotDetails/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotcontroller.getkotdetails);
homerouter_owner.route("/PublicKotDisplay/:ownerId/:branchId/:stationId").get(publicKotDisplayScope, kotcontroller.getAllKotDetails);
homerouter_owner.route("/BumpKotStatus/:ownerId/:branchId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotcontroller.bumpKotStatus);
homerouter_owner.route("/PublicBumpKotStatus/:ownerId/:branchId").put(publicKotBumpScope, kotcontroller.bumpKotStatus);
homerouter_owner.route("/PublicRecentCompletedKots/:ownerId/:branchId").get(publicOwnerBranchScope, kotcontroller.getRecentCompletedKots);
homerouter_owner.route("/RecentCompletedKots/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotcontroller.getRecentCompletedKots);
homerouter_owner.route("/RecentCancelledKots/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotcontroller.getRecentCancelledKots);
homerouter_owner.route("/PublicRecentCancelledKots/:ownerId/:branchId").get(publicOwnerBranchScope, kotcontroller.getRecentCancelledKots);

homerouter_owner.route("/GetItemDetails/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, poscontroller.get_itemcategory);
homerouter_owner.route("/PosAddOrder/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, poscontroller.add_order);
homerouter_owner.route("/PosGuestSummary/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, poscontroller.get_pos_guest_summary);
homerouter_owner.route("/PosGetAvailableCoupons/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, couponcontroller.get_branch_coupons_pos);
homerouter_owner.route("/PosValidateCoupon/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, couponcontroller.validate_coupon_pos);
homerouter_owner.route("/PosValidateMembership/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, membershipcontroller.validate_membership_pos);
homerouter_owner.route("/LookupCustomerRewards/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, rewardcontroller.lookup_customer_rewards_pos);
homerouter_owner.route("/CheckGiftCardBalance/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, giftcardcontroller.check_gift_card_balance_pos);
homerouter_owner.route("/LookupCustomerWallet/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, cashbackcontroller.lookup_customer_wallet_pos);

// Public POS Endpoints (Scoped Kiosk Access)
homerouter_owner.route("/PublicPosGetItemDetails/:ownerId/:branchId").get(publicOwnerBranchScope, publicposcontroller.public_get_itemcategory);
homerouter_owner.route("/PublicPosAddOrder/:ownerId/:branchId").post(publicPosOrderScope, publicposcontroller.public_add_order);
homerouter_owner.route("/PublicPosGetAvailableCoupons/:ownerId/:branchId").get(publicOwnerBranchScope, couponcontroller.get_branch_coupons_pos);
homerouter_owner.route("/PublicPosValidateCoupon/:ownerId/:branchId").post(publicOwnerBranchScope, couponcontroller.validate_coupon_pos);
homerouter_owner.route("/PublicPosValidateMembership/:ownerId/:branchId").post(publicOwnerBranchScope, membershipcontroller.validate_membership_pos);
homerouter_owner.route("/PublicPosLookupCustomerRewards/:ownerId/:branchId").get(publicOwnerBranchScope, rewardcontroller.lookup_customer_rewards_pos);
homerouter_owner.route("/PublicPosCheckGiftCardBalance/:ownerId/:branchId").post(publicOwnerBranchScope, giftcardcontroller.check_gift_card_balance_pos);
homerouter_owner.route("/PublicPosLookupCustomerWallet/:ownerId/:branchId").get(publicOwnerBranchScope, cashbackcontroller.lookup_customer_wallet_pos);
homerouter_owner.route("/PublicPosGetBranches/:ownerId").get(publicOwnerBranchScope, publicposcontroller.public_get_branches_statustrue);
homerouter_owner.route("/PublicPosGetFiscalYear/:ownerId").get(publicOwnerBranchScope, publicposcontroller.public_get_fiscalyear);
homerouter_owner.route("/PublicPosGetTables/:ownerId/:branchId").get(publicOwnerBranchScope, publicposcontroller.public_get_tables);
homerouter_owner.route("/PublicPosGetBranchEmployees/:ownerId/:branchId").get(publicOwnerBranchScope, publicposcontroller.public_get_branch_employees);
homerouter_owner.route("/GetPosBranchEmployees/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, publicposcontroller.public_get_branch_employees);

homerouter_owner.route("/GetAllOrderStatusDetails/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.getAllOrderStatusDetails);
homerouter_owner.route("/GetOrderDetail/:ownerId/:id").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.getOrderDetail);
homerouter_owner.route("/UpdatePaymentStatus/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.updatePaymentStatus);
homerouter_owner.route("/CreateOrderPaymentLink/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentcheckoutcontroller.create_existing_order_payment_link);
homerouter_owner.route("/OrderPaymentLinkStatus/:ownerId/:id/:transactionRef").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentcheckoutcontroller.get_existing_order_payment_link_status);
homerouter_owner.route("/PublicCreateOrderPaymentLink/:ownerId/:id").post(publicPosOrderScope, paymentcheckoutcontroller.create_existing_order_payment_link);
homerouter_owner.route("/PublicOrderPaymentLinkStatus/:ownerId/:id/:transactionRef").get(publicOwnerBranchScope, paymentcheckoutcontroller.get_existing_order_payment_link_status);
homerouter_owner.route("/PublicPosGetActivePaymentGateways/:ownerId/:branchId").get(publicOwnerBranchScope, paymentcheckoutcontroller.get_active_payment_gateways);
homerouter_owner.route("/PublicPosGetActivePaymentGateways/:branchId").get(publicBranchGatewayScope, paymentcheckoutcontroller.get_active_payment_gateways);
homerouter_owner.route("/CompleteOrder/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.complete_order);
homerouter_owner.route("/MarkOrderOnTheWay/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.mark_order_on_the_way);
homerouter_owner.route("/CancelOrder/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.cancel_order);
homerouter_owner.route("/CancelKot/:ownerId/:orderId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.cancel_kot);
homerouter_owner.route("/CancelKotItem/:ownerId/:orderId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.cancel_kot_item);
homerouter_owner.route("/GetDeliveryDrivers/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.get_delivery_driver_employees);
homerouter_owner.route("/AssignDriverToOrder/:orderId/:ownerId/:branchId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercontroller.assign_driver_to_order);


homerouter_owner.route("/GetAllTableReservations/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.get_tablereservations);
homerouter_owner.route("/GetTableReservationDetail/:ownerId/:id").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.get_tablereservation_details);
homerouter_owner.route("/UpdateTableReservationStatus/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.update_tablereservation_status);
homerouter_owner.route("/AssignReservationTable/:ownerId/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.assign_tablereservation_table);
homerouter_owner.route("/ReservationDepositQuote/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.get_owner_reservation_deposit_quote);
homerouter_owner.route("/AddHostTableReservation/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.add_host_tablereservation);
homerouter_owner.route("/CollectReservationDeposit/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.collect_reservation_deposit);
homerouter_owner.route("/CreateReservationDepositLink/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.create_reservation_deposit_link);
homerouter_owner.route("/ReservationDepositLinkStatus/:ownerId/:id/:transactionRef").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.get_reservation_deposit_link_status);
homerouter_owner.route("/WaiveReservationDeposit/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.waive_reservation_deposit);
homerouter_owner.route("/RefundReservationDeposit/:ownerId/:id").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.refund_reservation_deposit);
homerouter_owner.route("/GetReservationFloorAvailability/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, tablereservationcontroller.get_owner_floor_availability);

homerouter_owner.route("/GetTableOrders/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tableorderscontroller.get_table_orders);

// POS Register Shifts (Cash Drawer Management & Z-Reports)
homerouter_owner.route("/GetActiveShift/:ownerId/:branchId/:posStationId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.get_active_shift);
homerouter_owner.route("/OpenRegisterShift/:ownerId/:branchId/:posStationId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.open_shift);
homerouter_owner.route("/AddCashMovement/:ownerId/:branchId/:shiftId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.add_cash_movement);
homerouter_owner.route("/GetShiftSummary/:ownerId/:branchId/:shiftId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.get_shift_summary);
homerouter_owner.route("/CloseRegisterShift/:ownerId/:branchId/:shiftId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.close_shift);
homerouter_owner.route("/GetShiftHistory/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posregistershiftcontroller.get_shift_history);

// Public POS Shift Endpoints (Scoped Kiosk Access)
homerouter_owner.route("/PublicGetActiveShift/:ownerId/:branchId/:posStationId").get(publicPosStationParamScope, posregistershiftcontroller.get_active_shift);
homerouter_owner.route("/PublicOpenRegisterShift/:ownerId/:branchId/:posStationId").post(publicPosStationParamScope, posregistershiftcontroller.open_shift);
homerouter_owner.route("/PublicAddCashMovement/:ownerId/:branchId/:shiftId").post(publicPosShiftScope, posregistershiftcontroller.add_cash_movement);
homerouter_owner.route("/PublicGetShiftSummary/:ownerId/:branchId/:shiftId").get(publicPosShiftScope, posregistershiftcontroller.get_shift_summary);
homerouter_owner.route("/PublicCloseRegisterShift/:ownerId/:branchId/:shiftId").post(publicPosShiftScope, posregistershiftcontroller.close_shift);
homerouter_owner.route("/PublicGetShiftHistory/:ownerId/:branchId").get(publicOwnerBranchScope, posregistershiftcontroller.get_shift_history);

// Public Customer Facing Display Endpoints (Scoped Kiosk Access)
homerouter_owner.route("/PublicCustomerDisplay/:ownerId/:branchId/:stationId").get(publicCustomerDisplayScope, customerdisplaycontroller.public_get_customer_display);
homerouter_owner.route("/PublicSyncCustomerDisplay/:ownerId/:branchId/:stationId").post(publicCustomerDisplayScope, customerdisplaycontroller.public_sync_customer_display);

module.exports = homerouter_owner;