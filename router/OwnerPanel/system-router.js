const express = require("express");
const settingrouter_Owner = express.Router();
const miscsettingcontroller = require("../../controllers/OwnerPanel/System/Setting/miscsetting-controller");
const taxcontroller = require("../../controllers/OwnerPanel/System/tax-controller");
const fiscalyearcontroller = require("../../controllers/OwnerPanel/System/Setting/fiscalyear-controller");
const policycontroller = require("../../controllers/OwnerPanel/System/policy-controller");
const paymentgatewaycontroller = require("../../controllers/OwnerPanel/System/Setting/paymentgateway-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");


settingrouter_Owner.route("/GetTaxes/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.get_taxes);
settingrouter_Owner.route("/GetTaxes_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.get_active_taxes);
settingrouter_Owner.route("/AddTax/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.add_tax);
settingrouter_Owner.route("/GetTax/:ownerId/:taxid").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.edit_tax);
settingrouter_Owner.route("/UpdateTax_status/:ownerId/:taxid").put(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.update_tax_status);
settingrouter_Owner.route("/EditTax/:ownerId/:taxid").put(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.update_tax);
settingrouter_Owner.route("/DeleteTax/:ownerId/:taxId").delete(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.delete_tax);


settingrouter_Owner.route("/GetMiscSetting/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, miscsettingcontroller.get_miscsetting);
settingrouter_Owner.route("/AddMiscSetting/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, miscsettingcontroller.update_miscsetting);


settingrouter_Owner.route("/GetFiscalYear/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.get_fiscalyear);
settingrouter_Owner.route("/CheckCurrentFiscalYear/:ownerId").get(roleMiddleware, fiscalyearcontroller.check_current_fiscalyear);
settingrouter_Owner.route("/AddFiscalYear/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.add_fiscalyear);
settingrouter_Owner.route("/GetFiscalYear/:ownerId/:fiscalyearId").get(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.edit_fiscalyear);
settingrouter_Owner.route("/UpdateFiscalYear/:ownerId/:fiscalyearId").put(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.update_fiscalyear);
settingrouter_Owner.route("/DeleteFiscalYear/:ownerId/:fiscalyearId").delete(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.delete_fiscalyear);

// Business-wise Policy Management
settingrouter_Owner.route("/GetPolicies/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, policycontroller.get_policies);
settingrouter_Owner.route("/AddPolicy/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, policycontroller.add_policy);
settingrouter_Owner.route("/GetPolicy/:ownerId/:policyId").get(roleMiddleware, authmiddleware.authmiddleware, policycontroller.edit_policy);
settingrouter_Owner.route("/UpdatePolicyStatus/:ownerId/:policyId").put(roleMiddleware, authmiddleware.authmiddleware, policycontroller.update_policy_status);
settingrouter_Owner.route("/EditPolicy/:ownerId/:policyId").put(roleMiddleware, authmiddleware.authmiddleware, policycontroller.update_policy);
settingrouter_Owner.route("/DeletePolicy/:ownerId/:policyId").delete(roleMiddleware, authmiddleware.authmiddleware, policycontroller.delete_policy);

// Business-Level Customer Payment Gateway Settings
settingrouter_Owner.route("/GetBusinessPaymentGateways/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, paymentgatewaycontroller.get_business_payment_gateways);
settingrouter_Owner.route("/UpdateBusinessPaymentGateways/:ownerId/:businessId").put(roleMiddleware, authmiddleware.authmiddleware, paymentgatewaycontroller.update_business_payment_gateways);
settingrouter_Owner.route("/TestBusinessPaymentGateway/:ownerId/:businessId").post(roleMiddleware, authmiddleware.authmiddleware, paymentgatewaycontroller.test_business_payment_gateway);

module.exports = settingrouter_Owner;