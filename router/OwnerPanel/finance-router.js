const express = require("express");
const financerouter_Owner = express.Router();
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");

const categoryController = require("../../controllers/OwnerPanel/Finance/finance-category-controller");
const transactionController = require("../../controllers/OwnerPanel/Finance/finance-transaction-controller");
const paymentgatewayController = require("../../controllers/OwnerPanel/System/Setting/paymentgateway-controller");

// ================= Categories (Standardized matching Inventory) =================
financerouter_Owner.route("/GetFinanceCategories/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, categoryController.get_finance_categories);
financerouter_Owner.route("/GetFinanceCategories_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, categoryController.get_finance_categories_statustrue);
financerouter_Owner.route("/AddFinanceCategory/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, categoryController.add_finance_category);
financerouter_Owner.route("/GetFinanceCategory/:ownerId/:categoryId").get(roleMiddleware, authmiddleware.authmiddleware, categoryController.edit_finance_category);
financerouter_Owner.route("/UpdateFinanceCategory/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, categoryController.update_finance_category);
financerouter_Owner.route("/UpdateFinanceCategory_status/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, categoryController.update_finance_category_status);
financerouter_Owner.route("/DeleteFinanceCategory/:ownerId/:categoryId").delete(roleMiddleware, authmiddleware.authmiddleware, categoryController.delete_finance_category);

// ================= Transactions =================
financerouter_Owner.route("/GetTransactions/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, transactionController.get_transactions);
financerouter_Owner.route("/AddTransaction/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, transactionController.add_transaction);
financerouter_Owner.route("/GetTransaction/:ownerId/:transactionId").get(roleMiddleware, authmiddleware.authmiddleware, transactionController.edit_transaction);
financerouter_Owner.route("/UpdateTransaction/:ownerId/:transactionId").put(roleMiddleware, authmiddleware.authmiddleware, transactionController.update_transaction);
financerouter_Owner.route("/DeleteTransaction/:ownerId/:transactionId").delete(roleMiddleware, authmiddleware.authmiddleware, transactionController.delete_transaction);

// ================= Online Payment Gateway Transactions Ledger =================
financerouter_Owner.route("/GetPaymentTransactions/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, paymentgatewayController.get_payment_transactions);
financerouter_Owner.route("/GetPaymentTransactions/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, paymentgatewayController.get_payment_transactions);
financerouter_Owner.route("/RefundMembershipTransaction/:ownerId/:transactionRef").post(roleMiddleware, authmiddleware.authmiddleware, paymentgatewayController.refund_membership_transaction);

module.exports = financerouter_Owner;