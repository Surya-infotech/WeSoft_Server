const express = require("express");
const assetrouter_Owner = express.Router();
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireAsset = requireModule("assetmanagement");

const categorycontroller = require("../../controllers/OwnerPanel/Asset/asset-category-controller");
const assetcontroller = require("../../controllers/OwnerPanel/Asset/asset-controller");
const maintenancecontroller = require("../../controllers/OwnerPanel/Asset/asset-maintenance-controller");
const transfercontroller = require("../../controllers/OwnerPanel/Asset/asset-transfer-controller");

// ================= Categories =================
assetrouter_Owner.route("/GetAssetCategories/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.get_asset_categories);
assetrouter_Owner.route("/GetAssetCategories_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.get_asset_categories_statustrue);
assetrouter_Owner.route("/AddAssetCategory/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.add_asset_category);
assetrouter_Owner.route("/GetAssetCategory/:ownerId/:categoryId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.edit_asset_category);
assetrouter_Owner.route("/UpdateAssetCategory/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.update_asset_category);
assetrouter_Owner.route("/UpdateAssetCategory_status/:ownerId/:categoryId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.update_asset_category_status);
assetrouter_Owner.route("/DeleteAssetCategory/:ownerId/:categoryId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, categorycontroller.delete_asset_category);

// ================= Assets =================
assetrouter_Owner.route("/GetAssets/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.get_assets);
assetrouter_Owner.route("/AddAsset/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.add_asset);
assetrouter_Owner.route("/GetAsset/:ownerId/:assetId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.edit_asset);
assetrouter_Owner.route("/EditAsset/:ownerId/:assetId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.edit_asset);
assetrouter_Owner.route("/UpdateAsset/:ownerId/:assetId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.update_asset);
assetrouter_Owner.route("/DeleteAsset/:ownerId/:assetId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, assetcontroller.delete_asset);

// ================= Maintenance =================
assetrouter_Owner.route("/GetMaintenanceLogs/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, maintenancecontroller.get_maintenance_logs);
assetrouter_Owner.route("/GetAssetMaintenanceDetails/:ownerId/:assetId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, maintenancecontroller.get_asset_maintenance_details);
assetrouter_Owner.route("/AddMaintenanceLog/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, maintenancecontroller.add_maintenance_log);
assetrouter_Owner.route("/DeleteMaintenanceLog/:ownerId/:maintenanceId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, maintenancecontroller.delete_maintenance_log);

// ================= Transfers =================
assetrouter_Owner.route("/GetTransfers/:ownerId/:selectedFiscalYear/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, transfercontroller.get_transfers);
assetrouter_Owner.route("/GetAssetTransferDetails/:ownerId/:assetId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, transfercontroller.get_asset_transfer_details);
assetrouter_Owner.route("/CreateTransfer/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, transfercontroller.create_transfer);
assetrouter_Owner.route("/ReceiveTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, transfercontroller.receive_transfer);
assetrouter_Owner.route("/CancelTransfer/:ownerId/:transferId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAsset, transfercontroller.cancel_transfer);

module.exports = assetrouter_Owner;
