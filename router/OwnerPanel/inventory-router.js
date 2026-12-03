const express = require("express");
const inventoryrouter_Owner = express.Router();
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");

const unitcontroller = require("../../controllers/OwnerPanel/Inventory/unit-controller");
const inventorycategorycontroller = require("../../controllers/OwnerPanel/Inventory/inventorycategory-controller");
const suppliercontroller = require("../../controllers/OwnerPanel/Inventory/supplier-controller");
const ingredientcontroller = require("../../controllers/OwnerPanel/Inventory/ingredient-controller");
const recipecontroller = require("../../controllers/OwnerPanel/Inventory/recipe-controller");
const purchasecontroller = require("../../controllers/OwnerPanel/Inventory/purchase-controller");
const stocktransfercontroller = require("../../controllers/OwnerPanel/Inventory/stocktransfer-controller");
const stockadjustmentcontroller = require("../../controllers/OwnerPanel/Inventory/stockadjustment-controller");
const inventorydashboardcontroller = require("../../controllers/OwnerPanel/Inventory/inventorydashboard-controller");

// ================= Categories =================
inventoryrouter_Owner.route("/GetInventoryCategories/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.get_inventory_categories);
inventoryrouter_Owner.route("/GetInventoryCategories_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.get_inventory_categories_statustrue);
inventoryrouter_Owner.route("/AddInventoryCategory/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.add_inventory_category);
inventoryrouter_Owner.route("/GetInventoryCategory/:ownerId/:categoryId").get(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.edit_inventory_category);
inventoryrouter_Owner.route("/UpdateInventoryCategory/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.update_inventory_category);
inventoryrouter_Owner.route("/UpdateInventoryCategory_status/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.update_inventory_category_status);
inventoryrouter_Owner.route("/DeleteInventoryCategory/:ownerId/:categoryId").delete(roleMiddleware, authmiddleware.authmiddleware, inventorycategorycontroller.delete_inventory_category);

// ================= Units =================
inventoryrouter_Owner.route("/GetUnits/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.get_units);
inventoryrouter_Owner.route("/GetUnits_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.get_units_statustrue);
inventoryrouter_Owner.route("/AddUnit/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.add_unit);
inventoryrouter_Owner.route("/GetUnit/:ownerId/:unitId").get(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.edit_unit);
inventoryrouter_Owner.route("/UpdateUnit/:ownerId/:unitId").put(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.update_unit);
inventoryrouter_Owner.route("/UpdateUnit_status/:ownerId/:unitId").put(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.update_unit_status);
inventoryrouter_Owner.route("/DeleteUnit/:ownerId/:unitId").delete(roleMiddleware, authmiddleware.authmiddleware, unitcontroller.delete_unit);

// ================= Suppliers =================
inventoryrouter_Owner.route("/GetSuppliers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.get_suppliers);
inventoryrouter_Owner.route("/GetSuppliers_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.get_suppliers_statustrue);
inventoryrouter_Owner.route("/AddSupplier/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.add_supplier);
inventoryrouter_Owner.route("/GetSupplier/:ownerId/:supplierId").get(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.edit_supplier);
inventoryrouter_Owner.route("/UpdateSupplier/:ownerId/:supplierId").put(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.update_supplier);
inventoryrouter_Owner.route("/UpdateSupplier_status/:ownerId/:supplierId").put(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.update_supplier_status);
inventoryrouter_Owner.route("/DeleteSupplier/:ownerId/:supplierId").delete(roleMiddleware, authmiddleware.authmiddleware, suppliercontroller.delete_supplier);

// ================= Ingredients =================
inventoryrouter_Owner.route("/GetIngredients/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.get_ingredients);
inventoryrouter_Owner.route("/GetIngredients/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.get_ingredients);
inventoryrouter_Owner.route("/GetIngredients_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.get_ingredients_statustrue);
inventoryrouter_Owner.route("/AddIngredient/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.add_ingredient);
inventoryrouter_Owner.route("/GetIngredient/:ownerId/:ingredientId").get(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.edit_ingredient);
inventoryrouter_Owner.route("/UpdateIngredient/:ownerId/:ingredientId").put(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.update_ingredient);
inventoryrouter_Owner.route("/UpdateIngredient_status/:ownerId/:ingredientId").put(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.update_ingredient_status);
inventoryrouter_Owner.route("/DeleteIngredient/:ownerId/:ingredientId").delete(roleMiddleware, authmiddleware.authmiddleware, ingredientcontroller.delete_ingredient);

// ================= Recipes =================
inventoryrouter_Owner.route("/GetRecipes/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.get_recipes);
inventoryrouter_Owner.route("/AddRecipe/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.add_recipe);
inventoryrouter_Owner.route("/GetRecipe/:ownerId/:recipeId").get(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.edit_recipe);
inventoryrouter_Owner.route("/UpdateRecipe/:ownerId/:recipeId").put(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.update_recipe);
inventoryrouter_Owner.route("/UpdateRecipe_status/:ownerId/:recipeId").put(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.update_recipe_status);
inventoryrouter_Owner.route("/DeleteRecipe/:ownerId/:recipeId").delete(roleMiddleware, authmiddleware.authmiddleware, recipecontroller.delete_recipe);

// ================= Purchases =================
inventoryrouter_Owner.route("/GetPurchases/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, purchasecontroller.get_purchases);
inventoryrouter_Owner.route("/GetPurchase/:ownerId/:purchaseId").get(roleMiddleware, authmiddleware.authmiddleware, purchasecontroller.edit_purchase);
inventoryrouter_Owner.route("/AddPurchase/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, purchasecontroller.add_purchase);
inventoryrouter_Owner.route("/UpdatePurchase/:ownerId/:purchaseId").put(roleMiddleware, authmiddleware.authmiddleware, purchasecontroller.update_purchase);
inventoryrouter_Owner.route("/DeletePurchase/:ownerId/:purchaseId").delete(roleMiddleware, authmiddleware.authmiddleware, purchasecontroller.delete_purchase);

// ================= Stock Transfers =================
inventoryrouter_Owner.route("/GetTransfers/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.get_transfers);
inventoryrouter_Owner.route("/GetTransfer/:ownerId/:transferId").get(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.get_transfer_detail);
inventoryrouter_Owner.route("/CreateTransfer/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.create_transfer);
inventoryrouter_Owner.route("/DispatchTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.dispatch_transfer);
inventoryrouter_Owner.route("/ReceiveTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.receive_transfer);
inventoryrouter_Owner.route("/CancelTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, stocktransfercontroller.cancel_transfer);

// ================= Stock Adjustments =================
inventoryrouter_Owner.route("/GetAdjustments/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, stockadjustmentcontroller.get_adjustments);
inventoryrouter_Owner.route("/CreateAdjustment/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, stockadjustmentcontroller.add_adjustment);


// ================= Dashboard =================
inventoryrouter_Owner.route("/GetInventoryDashboard/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, inventorydashboardcontroller.get_inventory_dashboard);

module.exports = inventoryrouter_Owner;