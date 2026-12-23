const express = require("express");
const homerouter_customer = express.Router();
const itemcategorycontroller = require("../../controllers/Customer/Home/itemcategory-controller");
const businesscontroller = require("../../controllers/Customer/Home/business-controller");
const qrcodecontroller = require("../../controllers/Customer/Home/qrcode-controller");
const branchcontroller = require("../../controllers/Customer/Home/branch-controller");
const bannercontroller = require("../../controllers/Customer/Home/banner-controller");
const showcasecontroller = require("../../controllers/Website/Home/showcase-controller");
const paymentcheckoutcontroller = require("../../controllers/Customer/Payment/payment-checkout-controller");
const websiteAiController = require("../../controllers/Website/Menu/website-ai-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { strictAiLimiter } = require("../../middlewares/securityMiddleware");


homerouter_customer.route("/GetItemcategory/:branchId").get(roleMiddleware, itemcategorycontroller.get_itemcategory);
homerouter_customer.route("/Qrcode/GetItemcategory/:ownerId/:branchId").get(roleMiddleware, itemcategorycontroller.get_itemcategory_byscanner);
homerouter_customer.route("/GetItemDetails/:branchId/:itemId").get(roleMiddleware, itemcategorycontroller.get_itemdetails);
homerouter_customer.route("/GetItemDetailsScanner/:ownerId/:branchId/:itemId").get(roleMiddleware, itemcategorycontroller.get_itemdetails_by_scanner);

homerouter_customer.route("/GetBusinesses").get(roleMiddleware, businesscontroller.get_business);
homerouter_customer.route("/GetBusinessDetails/:ownerId/:businessId").get(roleMiddleware, businesscontroller.get_business_details);

homerouter_customer.route("/GetBranchDetails").get(roleMiddleware, branchcontroller.get_branch);
homerouter_customer.route("/GetBranchDetails/:ownerId/:branchId").get(roleMiddleware, branchcontroller.get_branch_details);

homerouter_customer.route("/GetTableDetails/:ownerId/:branchId/:tableId").get(roleMiddleware, qrcodecontroller.get_tabledetails);
homerouter_customer.route("/VerifyTableQR").post(roleMiddleware, qrcodecontroller.verify_table_qr);
homerouter_customer.route("/RequestWaiter").post(roleMiddleware, qrcodecontroller.request_waiter);

// Branch promotional banners from owner database
homerouter_customer.route("/GetBanners/:branchId").get(roleMiddleware, bannercontroller.get_branch_banners);
homerouter_customer.route("/Qrcode/GetBanners/:ownerId/:branchId").get(roleMiddleware, bannercontroller.get_branch_banners_byscanner);

// Dynamic website showcase sections (filtered by branch)
homerouter_customer.route("/GetShowcases/:branchId").get(roleMiddleware, showcasecontroller.get_website_showcases);

// Active business payment gateways (public keys only)
homerouter_customer.route("/GetActivePaymentGateways/:branchId").get(roleMiddleware, paymentcheckoutcontroller.get_active_payment_gateways);

// Customer App safe AI Smart Search & Cart Recommendations
homerouter_customer.route("/AiSearch/:branchId").post(roleMiddleware, strictAiLimiter, websiteAiController.ai_search_customer);
homerouter_customer.route("/AiSearch/:ownerId/:branchId").post(roleMiddleware, strictAiLimiter, websiteAiController.ai_search_customer);
homerouter_customer.route("/AiRecommendations/:branchId").get(roleMiddleware, websiteAiController.ai_recommendations_customer);
homerouter_customer.route("/AiRecommendations/:ownerId/:branchId").get(roleMiddleware, websiteAiController.ai_recommendations_customer);

module.exports = homerouter_customer;