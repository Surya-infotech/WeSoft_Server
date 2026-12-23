const express = require("express");
const inventoryrouter_Owner = express.Router();
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireInventory = requireModule("inventory");

const unitcontroller = require("../../controllers/OwnerPanel/Inventory/unit-controller");
const inventorycategorycontroller = require("../../controllers/OwnerPanel/Inventory/inventorycategory-controller");
const suppliercontroller = require("../../controllers/OwnerPanel/Inventory/supplier-controller");
const ingredientcontroller = require("../../controllers/OwnerPanel/Inventory/ingredient-controller");
const recipecontroller = require("../../controllers/OwnerPanel/Inventory/recipe-controller");
const purchasecontroller = require("../../controllers/OwnerPanel/Inventory/purchase-controller");
const stocktransfercontroller = require("../../controllers/OwnerPanel/Inventory/stocktransfer-controller");
const stockadjustmentcontroller = require("../../controllers/OwnerPanel/Inventory/stockadjustment-controller");
const stockcountcontroller = require("../../controllers/OwnerPanel/Inventory/stockcount-controller");
const inventorydashboardcontroller = require("../../controllers/OwnerPanel/Inventory/inventorydashboard-controller");

// ================= Categories =================
inventoryrouter_Owner.route("/GetInventoryCategories/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.get_inventory_categories);
inventoryrouter_Owner.route("/GetInventoryCategories_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.get_inventory_categories_statustrue);
inventoryrouter_Owner.route("/AddInventoryCategory/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.add_inventory_category);
inventoryrouter_Owner.route("/GetInventoryCategory/:ownerId/:categoryId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.edit_inventory_category);
inventoryrouter_Owner.route("/UpdateInventoryCategory/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.update_inventory_category);
inventoryrouter_Owner.route("/UpdateInventoryCategory_status/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.update_inventory_category_status);
inventoryrouter_Owner.route("/DeleteInventoryCategory/:ownerId/:categoryId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorycategorycontroller.delete_inventory_category);

// ================= Units =================
inventoryrouter_Owner.route("/GetUnits/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.get_units);
inventoryrouter_Owner.route("/GetUnits_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.get_units_statustrue);
inventoryrouter_Owner.route("/AddUnit/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.add_unit);
inventoryrouter_Owner.route("/GetUnit/:ownerId/:unitId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.edit_unit);
inventoryrouter_Owner.route("/UpdateUnit/:ownerId/:unitId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.update_unit);
inventoryrouter_Owner.route("/UpdateUnit_status/:ownerId/:unitId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.update_unit_status);
inventoryrouter_Owner.route("/DeleteUnit/:ownerId/:unitId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, unitcontroller.delete_unit);

// ================= Suppliers =================
inventoryrouter_Owner.route("/GetSuppliers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.get_suppliers);
inventoryrouter_Owner.route("/GetSuppliers_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.get_suppliers_statustrue);
inventoryrouter_Owner.route("/AddSupplier/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.add_supplier);
inventoryrouter_Owner.route("/GetSupplier/:ownerId/:supplierId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.edit_supplier);
inventoryrouter_Owner.route("/UpdateSupplier/:ownerId/:supplierId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.update_supplier);
inventoryrouter_Owner.route("/UpdateSupplier_status/:ownerId/:supplierId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.update_supplier_status);
inventoryrouter_Owner.route("/DeleteSupplier/:ownerId/:supplierId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, suppliercontroller.delete_supplier);

// ================= Ingredients =================
inventoryrouter_Owner.route("/GetIngredients/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.get_ingredients);
inventoryrouter_Owner.route("/GetIngredients/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.get_ingredients);
inventoryrouter_Owner.route("/GetIngredients_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.get_ingredients_statustrue);
inventoryrouter_Owner.route("/AddIngredient/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.add_ingredient);
inventoryrouter_Owner.route("/GetIngredient/:ownerId/:ingredientId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.edit_ingredient);
inventoryrouter_Owner.route("/UpdateIngredient/:ownerId/:ingredientId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.update_ingredient);
inventoryrouter_Owner.route("/UpdateIngredient_status/:ownerId/:ingredientId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.update_ingredient_status);
inventoryrouter_Owner.route("/DeleteIngredient/:ownerId/:ingredientId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.delete_ingredient);
inventoryrouter_Owner.route("/BuildBarcodeLabels/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, ingredientcontroller.build_barcode_labels);

// ================= Recipes =================
inventoryrouter_Owner.route("/GetRecipes/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.get_recipes);
inventoryrouter_Owner.route("/AddRecipe/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.add_recipe);
inventoryrouter_Owner.route("/GetRecipe/:ownerId/:recipeId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.edit_recipe);
inventoryrouter_Owner.route("/UpdateRecipe/:ownerId/:recipeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.update_recipe);
inventoryrouter_Owner.route("/UpdateRecipe_status/:ownerId/:recipeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.update_recipe_status);
inventoryrouter_Owner.route("/DeleteRecipe/:ownerId/:recipeId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, recipecontroller.delete_recipe);

// ================= Purchases =================
inventoryrouter_Owner.route("/GetPurchases/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, purchasecontroller.get_purchases);
inventoryrouter_Owner.route("/GetPurchase/:ownerId/:purchaseId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, purchasecontroller.edit_purchase);
inventoryrouter_Owner.route("/AddPurchase/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, purchasecontroller.add_purchase);
inventoryrouter_Owner.route("/UpdatePurchase/:ownerId/:purchaseId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, purchasecontroller.update_purchase);
inventoryrouter_Owner.route("/DeletePurchase/:ownerId/:purchaseId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, purchasecontroller.delete_purchase);

// ================= Stock Transfers =================
inventoryrouter_Owner.route("/GetTransfers/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.get_transfers);
inventoryrouter_Owner.route("/GetTransfer/:ownerId/:transferId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.get_transfer_detail);
inventoryrouter_Owner.route("/CreateTransfer/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.create_transfer);
inventoryrouter_Owner.route("/DispatchTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.dispatch_transfer);
inventoryrouter_Owner.route("/ReceiveTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.receive_transfer);
inventoryrouter_Owner.route("/CancelTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stocktransfercontroller.cancel_transfer);

// ================= Stock Adjustments =================
inventoryrouter_Owner.route("/GetAdjustments/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockadjustmentcontroller.get_adjustments);
inventoryrouter_Owner.route("/CreateAdjustment/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockadjustmentcontroller.add_adjustment);

// ================= Stock Counts (Module 4) =================
inventoryrouter_Owner.route("/GetStockCounts/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.get_stock_counts);
inventoryrouter_Owner.route("/GetStockCounts/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.get_stock_counts);
inventoryrouter_Owner.route("/GetStockCount/:ownerId/:countId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.get_stock_count_detail);
inventoryrouter_Owner.route("/CreateStockCount/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.create_stock_count);
inventoryrouter_Owner.route("/ScanStockCountItem/:ownerId/:countId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.scan_stock_count_item);
inventoryrouter_Owner.route("/RefreshStockCountSnapshot/:ownerId/:countId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.refresh_stock_count_snapshot);
inventoryrouter_Owner.route("/SubmitStockCount/:ownerId/:countId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.submit_stock_count);
inventoryrouter_Owner.route("/ApproveAndPostStockCount/:ownerId/:countId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.approve_and_post_stock_count);
inventoryrouter_Owner.route("/CancelStockCount/:ownerId/:countId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, stockcountcontroller.cancel_stock_count);


// ================= Dashboard =================
inventoryrouter_Owner.route("/GetInventoryDashboard/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireInventory, inventorydashboardcontroller.get_inventory_dashboard);

module.exports = inventoryrouter_Owner;