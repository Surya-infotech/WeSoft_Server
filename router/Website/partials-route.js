const express = require("express");
const partialsrouter_website = express.Router();
const signincontroller = require("../../controllers/Website/Partials/signin-controller");
const profilecontroller = require("../../controllers/Customer/Partials/profile-controller");
const websitesettingcontroller = require("../../controllers/Website/Partials/websitesetting-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const authmiddleware = require("../../src/auth");
const notificationcontroller = require("../../controllers/UserType/notification-controller");
const {
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

partialsrouter_website.route("/CheckWebsiteStatus").get(roleMiddleware, websitesettingcontroller.check_website_status);
partialsrouter_website.route("/GetAboutUsSetting").get(roleMiddleware, websitesettingcontroller.get_aboutus_setting);
partialsrouter_website.route("/GetAnnouncement").get(roleMiddleware, websitesettingcontroller.get_announcement_setting);
partialsrouter_website.route("/SubscribeNewsletter").post(roleMiddleware, websitesettingcontroller.subscribe_newsletter);

partialsrouter_website.route("/SigninPhoneSendOtp").post(roleMiddleware, signincontroller.websiteSigninWithPhoneSendOtp);
partialsrouter_website.route("/VerifySignInPhoneOtp").post(roleMiddleware, signincontroller.websiteSigninWithPhoneVerify);
partialsrouter_website.route("/verify-token").get(roleMiddleware, signincontroller.verifyWebsiteToken);
partialsrouter_website.route("/Logout").post(roleMiddleware, signincontroller.logoutCustomer);
partialsrouter_website.route("/save-fcm-token").post(roleMiddleware, authmiddleware.authmiddleware, signincontroller.saveCustomerFcmToken);
partialsrouter_website.route("/remove-fcm-token").post(roleMiddleware, signincontroller.removeCustomerFcmToken);

// Customer In-App Notifications
partialsrouter_website.route("/notifications").get(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.getNotifications);
partialsrouter_website.route("/notifications/read/:id").put(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.markAsRead);
partialsrouter_website.route("/notifications/clear-all").delete(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.clearAll);
partialsrouter_website.route("/notifications/:id").delete(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.deleteNotification);

// Profile for website (using Customer profile controller)
partialsrouter_website.route("/GetCustomerDetails/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, profilecontroller.getCustomer);
partialsrouter_website.route("/UpdateProfile/:customerId").put(roleMiddleware, requireCustomerSession, requireSelfCustomer, profilecontroller.updateCustomer);

module.exports = partialsrouter_website;