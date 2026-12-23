const express = require("express");
const reportrouter_admin = express.Router();
const taxreportcontroller = require("../../controllers/AdminPanel/Report/taxreport-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireAdmin } = require("../../middlewares/tenantMiddleware");

reportrouter_admin.route("/GetTaxReport/:fiscalYearId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxreportcontroller.get_tax_report);

module.exports = reportrouter_admin;