const express = require("express");
const reportrouter_owner = express.Router();
const revenuecontroller = require("../../controllers/OwnerPanel/Report/Sales/revenuereport-controller");
const branchreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/branchreport-controller");
const datewisereportcontroller = require("../../controllers/OwnerPanel/Report/Sales/datewisereport-controller");
const reviewreportcontroller = require("../../controllers/OwnerPanel/Report/Dining/reviewreport-controller");
const itemwisereportcontroller = require("../../controllers/OwnerPanel/Report/Menu/itemwisereport-controller");
const categorywisereportcontroller = require("../../controllers/OwnerPanel/Report/Menu/categorywisereport-controller");
const taxreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/taxreport-controller");
const paymentmodereportcontroller = require("../../controllers/OwnerPanel/Report/Sales/paymentmodereport-controller");
const ordertypereportcontroller = require("../../controllers/OwnerPanel/Report/Dining/ordertypereport-controller");
const hourlyreportcontroller = require("../../controllers/OwnerPanel/Report/Menu/hourlyreport-controller");
const dayclosereportcontroller = require("../../controllers/OwnerPanel/Report/Sales/dayclosereport-controller");
const registershiftreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/registershiftreport-controller");
const additionalchargesreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/additionalchargesreport-controller");
const tableutilizationreportcontroller = require("../../controllers/OwnerPanel/Report/Dining/tableutilizationreport-controller");
const menuengineeringreportcontroller = require("../../controllers/OwnerPanel/Report/Menu/menuengineeringreport-controller");
const customerfrequencyreportcontroller = require("../../controllers/OwnerPanel/Report/Dining/customerfrequencyreport-controller");
const wastagereportcontroller = require("../../controllers/OwnerPanel/Report/Menu/wastagereport-controller");
const profitandlossreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/profitandlossreport-controller");
const staffperformancereportcontroller = require("../../controllers/OwnerPanel/Report/Dining/staffperformancereport-controller");
const kitchenspeedreportcontroller = require("../../controllers/OwnerPanel/Report/Menu/kitchenspeedreport-controller");
const expenseandincomereportcontroller = require("../../controllers/OwnerPanel/Report/Sales/expenseandincomereport-controller");
const ordercancellationreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/ordercancellationreport-controller");
const couponusagereportcontroller = require("../../controllers/OwnerPanel/Report/Sales/couponusagereport-controller");
const membershipreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/membershipreport-controller");
const loyaltyreportcontroller = require("../../controllers/OwnerPanel/Report/Marketing/loyaltyreport-controller");
const giftcardliabilityreportcontroller = require("../../controllers/OwnerPanel/Report/Marketing/giftcardliabilityreport-controller");
const cashbackwalletreportcontroller = require("../../controllers/OwnerPanel/Report/Marketing/cashbackwalletreport-controller");
const driverperformancereportcontroller = require("../../controllers/OwnerPanel/Report/Dining/driverperformancereport-controller");
const reservationanalyticsreportcontroller = require("../../controllers/OwnerPanel/Report/Dining/reservationanalyticsreport-controller");
const apagingreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/apagingreport-controller");
const supplierspendreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/supplierspendreport-controller");
const supplierspenddetailreportcontroller = require("../../controllers/OwnerPanel/Report/Sales/supplierspenddetailreport-controller");
const foodcostvariancereportcontroller = require("../../controllers/OwnerPanel/Report/Menu/foodcostvariancereport-controller");
const stockbalancereportcontroller = require("../../controllers/OwnerPanel/Report/Inventory/stockbalancereport-controller");
const stockledgerreportcontroller = require("../../controllers/OwnerPanel/Report/Inventory/stockledgerreport-controller");
const lowstockreportcontroller = require("../../controllers/OwnerPanel/Report/Inventory/lowstockreport-controller");
const financereportcontroller = require("../../controllers/OwnerPanel/Report/Finance/financereport-controller");
const assetvaluationreportcontroller = require("../../controllers/OwnerPanel/Report/Asset/assetvaluationreport-controller");
const assetmaintenancereportcontroller = require("../../controllers/OwnerPanel/Report/Asset/assetmaintenancereport-controller");
const assettransferreportcontroller = require("../../controllers/OwnerPanel/Report/Asset/assettransferreport-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireInventory = requireModule("inventory");
const requireFinance = requireModule("finance");
const requireAsset = requireModule("assetmanagement");
const requireTableReservation = requireModule("tablereservation");
const requireCoupon = requireModule("coupon");
const requireMembership = requireModule("membership");
const requireRewards = requireModule("rewards");
const requireGiftCards = requireModule("giftcards");
const requireCashback = requireModule("cashback");

reportrouter_owner.route("/GetRevenueData/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, revenuecontroller.getRevenueData);
reportrouter_owner.route("/GetBranchReport/:ownerId/:selectedFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchreportcontroller.getBranchWiseRevenueSummary);
reportrouter_owner.route("/GetDatewiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, datewisereportcontroller.getDateWiseOrderSummary);
reportrouter_owner.route("/GetItemWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemwisereportcontroller.getItemWiseReport);
reportrouter_owner.route("/GetCategoryWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, categorywisereportcontroller.getCategoryWiseReport);
reportrouter_owner.route("/GetTaxReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxreportcontroller.getTaxWiseReport);
reportrouter_owner.route("/GetReviews/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, reviewreportcontroller.getReviewData);
reportrouter_owner.route("/GetPaymentModeReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentmodereportcontroller.getPaymentModeReport);
reportrouter_owner.route("/GetOrderTypeWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordertypereportcontroller.getOrderTypeWiseReport);
reportrouter_owner.route("/GetHourlyReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, hourlyreportcontroller.getHourlyReport);
reportrouter_owner.route("/GetDayCloseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dayclosereportcontroller.getDayCloseReport);
reportrouter_owner.route("/GetRegisterShiftReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, registershiftreportcontroller.getRegisterShiftReport);
reportrouter_owner.route("/GetAdditionalChargesReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, additionalchargesreportcontroller.getAdditionalChargesReport);
reportrouter_owner.route("/GetTableUtilizationReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, tableutilizationreportcontroller.getTableUtilizationReport);
reportrouter_owner.route("/GetMenuEngineeringReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menuengineeringreportcontroller.getMenuEngineeringReport);
reportrouter_owner.route("/GetCustomerFrequencyReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, customerfrequencyreportcontroller.getCustomerFrequencyReport);
reportrouter_owner.route("/GetWastageReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, wastagereportcontroller.getWastageReport);

reportrouter_owner.route("/GetProfitAndLossReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, profitandlossreportcontroller.getProfitAndLossReport);
reportrouter_owner.route("/GetStaffPerformanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, staffperformancereportcontroller.getStaffPerformanceReport);
reportrouter_owner.route("/GetKitchenSpeedReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kitchenspeedreportcontroller.getKitchenSpeedReport);
reportrouter_owner.route("/GetExpenseAndIncomeReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireFinance, expenseandincomereportcontroller.getExpenseAndIncomeReport);
reportrouter_owner.route("/GetOrderCancellationReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ordercancellationreportcontroller.getOrderCancellationReport);
reportrouter_owner.route("/GetCouponUsageReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCoupon, couponusagereportcontroller.getCouponUsageReport);
reportrouter_owner.route("/GetMembershipReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireMembership, membershipreportcontroller.getMembershipReport);
reportrouter_owner.route("/GetLoyaltyReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireRewards, loyaltyreportcontroller.getLoyaltyPointsSummary);
reportrouter_owner.route("/GetGiftCardLiabilityReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireGiftCards, giftcardliabilityreportcontroller.getGiftCardLiabilityReport);
reportrouter_owner.route("/GetCashbackWalletReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireCashback, cashbackwalletreportcontroller.getCashbackWalletReport);
reportrouter_owner.route("/GetDriverPerformanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, driverperformancereportcontroller.getDriverPerformanceReport);
reportrouter_owner.route("/GetReservationAnalyticsReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireTableReservation, reservationanalyticsreportcontroller.getReservationAnalyticsReport);
reportrouter_owner.route("/GetAPAgingReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, apagingreportcontroller.getAPAgingReport);
reportrouter_owner.route("/GetSupplierSpendReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, supplierspendreportcontroller.getSupplierSpendReport);
reportrouter_owner.route("/GetSupplierSpendDetailReport/:ownerId/:selectedFiscalYear/:selectedBranch/:supplierId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, supplierspenddetailreportcontroller.getSupplierSpendDetailReport);

reportrouter_owner.route("/GetFoodCostVarianceReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, foodcostvariancereportcontroller.getFoodCostVarianceReport);

reportrouter_owner.route("/GetStockBalanceReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockbalancereportcontroller.getStockBalanceReport);

reportrouter_owner.route("/GetStockLedgerReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockledgerreportcontroller.getStockLedgerReport);

reportrouter_owner.route("/GetLowStockReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, lowstockreportcontroller.getLowStockReport);

reportrouter_owner.route("/GetFinanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireFinance, financereportcontroller.getFinanceReport);

// ================= Asset Reports =================
reportrouter_owner.route("/GetAssetValuationReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetvaluationreportcontroller.getAssetValuationReport);

reportrouter_owner.route("/GetAssetMaintenanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetmaintenancereportcontroller.getAssetMaintenanceReport);

reportrouter_owner.route("/GetAssetTransferReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assettransferreportcontroller.getAssetTransferReport);

module.exports = reportrouter_owner;