const express = require("express");
const settingrouter_Owner = express.Router();
const miscsettingcontroller = require("../../controllers/OwnerPanel/System/Setting/miscsetting-controller");
const taxcontroller = require("../../controllers/OwnerPanel/System/tax-controller");
const fiscalyearcontroller = require("../../controllers/OwnerPanel/System/Setting/fiscalyear-controller");
const policycontroller = require("../../controllers/OwnerPanel/System/policy-controller");
const paymentgatewaycontroller = require("../../controllers/OwnerPanel/System/Setting/paymentgateway-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");


settingrouter_Owner.route("/GetTaxes/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.get_taxes);
settingrouter_Owner.route("/GetTaxes_statustrue/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.get_active_taxes);
settingrouter_Owner.route("/AddTax/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.add_tax);
settingrouter_Owner.route("/GetTax/:ownerId/:taxid").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.edit_tax);
settingrouter_Owner.route("/UpdateTax_status/:ownerId/:taxid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.update_tax_status);
settingrouter_Owner.route("/EditTax/:ownerId/:taxid").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.update_tax);
settingrouter_Owner.route("/DeleteTax/:ownerId/:taxId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, taxcontroller.delete_tax);


settingrouter_Owner.route("/GetMiscSetting/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, miscsettingcontroller.get_miscsetting);
settingrouter_Owner.route("/AddMiscSetting/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, miscsettingcontroller.update_miscsetting);


settingrouter_Owner.route("/GetFiscalYear/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, fiscalyearcontroller.get_fiscalyear);
settingrouter_Owner.route("/CheckCurrentFiscalYear/:ownerId").get(roleMiddleware, fiscalyearcontroller.check_current_fiscalyear);
settingrouter_Owner.route("/AddFiscalYear/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, fiscalyearcontroller.add_fiscalyear);
settingrouter_Owner.route("/GetFiscalYear/:ownerId/:fiscalyearId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, fiscalyearcontroller.edit_fiscalyear);
settingrouter_Owner.route("/UpdateFiscalYear/:ownerId/:fiscalyearId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, fiscalyearcontroller.update_fiscalyear);
settingrouter_Owner.route("/DeleteFiscalYear/:ownerId/:fiscalyearId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, fiscalyearcontroller.delete_fiscalyear);

// Business-wise Policy Management
settingrouter_Owner.route("/GetPolicies/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.get_policies);
settingrouter_Owner.route("/AddPolicy/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.add_policy);
settingrouter_Owner.route("/GetPolicy/:ownerId/:policyId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.edit_policy);
settingrouter_Owner.route("/UpdatePolicyStatus/:ownerId/:policyId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.update_policy_status);
settingrouter_Owner.route("/EditPolicy/:ownerId/:policyId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.update_policy);
settingrouter_Owner.route("/DeletePolicy/:ownerId/:policyId").delete(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, policycontroller.delete_policy);

// Business-Level Customer Payment Gateway Settings
settingrouter_Owner.route("/GetBusinessPaymentGateways/:ownerId/:businessId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentgatewaycontroller.get_business_payment_gateways);
settingrouter_Owner.route("/UpdateBusinessPaymentGateways/:ownerId/:businessId").put(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentgatewaycontroller.update_business_payment_gateways);
settingrouter_Owner.route("/TestBusinessPaymentGateway/:ownerId/:businessId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, paymentgatewaycontroller.test_business_payment_gateway);

module.exports = settingrouter_Owner;