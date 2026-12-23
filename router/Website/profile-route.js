const express = require("express");
const profilerouter_website = express.Router();
const manageaddresscontroller = require("../../controllers/Customer/Profile/manageaddress-controller");
const myreviewcontroller = require("../../controllers/Customer/Profile/myreview-controller");
const tablereservationcontroller = require("../../controllers/Customer/Profile/tablereservation-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

// Table Reservation endpoints for Website (reusing Customer tablereservation-controller)
profilerouter_website.route("/GetTableReservation/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, tablereservationcontroller.get_tablereservations);
profilerouter_website.route("/DepositQuote").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, tablereservationcontroller.get_deposit_quote);
profilerouter_website.route("/DepositQuote/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, tablereservationcontroller.get_deposit_quote);
profilerouter_website.route("/AddTableReservation/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, tablereservationcontroller.add_tablereservation);
profilerouter_website.route("/VerifyReservationDepositPayment").post(roleMiddleware, verifyCustomerSessionIfTokenPresent, tablereservationcontroller.verify_reservation_deposit_payment);
profilerouter_website.route("/RetryReservationDepositSession/:reservationId").post(roleMiddleware, requireCustomerSession, tablereservationcontroller.retry_reservation_deposit_session);
profilerouter_website.route("/GetTableReservationDetails/:reservationId").get(roleMiddleware, requireCustomerSession, tablereservationcontroller.get_tablereservation_details);
profilerouter_website.route("/CancelTableReservation/:reservationId").put(roleMiddleware, requireCustomerSession, tablereservationcontroller.cancel_tablereservation);

// Manage Address endpoints for Website (reusing Customer manageaddress-controller)
profilerouter_website.route("/GetManageAddress/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, manageaddresscontroller.get_manageaddresses);
profilerouter_website.route("/AddManageAddress/:customerId").post(roleMiddleware, requireCustomerSession, requireSelfCustomer, manageaddresscontroller.add_manageaddress);
profilerouter_website.route("/UpdateManageAddress/:addressId").put(roleMiddleware, requireCustomerSession, manageaddresscontroller.update_manageaddress);
profilerouter_website.route("/DeleteManageAddress/:addressId").delete(roleMiddleware, requireCustomerSession, manageaddresscontroller.delete_manageaddress);

// My Reviews endpoints for Website (reusing Customer myreview-controller)
profilerouter_website.route("/GetMyReviews/:customerId").get(roleMiddleware, requireCustomerSession, requireSelfCustomer, myreviewcontroller.get_myreviews);

module.exports = profilerouter_website;