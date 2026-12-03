const express = require("express");
const reservationsrouter_employee_host = express.Router();
const reservationscontroller = require("../../../controllers/Employee/Host/Reservations/reservations-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");


reservationsrouter_employee_host.route("/GetReservations/:ownerId/:branchId").get(roleMiddleware, reservationscontroller.get_reservations);
reservationsrouter_employee_host.route("/GetReservationDetails/:ownerId/:branchId/:reservationId").get(roleMiddleware, reservationscontroller.get_reservation_by_id);
reservationsrouter_employee_host.route("/UpdateReservationStatus/:ownerId/:branchId/:reservationId").put(roleMiddleware, reservationscontroller.update_reservation_status);
reservationsrouter_employee_host.route("/AssignReservationTable/:ownerId/:branchId/:reservationId").put(roleMiddleware, reservationscontroller.assign_reservation_table);
reservationsrouter_employee_host.route("/GetFloorAvailability/:ownerId/:branchId").get(roleMiddleware, reservationscontroller.get_floor_availability);

module.exports = reservationsrouter_employee_host;