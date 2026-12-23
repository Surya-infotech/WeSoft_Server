const express = require("express");
const menurouter_website = express.Router();
const itemcategorycontroller = require("../../controllers/Customer/Home/itemcategory-controller");
const websiteAiController = require("../../controllers/Website/Menu/website-ai-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { strictAiLimiter } = require("../../middlewares/securityMiddleware");

// Menu, item categories, items, and deals/bundles for website
menurouter_website.route("/GetItemcategory/:branchId").get(roleMiddleware, itemcategorycontroller.get_itemcategory);
menurouter_website.route("/AiSearch/:branchId").post(roleMiddleware, strictAiLimiter, websiteAiController.ai_search_website);
menurouter_website.route("/AiRecommendations/:branchId").get(roleMiddleware, websiteAiController.ai_recommendations_website);

module.exports = menurouter_website;