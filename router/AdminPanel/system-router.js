const express = require("express");
const systemrouter = express.Router();
const currencycontroller = require("../../controllers/AdminPanel/System/Setting/currency-controller");
const taxcontroller = require("../../controllers/AdminPanel/System/Setting/tax-controller");
const fiscalyearcontroller = require("../../controllers/AdminPanel/System/Setting/fiscalyear-controller");
const generalsettingcontroller = require("../../controllers/AdminPanel/System/Setting/generalsetting-controller");
const socialmediacontroller = require("../../controllers/AdminPanel/System/Setting/socialmedia-controller");
const miscsettingcontroller = require("../../controllers/AdminPanel/System/Setting/miscsetting-controller");
const invoicesettingcontroller = require("../../controllers/AdminPanel/System/Setting/invoicesetting-controller");
const referralcontroller = require("../../controllers/AdminPanel/System/Setting/referral-controller");
const paymentgatewaycontroller = require("../../controllers/AdminPanel/System/Setting/paymentgateway-controller");
const aisettingcontroller = require("../../controllers/AdminPanel/System/Setting/aisetting-controller");
const auditlogcontroller = require("../../controllers/AdminPanel/System/auditlog-controller");
const contactuscontroller = require("../../controllers/AdminPanel/System/contactus-controller");
const demorequestcontroller = require("../../controllers/AdminPanel/System/demorequest-controller");
const subscribercontroller = require("../../controllers/AdminPanel/System/subscriber-controller");
const helpcentercontroller = require("../../controllers/AdminPanel/System/helpcenter-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireAdmin, requireTenantOwnership } = require("../../middlewares/tenantMiddleware");

// Contact Us Routes
systemrouter.route("/GetContactUs").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, contactuscontroller.get_contactus);
systemrouter.route("/AddContactUs").post(roleMiddleware, contactuscontroller.add_contactus);
systemrouter.route("/SendContactEmail").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, contactuscontroller.send_contact_email);

// Dedicated Demo Request Routes
systemrouter.route("/AddDemoRequest").post(roleMiddleware, demorequestcontroller.add_demo_request);



// Newsletter Subscriber Routes
systemrouter.route("/SubscribeNewsletter").post(roleMiddleware, subscribercontroller.subscribe_newsletter);
systemrouter.route("/GetSubscribers").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, subscribercontroller.get_subscribers);
systemrouter.route("/SendSubscriberEmail").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, subscribercontroller.send_subscriber_email);

// Help Center Routes
systemrouter.route("/GetHelpCenter").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, helpcentercontroller.get_helpcenter);
systemrouter.route("/GetHelpCenterByOwner/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, helpcentercontroller.get_owner_helpcenter);
systemrouter.route("/GetHelpCenterDetail/:helpCenterId").get(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.get_helpcenter_by_id);
systemrouter.route("/ResolveHelpCenter/:helpCenterId").put(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.resolve_helpcenter);
systemrouter.route("/AddHelpCenterByOwner/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, helpcentercontroller.add_owner_helpcenter);
systemrouter.route("/AddHelpCenterMessage/:helpCenterId").post(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.add_helpcenter_message);

// Currency Routes
systemrouter.route("/GetCurrencies").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.get_currency);
systemrouter.route("/GetCurrencies_statustrue").get(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.get_currency_with_statustrue);
systemrouter.route("/AddCurrency").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.addCurrency);
systemrouter.route("/EditCurrency/:currencyid").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.edit_currency);
systemrouter.route("/UpdateCurrency_status/:currencyid").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.updateCurrency_status);
systemrouter.route("/UpdateCurrency/:currencyid").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.updateCurrency);
systemrouter.route("/DeleteCurrency/:currencyid").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, currencycontroller.deletecurrency);

// Tax Routes
systemrouter.route("/GetTaxes").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.get_taxes);
systemrouter.route("/GetActiveTaxes").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.get_active_taxes);
systemrouter.route("/AddTax").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.add_tax);
systemrouter.route("/EditTax/:taxId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.edit_tax);
systemrouter.route("/UpdateTaxStatus/:taxId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.update_tax_status);
systemrouter.route("/UpdateTax/:taxId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.update_tax);
systemrouter.route("/DeleteTax/:taxId").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, taxcontroller.delete_tax);

// Fiscal Year Routes
systemrouter.route("/CheckCurrentFiscalYear").get(roleMiddleware, fiscalyearcontroller.check_current_fiscalyear);
systemrouter.route("/GetFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, fiscalyearcontroller.get_fiscalyear);
systemrouter.route("/AddFiscalYear").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, fiscalyearcontroller.add_fiscalyear);
systemrouter.route("/EditFiscalYear/:fiscalyearId").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, fiscalyearcontroller.edit_fiscalyear);
systemrouter.route("/UpdateFiscalYear/:fiscalyearId").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, fiscalyearcontroller.update_fiscalyear);
systemrouter.route("/DeleteFiscalYear/:fiscalyearId").delete(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, fiscalyearcontroller.delete_fiscalyear);

// General Setting Routes
systemrouter.route("/GetGeneralSetting").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, generalsettingcontroller.get_general_setting);
systemrouter.route("/GetGeneralSetting_landingpage").get(roleMiddleware, generalsettingcontroller.get_general_setting_for_landingpage);
systemrouter.route("/UpdateGeneralSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, generalsettingcontroller.update_general_setting);

// Social Media Routes
systemrouter.route("/GetSocialMedia").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, socialmediacontroller.get_social_media);
systemrouter.route("/UpdateSocialMedia").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, socialmediacontroller.update_social_media);

// Misc Setting Routes
systemrouter.route("/GetMiscSetting").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, miscsettingcontroller.get_misc_setting);
systemrouter.route("/UpdateMiscSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, miscsettingcontroller.update_misc_setting);

// Invoice Setting Routes
systemrouter.route("/GetInvoiceSetting").get(roleMiddleware, authmiddleware.authmiddleware, invoicesettingcontroller.get_invoice_setting);
systemrouter.route("/UpdateInvoiceSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, invoicesettingcontroller.update_invoice_setting);

// Referral Setting Routes
systemrouter.route("/GetReferralSetting").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, referralcontroller.get_referral_setting);
systemrouter.route("/UpdateReferralSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, referralcontroller.update_referral_setting);

// Payment Gateway Setting Routes
systemrouter.route("/GetPaymentGatewaySetting").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, paymentgatewaycontroller.get_payment_gateway_setting);
systemrouter.route("/UpdatePaymentGatewaySetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, paymentgatewaycontroller.update_payment_gateway_setting);

// AI Platform Settings & Usage Routes
systemrouter.route("/GetAiSetting").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, aisettingcontroller.get_ai_setting);
systemrouter.route("/UpdateAiSetting").put(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, aisettingcontroller.update_ai_setting);
systemrouter.route("/TestAiConnection").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, aisettingcontroller.test_ai_connection);
systemrouter.route("/GetAiUsageSummary").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, aisettingcontroller.get_ai_usage_summary);


// Audit Trail / System Activity Log Routes
systemrouter.route("/GetAuditLogs").get(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, auditlogcontroller.get_audit_logs);
systemrouter.route("/RecordAuditLog").post(roleMiddleware, authmiddleware.authmiddleware, requireAdmin, auditlogcontroller.record_audit_log);

module.exports = systemrouter;