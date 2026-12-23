const express = require("express");
const reservationsrouter_employee_host = express.Router();
const reservationscontroller = require("../../../controllers/Employee/Host/Reservations/reservations-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireEmployeeTenantOwnership } = require("../../../middlewares/employeeSessionMiddleware");
const { requireModule } = require("../../../middlewares/moduleMiddleware");
const requireTableReservation = requireModule("tablereservation");

reservationsrouter_employee_host.route("/GetReservations/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.get_reservations);
reservationsrouter_employee_host.route("/GetReservationDetails/:ownerId/:branchId/:reservationId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.get_reservation_by_id);
reservationsrouter_employee_host.route("/UpdateReservationStatus/:ownerId/:branchId/:reservationId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.update_reservation_status);
reservationsrouter_employee_host.route("/AssignReservationTable/:ownerId/:branchId/:reservationId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.assign_reservation_table);
reservationsrouter_employee_host.route("/GetFloorAvailability/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.get_floor_availability);
reservationsrouter_employee_host.route("/DepositQuote/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.get_host_deposit_quote);
reservationsrouter_employee_host.route("/AddHostReservation/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.add_host_reservation);
reservationsrouter_employee_host.route("/CollectReservationDeposit/:ownerId/:branchId/:reservationId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.collect_host_deposit);
reservationsrouter_employee_host.route("/CreateReservationDepositLink/:ownerId/:branchId/:reservationId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.create_host_deposit_link);
reservationsrouter_employee_host.route("/ReservationDepositLinkStatus/:ownerId/:branchId/:reservationId/:transactionRef").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.get_host_deposit_link_status);
reservationsrouter_employee_host.route("/WaiveReservationDeposit/:ownerId/:branchId/:reservationId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.waive_host_deposit);
reservationsrouter_employee_host.route("/RefundReservationDeposit/:ownerId/:branchId/:reservationId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireTableReservation, reservationscontroller.refund_host_deposit);

module.exports = reservationsrouter_employee_host;
