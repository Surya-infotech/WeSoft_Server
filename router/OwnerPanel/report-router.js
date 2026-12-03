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

reportrouter_owner.route("/GetRevenueData/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, revenuecontroller.getRevenueData);
reportrouter_owner.route("/GetBranchReport/:ownerId/:selectedFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, branchreportcontroller.getBranchWiseRevenueSummary);
reportrouter_owner.route("/GetDatewiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, datewisereportcontroller.getDateWiseOrderSummary);
reportrouter_owner.route("/GetItemWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, itemwisereportcontroller.getItemWiseReport);
reportrouter_owner.route("/GetCategoryWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, categorywisereportcontroller.getCategoryWiseReport);
reportrouter_owner.route("/GetTaxReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, taxreportcontroller.getTaxWiseReport);
reportrouter_owner.route("/GetReviews/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, reviewreportcontroller.getReviewData);
reportrouter_owner.route("/GetPaymentModeReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, paymentmodereportcontroller.getPaymentModeReport);
reportrouter_owner.route("/GetOrderTypeWiseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, ordertypereportcontroller.getOrderTypeWiseReport);
reportrouter_owner.route("/GetHourlyReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, hourlyreportcontroller.getHourlyReport);
reportrouter_owner.route("/GetDayCloseReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, dayclosereportcontroller.getDayCloseReport);
reportrouter_owner.route("/GetRegisterShiftReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, registershiftreportcontroller.getRegisterShiftReport);
reportrouter_owner.route("/GetAdditionalChargesReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, additionalchargesreportcontroller.getAdditionalChargesReport);
reportrouter_owner.route("/GetTableUtilizationReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, tableutilizationreportcontroller.getTableUtilizationReport);
reportrouter_owner.route("/GetMenuEngineeringReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, menuengineeringreportcontroller.getMenuEngineeringReport);
reportrouter_owner.route("/GetCustomerFrequencyReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, customerfrequencyreportcontroller.getCustomerFrequencyReport);
reportrouter_owner.route("/GetWastageReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, wastagereportcontroller.getWastageReport);

reportrouter_owner.route("/GetProfitAndLossReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, profitandlossreportcontroller.getProfitAndLossReport);
reportrouter_owner.route("/GetStaffPerformanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, staffperformancereportcontroller.getStaffPerformanceReport);
reportrouter_owner.route("/GetKitchenSpeedReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, kitchenspeedreportcontroller.getKitchenSpeedReport);
reportrouter_owner.route("/GetExpenseAndIncomeReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, expenseandincomereportcontroller.getExpenseAndIncomeReport);
reportrouter_owner.route("/GetOrderCancellationReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, ordercancellationreportcontroller.getOrderCancellationReport);
reportrouter_owner.route("/GetCouponUsageReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, couponusagereportcontroller.getCouponUsageReport);
reportrouter_owner.route("/GetMembershipReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, membershipreportcontroller.getMembershipReport);
reportrouter_owner.route("/GetDriverPerformanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, driverperformancereportcontroller.getDriverPerformanceReport);
reportrouter_owner.route("/GetReservationAnalyticsReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, reservationanalyticsreportcontroller.getReservationAnalyticsReport);
reportrouter_owner.route("/GetAPAgingReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, apagingreportcontroller.getAPAgingReport);
reportrouter_owner.route("/GetSupplierSpendReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, supplierspendreportcontroller.getSupplierSpendReport);
reportrouter_owner.route("/GetSupplierSpendDetailReport/:ownerId/:selectedFiscalYear/:selectedBranch/:supplierId").get(roleMiddleware, authmiddleware.authmiddleware, supplierspenddetailreportcontroller.getSupplierSpendDetailReport);

reportrouter_owner.route("/GetFoodCostVarianceReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, foodcostvariancereportcontroller.getFoodCostVarianceReport);

reportrouter_owner.route("/GetStockBalanceReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, stockbalancereportcontroller.getStockBalanceReport);

reportrouter_owner.route("/GetStockLedgerReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, stockledgerreportcontroller.getStockLedgerReport);

reportrouter_owner.route("/GetLowStockReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, lowstockreportcontroller.getLowStockReport);

reportrouter_owner.route("/GetFinanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, financereportcontroller.getFinanceReport);

// ================= Asset Reports =================
reportrouter_owner.route("/GetAssetValuationReport/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, assetvaluationreportcontroller.getAssetValuationReport);

reportrouter_owner.route("/GetAssetMaintenanceReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, assetmaintenancereportcontroller.getAssetMaintenanceReport);

reportrouter_owner.route("/GetAssetTransferReport/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, assettransferreportcontroller.getAssetTransferReport);

module.exports = reportrouter_owner;