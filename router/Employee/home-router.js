const express = require("express");
const homerouter_employee = express.Router();
const homecontroller = require("../../controllers/Employee/Home/home-controller");
const qrcodecontroller = require("../../controllers/Employee/Home/qrcode-controller");
const giftcardcontroller = require("../../controllers/OwnerPanel/Marketing/giftcard-controller");
const cashbackcontroller = require("../../controllers/OwnerPanel/Marketing/cashback-controller");
const aiController = require("../../controllers/OwnerPanel/AI/ai-controller");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const {
    requireEmployeeSession,
    requireSelfEmployeeParam,
    requireEmployeeTenantOwnership,
} = require("../../middlewares/employeeSessionMiddleware");


homerouter_employee.route("/GetEmployeeDetails/:employeeId").get(roleMiddleware, requireEmployeeSession, requireSelfEmployeeParam("employeeId"), homecontroller.get_employeedetails);
homerouter_employee.route("/GetItemcategory/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_itemcategory);
homerouter_employee.route("/GetItemDetails/:ownerId/:itemId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_itemdetails);
homerouter_employee.route("/VerifyTableQR").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, qrcodecontroller.verify_table_qr);
homerouter_employee.route("/GetWaiterRequests/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.get_waiter_requests);
homerouter_employee.route("/AcknowledgeWaiterRequest/:ownerId/:requestId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.acknowledge_waiter_request);
homerouter_employee.route("/CheckGiftCardBalance/:ownerId/:branchId").post(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, giftcardcontroller.check_gift_card_balance_pos);
homerouter_employee.route("/LookupCustomerWallet/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, cashbackcontroller.lookup_customer_wallet_pos);
homerouter_employee.route("/LookupBarcode/:ownerId/:branchId/:code").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, homecontroller.lookup_barcode);
homerouter_employee.route("/AiUpsells/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireModule("aiassistant"), aiController.get_pos_upsells);

module.exports = homerouter_employee;