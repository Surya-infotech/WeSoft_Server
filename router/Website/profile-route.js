const express = require("express");
const profilerouter_website = express.Router();
const manageaddresscontroller = require("../../controllers/Customer/Profile/manageaddress-controller");
const myreviewcontroller = require("../../controllers/Customer/Profile/myreview-controller");
const tablereservationcontroller = require("../../controllers/Customer/Profile/tablereservation-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const authmiddleware = require("../../src/auth");

// Table Reservation endpoints for Website (reusing Customer tablereservation-controller)
profilerouter_website.route("/GetTableReservation/:customerId").get(roleMiddleware, tablereservationcontroller.get_tablereservations);
profilerouter_website.route("/AddTableReservation/:customerId").post(roleMiddleware, tablereservationcontroller.add_tablereservation);
profilerouter_website.route("/GetTableReservationDetails/:reservationId").get(roleMiddleware, tablereservationcontroller.get_tablereservation_details);
profilerouter_website.route("/CancelTableReservation/:reservationId").put(roleMiddleware, tablereservationcontroller.cancel_tablereservation);

// Manage Address endpoints for Website (reusing Customer manageaddress-controller)
profilerouter_website.route("/GetManageAddress/:customerId").get(roleMiddleware, authmiddleware.authmiddleware, manageaddresscontroller.get_manageaddresses);
profilerouter_website.route("/AddManageAddress/:customerId").post(roleMiddleware, authmiddleware.authmiddleware, manageaddresscontroller.add_manageaddress);
profilerouter_website.route("/UpdateManageAddress/:addressId").put(roleMiddleware, authmiddleware.authmiddleware, manageaddresscontroller.update_manageaddress);
profilerouter_website.route("/DeleteManageAddress/:addressId").delete(roleMiddleware, authmiddleware.authmiddleware, manageaddresscontroller.delete_manageaddress);

// My Reviews endpoints for Website (reusing Customer myreview-controller)
profilerouter_website.route("/GetMyReviews/:customerId").get(roleMiddleware, authmiddleware.authmiddleware, myreviewcontroller.get_myreviews);

module.exports = profilerouter_website;