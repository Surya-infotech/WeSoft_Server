const express = require("express");
const shiftsRouter = express.Router();
const shiftsController = require("../../controllers/Employee/Shifts/shifts-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireEmployeeSession } = require("../../middlewares/employeeSessionMiddleware");

shiftsRouter
    .route("/MySchedule")
    .get(roleMiddleware, requireEmployeeSession, shiftsController.my_schedule);

shiftsRouter
    .route("/RequestLeave")
    .post(roleMiddleware, requireEmployeeSession, shiftsController.request_leave);

shiftsRouter
    .route("/RequestSwap")
    .post(roleMiddleware, requireEmployeeSession, shiftsController.request_swap);

module.exports = shiftsRouter;
