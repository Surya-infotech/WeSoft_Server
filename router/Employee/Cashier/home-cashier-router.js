const express = require("express");
const homerouter_employee_cashier = express.Router();
const homecontroller = require("../../../controllers/Employee/Cashier/Home/home-contoller");
const posregistershiftcontroller = require("../../../controllers/OwnerPanel/Home/posregistershift-controller");
const posstationcontroller = require("../../../controllers/OwnerPanel/Main/posstation-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireEmployeeTenantOwnership } = require("../../../middlewares/employeeSessionMiddleware");

homerouter_employee_cashier.route("/GetOrderCounts/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_cashier_dashboard_counts);
homerouter_employee_cashier.route("/GetMonthlyOrderCount/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_current_month_kot_counts);

// POS Station & Shift Register Routes for Cashier
homerouter_employee_cashier.route("/GetPosStations/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posstationcontroller.get_pos_stations);
homerouter_employee_cashier.route("/GetActiveShift/:ownerId/:branchId/:posStationId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.get_active_shift);
homerouter_employee_cashier.route("/OpenRegisterShift/:ownerId/:branchId/:posStationId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.open_shift);
homerouter_employee_cashier.route("/AddCashMovement/:ownerId/:branchId/:shiftId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.add_cash_movement);
homerouter_employee_cashier.route("/GetShiftSummary/:ownerId/:branchId/:shiftId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.get_shift_summary);
homerouter_employee_cashier.route("/CloseRegisterShift/:ownerId/:branchId/:shiftId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.close_shift);
homerouter_employee_cashier.route("/GetShiftHistory/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, posregistershiftcontroller.get_shift_history);

module.exports = homerouter_employee_cashier;
