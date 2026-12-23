const express = require("express");
const partialsrouter = express.Router();
const authmiddleware = require("../../src/auth");
const signincontroller = require("../../controllers/Employee/Partials/signin-controller");
const profilecontroller = require("../../controllers/Employee/Partials/profile-controller");
const deleteemployeecontroller = require("../../controllers/Employee/Partials/delete-employee-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeOrTenantSession,
} = require("../../middlewares/employeeSessionMiddleware");

const requireSelfEmployee = requireSelfEmployeeParam("employeeId");

partialsrouter.route("/SigninPhoneSendOtp").post(roleMiddleware, signincontroller.signinWithPhoneSendOtp);
partialsrouter.route("/SigninPhoneVerify").post(roleMiddleware, signincontroller.signinWithPhoneVerify);
partialsrouter.route("/Logout").post(roleMiddleware, signincontroller.logoutEmployee);
partialsrouter.route("/save-fcm-token").post(roleMiddleware, authmiddleware.authmiddleware, signincontroller.saveEmployeeFcmToken);

partialsrouter.route("/GetEmployeeByEmpId/:empId").get(roleMiddleware, requireEmployeeOrTenantSession, profilecontroller.getEmployeeByEmpId);
partialsrouter.route("/GetProfile/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployee, profilecontroller.getEmployee);
partialsrouter.route("/UpdateProfile/:employeeId").put(roleMiddleware, requireEmployeeSession, requireSelfEmployee, profilecontroller.updateEmployee);

partialsrouter.route("/DeleteAccountSendOtp/:employeeId").post(roleMiddleware, requireEmployeeSession, requireSelfEmployee, deleteemployeecontroller.sendDeleteAccountOtp);
partialsrouter.route("/DeleteAccountVerifyAndDelete/:employeeId").post(roleMiddleware, requireEmployeeSession, requireSelfEmployee, deleteemployeecontroller.verifyOtpAndDeleteAccount);

module.exports = partialsrouter;