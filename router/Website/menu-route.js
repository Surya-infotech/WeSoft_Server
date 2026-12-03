const express = require("express");
const menurouter_website = express.Router();
const itemcategorycontroller = require("../../controllers/Customer/Home/itemcategory-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");

// Menu, item categories, items, and deals/bundles for website
menurouter_website.route("/GetItemcategory/:branchId").get(roleMiddleware, itemcategorycontroller.get_itemcategory);

module.exports = menurouter_website;