const express = require("express");
const hrmsrouter_Owner = express.Router();
const employeecontroller = require("../../controllers/OwnerPanel/HRMS/employee-controller");
const staffController = require("../../controllers/OwnerPanel/HRMS/staff-controller");
const ownerAttendanceController = require("../../controllers/OwnerPanel/HRMS/attendance-controller");
const shiftsController = require("../../controllers/OwnerPanel/HRMS/shifts-controller");
const shiftTemplateController = require("../../controllers/OwnerPanel/HRMS/shift-template-controller");
const payrollController = require("../../controllers/OwnerPanel/HRMS/payroll-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const requireHrms = requireModule("hrms");

// ================= Employees =================
hrmsrouter_Owner.route("/GetEmployee/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.get_employee);
hrmsrouter_Owner.route("/GetEmployeeDetails/:ownerId/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.get_employee_by_id);
hrmsrouter_Owner.route("/GetEmployeeJobHistory/:ownerId/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.get_employee_job_history);
hrmsrouter_Owner.route("/GetEmployeePermissions/:ownerId/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, employeecontroller.get_employee_permissions);
hrmsrouter_Owner.route("/UpdateEmployeePermissions/:ownerId/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.update_employee_permissions);
hrmsrouter_Owner.route("/AddEmployee/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.add_employee);
hrmsrouter_Owner.route("/CreateEmployee/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.create_employee);
hrmsrouter_Owner.route("/UpdateEmployee_status/:ownerId/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.updateemployee_status);
hrmsrouter_Owner.route("/EditEmployee/:ownerId/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.update_employee);
hrmsrouter_Owner.route("/DeleteEmployee/:ownerId/:employeeId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, employeecontroller.deleteemployee);

// ================= Pay Profile & Clock PIN =================
hrmsrouter_Owner.route("/GetPayProfile/:ownerId/:employeeId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, staffController.get_pay_profile);
hrmsrouter_Owner.route("/UpdatePayProfile/:ownerId/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, staffController.update_pay_profile);
hrmsrouter_Owner.route("/SetClockPin/:ownerId/:employeeId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, staffController.set_clock_pin);
hrmsrouter_Owner.route("/ClearClockPin/:ownerId/:employeeId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, staffController.clear_clock_pin);

// ================= Attendance & Timesheets =================
hrmsrouter_Owner.route("/Timesheets/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, ownerAttendanceController.get_timesheets);
hrmsrouter_Owner.route("/AdjustTimesheet/:ownerId/:attendanceId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, ownerAttendanceController.adjust_timesheet);
hrmsrouter_Owner.route("/ApproveTimesheets/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, ownerAttendanceController.approve_timesheets);

// ================= Shift Scheduling & Leave/Swap Approvals =================
hrmsrouter_Owner
    .route("/WeeklyRoster/:ownerId/:branchId")
    .get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.get_weekly_roster);

hrmsrouter_Owner
    .route("/AssignShift/:ownerId/:branchId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.assign_shift);

hrmsrouter_Owner
    .route("/Shift/:ownerId/:branchId/:shiftScheduleId")
    .delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.delete_shift);

hrmsrouter_Owner
    .route("/CopyPreviousWeek/:ownerId/:branchId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.copy_previous_week);

hrmsrouter_Owner
    .route("/PublishWeek/:ownerId/:branchId")
    .post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.publish_week);

hrmsrouter_Owner
    .route("/Requests/:ownerId/:branchId")
    .get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.list_requests);

hrmsrouter_Owner
    .route("/ReviewRequest/:ownerId/:branchId")
    .put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftsController.review_request);

// ================= Shift Templates (Standardized CRUD) =================
hrmsrouter_Owner.route("/GetShiftTemplates/:ownerId/:selectedBranch").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.get_shift_templates);
hrmsrouter_Owner.route("/AddShiftTemplate/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.add_shift_template);
hrmsrouter_Owner.route("/GetShiftTemplate/:ownerId/:templateId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.get_shift_template_by_id);
hrmsrouter_Owner.route("/UpdateShiftTemplate/:ownerId/:templateId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.update_shift_template);
hrmsrouter_Owner.route("/UpdateShiftTemplate_status/:ownerId/:templateId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.update_shift_template_status);
hrmsrouter_Owner.route("/DeleteShiftTemplate/:ownerId/:templateId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, shiftTemplateController.delete_shift_template);

// ================= Payroll Runs & Payslips =================
hrmsrouter_Owner.route("/Payroll/Employees/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.get_payroll_employees);
hrmsrouter_Owner.route("/Payroll/Readiness/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.get_payroll_readiness);
hrmsrouter_Owner.route("/Payroll/Runs/:ownerId/:branchId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.list_payroll_runs);
hrmsrouter_Owner.route("/Payroll/Run/:ownerId/:payrollRunId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.delete_draft_payroll);
hrmsrouter_Owner.route("/Payroll/GenerateDraft/:ownerId/:branchId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.generate_draft_payroll);
hrmsrouter_Owner.route("/Payroll/UpdateEntry/:ownerId/:payrollRunId/:employeeId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.update_payroll_entry);
hrmsrouter_Owner.route("/Payroll/Finalize/:ownerId/:payrollRunId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.finalize_payroll_run);
hrmsrouter_Owner.route("/Payroll/MarkPaid/:ownerId/:payrollRunId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.mark_payroll_paid);
hrmsrouter_Owner.route("/Payroll/ExportBankCsv/:ownerId/:payrollRunId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireHrms, payrollController.export_bank_csv);

module.exports = hrmsrouter_Owner;
