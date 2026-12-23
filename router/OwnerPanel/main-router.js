const express = require("express");
const mainrouter_Owner = express.Router();
const businesscontroller = require("../../controllers/OwnerPanel/Main/business-controller");
const businessoverviewcontroller = require("../../controllers/OwnerPanel/Main/businessoverview-controller");
const branchcontroller = require("../../controllers/OwnerPanel/Main/branch-controller");
const branchoverviewcontroller = require("../../controllers/OwnerPanel/Main/branchoverview-controller");
const branchhourscontroller = require("../../controllers/OwnerPanel/Main/branchhours-controller");
const branchsettingcontroller = require("../../controllers/OwnerPanel/Main/branchsetting-controller");
const customercontroller = require("../../controllers/OwnerPanel/Main/customer-controller");
const publicposcontroller = require("../../controllers/OwnerPanel/Home/public-pos-controller");
const websitesettingcontroller = require("../../controllers/OwnerPanel/Main/websitesetting-controller");
const kotstationcontroller = require("../../controllers/OwnerPanel/Main/kotstation-controller");
const posstationcontroller = require("../../controllers/OwnerPanel/Main/posstation-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requirePublicKioskScope } = require("../../middlewares/publicKioskMiddleware");

const publicBranchSettingScope = requirePublicKioskScope();
const publicPosStationListScope = requirePublicKioskScope();
const publicPosStationItemScope = requirePublicKioskScope({ stationType: "pos", stationParam: "stationId" });

mainrouter_Owner.route("/GetBusinesses/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.get_business);
mainrouter_Owner.route("/GetBusinesses_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.get_business_statustrue);
mainrouter_Owner.route("/GetBusinessOverview/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.get_business_overview);
mainrouter_Owner.route("/GetBusinessBranches/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.get_business_branches);
mainrouter_Owner.route("/GetBusinessEmployees/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.get_business_employees);
mainrouter_Owner.route("/GetBusinessGalleryImages/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.get_business_gallery_images);
mainrouter_Owner.route("/UploadBusinessGalleryImages/:ownerId/:businessId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.upload_business_gallery_images);
mainrouter_Owner.route("/DeleteBusinessGalleryImage/:ownerId/:businessId/:imageId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businessoverviewcontroller.delete_business_gallery_image);
mainrouter_Owner.route("/AddBusiness/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.add_business);
mainrouter_Owner.route("/GetBusines/:ownerId/:businessid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.edit_business);
mainrouter_Owner.route("/UpdateBusiness_status/:ownerId/:businessid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.updatebusiness_status);
mainrouter_Owner.route("/EditBusiness/:ownerId/:businessid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.updatebusiness);
mainrouter_Owner.route("/DeleteBusiness/:ownerId/:businessId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, businesscontroller.deletebusiness);

mainrouter_Owner.route("/GetWebsiteSetting/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, websitesettingcontroller.get_websitesetting_by_businessid);
mainrouter_Owner.route("/UpdateWebsiteSetting/:ownerId/:businessId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, websitesettingcontroller.update_websitesetting);


mainrouter_Owner.route("/GetBranches/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.get_branch);
mainrouter_Owner.route("/GetBranches_business/:ownerId/:businessid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.get_branch_with_businessid);
mainrouter_Owner.route("/GetBranches_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.get_branch_with_statustrue);
mainrouter_Owner.route("/AddBranch/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.addbranch);
mainrouter_Owner.route("/GetBranch/:ownerId/:branchid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.edit_branch);
mainrouter_Owner.route("/UpdateBranch_status/:ownerId/:branchid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.updatebranch_status);
mainrouter_Owner.route("/EditBranch/:ownerId/:branchid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.updateBranch);
mainrouter_Owner.route("/DeleteBranch/:ownerId/:branchId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchcontroller.deletebranch);


mainrouter_Owner.route("/GetBranchHours/:ownerId/:branchid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchhourscontroller.get_branchhours_by_branchid);
mainrouter_Owner.route("/GetBranchHoursTableReservation/:ownerId/:branchId").get(roleMiddleware, branchhourscontroller.get_branchhours_by_branchid_TableReservation);
mainrouter_Owner.route("/UpdateBranchHours/:ownerId/:branchid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchhourscontroller.update_branchhours);

mainrouter_Owner.route("/GetBranchSetting/:ownerId/:branchid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchsettingcontroller.get_branchsetting_by_branchid);
mainrouter_Owner.route("/PublicPosGetBranchSetting/:ownerId/:branchid").get(publicBranchSettingScope, publicposcontroller.public_get_branchsetting);
mainrouter_Owner.route("/UpdateBranchSetting/:ownerId/:branchid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchsettingcontroller.update_branchsetting);

mainrouter_Owner.route("/GetBranchEmployees/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchoverviewcontroller.get_branch_employees);
mainrouter_Owner.route("/GetBranchGalleryImages/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchoverviewcontroller.get_branch_gallery_images);
mainrouter_Owner.route("/UploadBranchGalleryImages/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchoverviewcontroller.upload_branch_gallery_images);
mainrouter_Owner.route("/DeleteBranchGalleryImage/:ownerId/:branchId/:imageId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, branchoverviewcontroller.delete_branch_gallery_image);

mainrouter_Owner.route("/GetCustomers/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, customercontroller.get_customers);
mainrouter_Owner.route("/GetCustomer360Profile/:ownerId/:customerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, customercontroller.get_customer_360_profile);
mainrouter_Owner.route("/GetCustomer360Profile/:ownerId/:customerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, customercontroller.get_customer_360_profile);
mainrouter_Owner.route("/UpdateCustomerNotes/:ownerId/:customerId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, customercontroller.update_customer_notes);

// KOT Stations
mainrouter_Owner.route("/GetKotStations/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotstationcontroller.get_kot_stations);
mainrouter_Owner.route("/AddKotStation/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotstationcontroller.add_kot_station);
mainrouter_Owner.route("/UpdateKotStation/:ownerId/:branchId/:stationId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotstationcontroller.update_kot_station);
mainrouter_Owner.route("/UpdateKotStation_status/:ownerId/:branchId/:stationId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotstationcontroller.update_kotstation_status);
mainrouter_Owner.route("/DeleteKotStation/:ownerId/:branchId/:stationId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, kotstationcontroller.delete_kot_station);

// POS Stations
mainrouter_Owner.route("/GetPosStations/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posstationcontroller.get_pos_stations);
mainrouter_Owner.route("/AddPosStation/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posstationcontroller.add_pos_station);
mainrouter_Owner.route("/UpdatePosStation/:ownerId/:branchId/:stationId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posstationcontroller.update_pos_station);
mainrouter_Owner.route("/UpdatePosStation_status/:ownerId/:branchId/:stationId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posstationcontroller.update_posstation_status);
mainrouter_Owner.route("/DeletePosStation/:ownerId/:branchId/:stationId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, posstationcontroller.delete_pos_station);
mainrouter_Owner.route("/PublicGetPosStations/:ownerId/:branchId/:stationId").get(publicPosStationItemScope, posstationcontroller.public_get_pos_stations);
mainrouter_Owner.route("/PublicGetPosStations/:ownerId/:branchId").get(publicPosStationListScope, posstationcontroller.public_get_pos_stations);

module.exports = mainrouter_Owner;