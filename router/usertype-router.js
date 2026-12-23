const express = require("express");
const usertyperouter = express.Router();
const ownercontroller = require("../controllers/UserType/owner-controller");
const managercontroller = require("../controllers/UserType/manager-controller");
const admincontroller = require("../controllers/UserType/admin-controller");
const notificationcontroller = require("../controllers/UserType/notification-controller");
const adminchangepasswordcontroller = require("../controllers/AdminPanel/Partials/changepassword-controller");
const ownerchangepasswordcontroller = require("../controllers/OwnerPanel/Partials/changepassword-controller");
const adminOwnerImpersonationController = require("../controllers/AdminPanel/Users/owner-coontroller");
const roleMiddleware = require("../middlewares/roleMiddleware");
const authmiddleware = require("../src/auth");
const { requireAdmin, requireTenantOwnership, requireSelfUserParam } = require("../middlewares/tenantMiddleware");
const requireManagerSelf = requireSelfUserParam("employeeId", ["Manager"]);

usertyperouter.route("/manager/Signin").post(roleMiddleware, managercontroller.login_manager);
usertyperouter.route("/manager/Logout").post(roleMiddleware, managercontroller.logout_manager);
usertyperouter.route("/manager/GetLoginActivity/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.getManagerLoginActivity);
usertyperouter.route("/manager/GetManagerDetails/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.getManagerDetailsById);
usertyperouter.route("/manager/UpdateManagerDetails/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.updateManager);
usertyperouter.route("/manager/ForgotPasswordSendOTP").post(roleMiddleware, managercontroller.forgotPasswordSendOTP);
usertyperouter.route("/manager/ForgotPasswordVerifyOTP").post(roleMiddleware, managercontroller.forgotPasswordVerifyOTP);
usertyperouter.route("/manager/ForgotPasswordResendOTP").post(roleMiddleware, managercontroller.forgotPasswordResendOTP);
usertyperouter.route("/manager/ForgotPasswordResetPassword").post(roleMiddleware, managercontroller.forgotPasswordResetPassword);
usertyperouter.route("/manager/VerifyOldPassword").post(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.verifyOldPassword);
usertyperouter.route("/manager/VerifyOldPassword/:employeeId").post(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.verifyOldPassword);
usertyperouter.route("/manager/ChangePassword").put(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.changePassword);
usertyperouter.route("/manager/ChangePassword/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.changePassword);
usertyperouter.route("/manager/GetMiscSetting").get(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.getManagerMiscSetting);
usertyperouter.route("/manager/GetMiscSetting/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.getManagerMiscSetting);
usertyperouter.route("/manager/UpdateMiscSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.updateManagerMiscSetting);
usertyperouter.route("/manager/UpdateMiscSetting/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireManagerSelf, managercontroller.updateManagerMiscSetting);

usertyperouter.route("/admin/verify-token").get(roleMiddleware, admincontroller.verifyToken);
usertyperouter.route("/admin/Signin").post(roleMiddleware, admincontroller.login_admin);
usertyperouter.route("/admin/Logout").post(roleMiddleware, admincontroller.logout_admin);
usertyperouter.route("/admin/GetAdminDetails").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, admincontroller.getAdminDetailsById);
usertyperouter.route("/admin/GetLoginActivity").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, admincontroller.getAdminLoginActivity);
usertyperouter.route("/admin/UpdateAdminDetails").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, admincontroller.updateAdmin);
usertyperouter.route("/admin/VerifyOldPassword").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, adminchangepasswordcontroller.verifyOldPassword);
usertyperouter.route("/admin/ChangePassword").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, adminchangepasswordcontroller.changePassword);
usertyperouter.route("/admin/save-fcm-token").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, admincontroller.saveFcmToken);
usertyperouter.route("/admin/remove-fcm-token").post(roleMiddleware, admincontroller.removeFcmToken);

usertyperouter.route("/owner/ValidateReferralCode").post(roleMiddleware, ownercontroller.validate_referral_code);
usertyperouter.route("/owner/verify-token").get(roleMiddleware, ownercontroller.verifyToken);
usertyperouter.route("/owner/exchange-impersonation").post(roleMiddleware, adminOwnerImpersonationController.exchange_impersonation_code);
usertyperouter.route("/owner/Signup").post(roleMiddleware, ownercontroller.add_owner);
usertyperouter.route("/owner/Signin").post(roleMiddleware, ownercontroller.login_owner);
usertyperouter.route("/owner/Logout").post(roleMiddleware, ownercontroller.logout_owner);
usertyperouter.route("/owner/GetownerDetails/:ownerid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ownercontroller.getOwnerDetailsById);
usertyperouter.route("/owner/GetLoginActivity/:ownerid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ownercontroller.getLoginActivity);
usertyperouter.route("/owner/UpdateownerDetails/:ownerid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, ownercontroller.updateOwner);
usertyperouter.route("/owner/VerifyOldPassword").post(roleMiddleware, authmiddleware.authmiddleware, ownerchangepasswordcontroller.verifyOldPassword);
usertyperouter.route("/owner/ChangePassword").put(roleMiddleware, authmiddleware.authmiddleware, ownerchangepasswordcontroller.changePassword);
usertyperouter.route("/owner/ForgotPasswordSendOTP").post(roleMiddleware, ownercontroller.forgotPasswordSendOTP);
usertyperouter.route("/owner/ForgotPasswordVerifyOTP").post(roleMiddleware, ownercontroller.forgotPasswordVerifyOTP);
usertyperouter.route("/owner/ForgotPasswordResendOTP").post(roleMiddleware, ownercontroller.forgotPasswordResendOTP);
usertyperouter.route("/owner/ForgotPasswordResetPassword").post(roleMiddleware, ownercontroller.forgotPasswordResetPassword);
usertyperouter.route("/owner/save-fcm-token").post(roleMiddleware, authmiddleware.authmiddleware, ownercontroller.saveFcmToken);
usertyperouter.route("/owner/remove-fcm-token").post(roleMiddleware, ownercontroller.removeFcmToken);

// General In-App Notifications (Owner and Admin)
usertyperouter.route("/notifications").get(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.getNotifications);
usertyperouter.route("/notifications/read/:id").put(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.markAsRead);
usertyperouter.route("/notifications/clear-all").delete(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.clearAll);
usertyperouter.route("/notifications/:id").delete(roleMiddleware, authmiddleware.authmiddleware, notificationcontroller.deleteNotification);

module.exports = usertyperouter;