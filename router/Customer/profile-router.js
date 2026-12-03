const express = require("express");
const profilerouter_customer = express.Router();
const myreviewcontroller = require("../../controllers/Customer/Profile/myreview-controller");
const tablereservationcontroller = require("../../controllers/Customer/Profile/tablereservation-controller");
const manageaddresscontroller = require("../../controllers/Customer/Profile/manageaddress-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");


profilerouter_customer.route("/GetMyReviews/:customerId").get(roleMiddleware, myreviewcontroller.get_myreviews);


profilerouter_customer.route("/GetTableReservation/:customerId").get(roleMiddleware, tablereservationcontroller.get_tablereservations);
profilerouter_customer.route("/AddTableReservation/:customerId").post(roleMiddleware, tablereservationcontroller.add_tablereservation);
profilerouter_customer.route("/GetTableReservationDetails/:reservationId").get(roleMiddleware, tablereservationcontroller.get_tablereservation_details);
profilerouter_customer.route("/CancelTableReservation/:reservationId").put(roleMiddleware, tablereservationcontroller.cancel_tablereservation);

profilerouter_customer.route("/GetManageAddress/:customerId").get(roleMiddleware, manageaddresscontroller.get_manageaddresses);
profilerouter_customer.route("/AddManageAddress/:customerId").post(roleMiddleware, manageaddresscontroller.add_manageaddress);
profilerouter_customer.route("/EditManageAddress/:addressId").get(roleMiddleware, manageaddresscontroller.get_manageaddress_details);
profilerouter_customer.route("/UpdateManageAddress/:addressId").put(roleMiddleware, manageaddresscontroller.update_manageaddress);
profilerouter_customer.route("/DeleteManageAddress/:addressId").delete(roleMiddleware, manageaddresscontroller.delete_manageaddress);

module.exports = profilerouter_customer;