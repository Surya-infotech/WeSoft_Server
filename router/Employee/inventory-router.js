const express = require("express");
const inventoryRouterEmployee = express.Router();
const employeeStockCountController = require("../../controllers/Employee/Inventory/stockcount-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireInventory = requireModule("inventory");

inventoryRouterEmployee
    .route("/StockCountMeta")
    .get(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.get_stock_count_meta);

inventoryRouterEmployee
    .route("/StockCounts")
    .get(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.get_branch_stock_counts);

inventoryRouterEmployee
    .route("/StockCount/:countId")
    .get(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.get_branch_stock_count_detail);

inventoryRouterEmployee
    .route("/CreateStockCount")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.create_branch_stock_count);

inventoryRouterEmployee
    .route("/ScanStockCountItem/:countId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.scan_branch_stock_count_item);

inventoryRouterEmployee
    .route("/SyncStockCountScans/:countId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.sync_branch_stock_count_scans);

inventoryRouterEmployee
    .route("/SubmitStockCount/:countId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.submit_branch_stock_count);

inventoryRouterEmployee
    .route("/ApproveAndPostStockCount/:countId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireInventory, employeeStockCountController.approve_branch_stock_count);

module.exports = inventoryRouterEmployee;
