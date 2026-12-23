const express = require("express");
const profilerouter_customer = express.Router();
const myreviewcontroller = require("../../controllers/Customer/Profile/myreview-controller");
const tablereservationcontroller = require("../../controllers/Customer/Profile/tablereservation-controller");
const manageaddresscontroller = require("../../controllers/Customer/Profile/manageaddress-controller");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    verifyCustomerSessionIfTokenPresent,
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../../middlewares/customerSessionMiddleware");

const requireSelfCustomer = requireSelfCustomerParam("customerId");

profilerouter_customer.use(roleMiddleware);

profilerouter_customer.route("/GetMyReviews/:customerId").get(requireCustomerSession, requireSelfCustomer, myreviewcontroller.get_myreviews);

profilerouter_customer.route("/GetTableReservation/:customerId").get(requireCustomerSession, requireSelfCustomer, tablereservationcontroller.get_tablereservations);
profilerouter_customer.route("/DepositQuote").post(verifyCustomerSessionIfTokenPresent, tablereservationcontroller.get_deposit_quote);
profilerouter_customer.route("/DepositQuote/:customerId").post(requireCustomerSession, requireSelfCustomer, tablereservationcontroller.get_deposit_quote);
profilerouter_customer.route("/AddTableReservation/:customerId").post(requireCustomerSession, requireSelfCustomer, tablereservationcontroller.add_tablereservation);
profilerouter_customer.route("/VerifyReservationDepositPayment").post(verifyCustomerSessionIfTokenPresent, tablereservationcontroller.verify_reservation_deposit_payment);
profilerouter_customer.route("/RetryReservationDepositSession/:reservationId").post(requireCustomerSession, tablereservationcontroller.retry_reservation_deposit_session);
profilerouter_customer.route("/GetTableReservationDetails/:reservationId").get(requireCustomerSession, tablereservationcontroller.get_tablereservation_details);
profilerouter_customer.route("/CancelTableReservation/:reservationId").put(requireCustomerSession, tablereservationcontroller.cancel_tablereservation);

profilerouter_customer.route("/GetManageAddress/:customerId").get(requireCustomerSession, requireSelfCustomer, manageaddresscontroller.get_manageaddresses);
profilerouter_customer.route("/AddManageAddress/:customerId").post(requireCustomerSession, requireSelfCustomer, manageaddresscontroller.add_manageaddress);
profilerouter_customer.route("/EditManageAddress/:addressId").get(requireCustomerSession, manageaddresscontroller.get_manageaddress_details);
profilerouter_customer.route("/UpdateManageAddress/:addressId").put(requireCustomerSession, manageaddresscontroller.update_manageaddress);
profilerouter_customer.route("/DeleteManageAddress/:addressId").delete(requireCustomerSession, manageaddresscontroller.delete_manageaddress);

module.exports = profilerouter_customer;