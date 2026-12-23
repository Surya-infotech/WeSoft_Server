const express = require("express");
const mainrouter_admin = express.Router();
const dashboardcontroller = require("../../controllers/AdminPanel/Main/dashboard-controller");
const businesscontroller = require("../../controllers/AdminPanel/Main/business-controller");
const branchcontroller = require("../../controllers/AdminPanel/Main/branch-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireAdmin } = require("../../middlewares/tenantMiddleware");


mainrouter_admin.route("/GetDashboard/:fiscalYearId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, dashboardcontroller.get_dashboard_statistics);

mainrouter_admin.route("/GetAllBusinesses").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, businesscontroller.get_all_businesses);
mainrouter_admin.route("/GetBusiness").get(roleMiddleware, businesscontroller.get_business_statustrue);
mainrouter_admin.route("/GetBusinessDetail360/:id").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, businesscontroller.get_business_detail_360);
mainrouter_admin.route("/UpdateBusinessLifecycle/:id").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, businesscontroller.update_business_lifecycle);
mainrouter_admin.route("/CheckDomainSSL/:id").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, businesscontroller.check_domain_ssl);


mainrouter_admin.route("/GetAllBranches").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, branchcontroller.get_all_branches);
mainrouter_admin.route("/GetBranch/:businessid").get(roleMiddleware, branchcontroller.getBranchesByOwnerAndBusiness);
mainrouter_admin.route("/GetTablereservationBranch").get(roleMiddleware, branchcontroller.get_tablereservation_branches);



module.exports = mainrouter_admin;