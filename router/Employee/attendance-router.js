const express = require("express");
const attendanceRouter = express.Router();
const attendanceController = require("../../controllers/Employee/Attendance/attendance-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    verifyEmployeeSessionIfTokenPresent,
} = require("../../middlewares/employeeSessionMiddleware");

attendanceRouter.route("/PinLookup").post(attendanceController.pin_lookup);
attendanceRouter.route("/MyStatus").get(roleMiddleware, requireEmployeeSession, attendanceController.my_status);
attendanceRouter.route("/ClockIn").post(verifyEmployeeSessionIfTokenPresent, attendanceController.clock_in);
attendanceRouter.route("/StartBreak").post(verifyEmployeeSessionIfTokenPresent, attendanceController.start_break);
attendanceRouter.route("/EndBreak").post(verifyEmployeeSessionIfTokenPresent, attendanceController.end_break);
attendanceRouter.route("/ClockOut").post(verifyEmployeeSessionIfTokenPresent, attendanceController.clock_out);

module.exports = attendanceRouter;
