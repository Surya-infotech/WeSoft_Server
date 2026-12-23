const express = require("express");
const menurouter_Owner = express.Router();
const menucontroller = require("../../controllers/OwnerPanel/Menu/menu-controller");
const addoncontroller = require("../../controllers/OwnerPanel/Menu/addon-controller");
const itemcategorycontroller = require("../../controllers/OwnerPanel/Menu/itemcategory-controller");
const itemcontroller = require("../../controllers/OwnerPanel/Menu/item-controller");
const dealsbundlescontroller = require("../../controllers/OwnerPanel/Menu/dealsbundles-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");


menurouter_Owner.route("/GetMenu/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.get_menu);
menurouter_Owner.route("/GetMenu_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.get_menu_statustrue);
menurouter_Owner.route("/AddMenu/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.add_menu);
menurouter_Owner.route("/GetMenu/:ownerId/:menuid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.edit_menu);
menurouter_Owner.route("/UpdateMenu_status/:ownerId/:menuid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.updatemenu_status);
menurouter_Owner.route("/EditMenu/:ownerId/:menuid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.updatemenu);
menurouter_Owner.route("/DeleteMenu/:ownerId/:menuId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, menucontroller.deletemenu);


menurouter_Owner.route("/GetItemCategory/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.get_itemcategory);
menurouter_Owner.route("/GetCategories_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.get_itemcategory_statustrue);
menurouter_Owner.route("/AddItemCategory/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.additemcategory);
menurouter_Owner.route("/GetItemCategory/:ownerId/:itemcategoryid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.edit_itemcategory);
menurouter_Owner.route("/UpdateItemCategory_status/:ownerId/:itemcategoryid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.updateitemcategory_status);
menurouter_Owner.route("/EditItemCategory/:ownerId/:itemcategoryid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.updateitemCategory);
menurouter_Owner.route("/DeleteItemCategory/:ownerId/:itemcategoryId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcategorycontroller.deleteitemcategory);


menurouter_Owner.route("/GetAddon/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.get_addons);
menurouter_Owner.route("/GetAddons_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.get_addon_statustrue);
menurouter_Owner.route("/AddAddon/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.addAddon);
menurouter_Owner.route("/GetAddon/:ownerId/:addonid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.edit_addon);
menurouter_Owner.route("/UpdateAddon_status/:ownerId/:addonid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.update_addon_status);
menurouter_Owner.route("/EditAddon/:ownerId/:addonid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.update_addon);
menurouter_Owner.route("/updateAddonBranches/:ownerId/:addonId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.updateaddon_branches);
menurouter_Owner.route("/DeleteAddon/:ownerId/:addonId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, addoncontroller.delete_addon);


menurouter_Owner.route("/GetItem/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.get_items);
menurouter_Owner.route("/GetItem_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.get_item_statustrue);
menurouter_Owner.route("/AddItem/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.add_item);
menurouter_Owner.route("/updateBranches/:ownerId/:itemId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.updateitem_branches);
menurouter_Owner.route("/GetItem/:ownerId/:itemid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.edit_item);
menurouter_Owner.route("/UpdateItem_status/:ownerId/:itemid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.update_item_status);
menurouter_Owner.route("/UpdateItem/:ownerId/:itemid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.update_item);
menurouter_Owner.route("/DeleteItem/:ownerId/:itemId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.delete_item);
menurouter_Owner.route("/ImportItems/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.import_items);
menurouter_Owner.route("/LookupBarcode/:ownerId/:branchId/:code").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, itemcontroller.lookup_barcode);

menurouter_Owner.route("/GetDealsBundles/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.get_dealsbundles);
menurouter_Owner.route("/GetDealsBundles/:ownerId/:dealsbundleId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.edit_dealsbundle);
menurouter_Owner.route("/AddDealsBundles/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.add_dealsbundles);
menurouter_Owner.route("/UpdateDealsBundlesBranches/:ownerId/:dealsbundleId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.update_dealsbundles_branches);
menurouter_Owner.route("/UpdateDealsBundles/:ownerId/:dealsbundleId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.update_dealsbundle);
menurouter_Owner.route("/UpdateDealsBundles_status/:ownerId/:dealsbundleId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.update_dealsbundles_status);
menurouter_Owner.route("/DeleteDealsBundles/:ownerId/:dealsbundleId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, dealsbundlescontroller.delete_dealsbundle);

module.exports = menurouter_Owner;