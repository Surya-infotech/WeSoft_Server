const express = require("express");
const reportrouter_admin = express.Router();
const taxreportcontroller = require("../../controllers/AdminPanel/Report/taxreport-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");

reportrouter_admin.route("/GetTaxReport/:fiscalYearId").get(roleMiddleware, authmiddleware.authmiddleware, taxreportcontroller.get_tax_report);

module.exports = reportrouter_admin;