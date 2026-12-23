const express = require("express");
const payrollRouter = express.Router();
const employeePayrollController = require("../../controllers/Employee/Payroll/payroll-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireEmployeeSession } = require("../../middlewares/employeeSessionMiddleware");

payrollRouter
    .route("/MyPayslips")
    .get(roleMiddleware, requireEmployeeSession, employeePayrollController.my_payslips);

payrollRouter
    .route("/PayslipPdf/:payrollRunId")
    .get(roleMiddleware, requireEmployeeSession, employeePayrollController.download_my_payslip_pdf);

module.exports = payrollRouter;
