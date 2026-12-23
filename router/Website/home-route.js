const express = require("express");
const homerouter_website = express.Router();
const bannercontroller = require("../../controllers/Website/Home/banner-controller");
const branchcontroller = require("../../controllers/Website/Home/branch-controller");
const reviewcontroller = require("../../controllers/Website/Home/review-controller");
const showcasecontroller = require("../../controllers/Website/Home/showcase-controller");
const featurecontroller = require("../../controllers/Website/Home/feature-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");

// Home banners
homerouter_website.route("/GetHomeBanners/:branchId").get(roleMiddleware, bannercontroller.get_home_banners);

// Business branches for website
homerouter_website.route("/GetBranches").get(roleMiddleware, branchcontroller.get_business_branches);

// Branch settings & operating hours for website
homerouter_website.route("/GetBranchSettings/:branchId").get(roleMiddleware, branchcontroller.get_branch_settings);

// Business reviews for website (filtered by subdomain, not by branch)
homerouter_website.route("/GetReviews").get(roleMiddleware, reviewcontroller.get_business_reviews);

// Website feature cards (from owner database website setting table)
homerouter_website.route("/GetFeatures").get(roleMiddleware, featurecontroller.get_website_features);


// Dynamic website showcase sections (filtered by subdomain & branch)
homerouter_website.route("/GetShowcases/:branchId").get(roleMiddleware, showcasecontroller.get_website_showcases);

module.exports = homerouter_website;