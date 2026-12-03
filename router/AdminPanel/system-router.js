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
const auditlogcontroller = require("../../controllers/AdminPanel/System/auditlog-controller");
const contactuscontroller = require("../../controllers/AdminPanel/System/contactus-controller");
const subscribercontroller = require("../../controllers/AdminPanel/System/subscriber-controller");
const helpcentercontroller = require("../../controllers/AdminPanel/System/helpcenter-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");

// Contact Us Routes
systemrouter.route("/GetContactUs").get(roleMiddleware, authmiddleware.authmiddleware, contactuscontroller.get_contactus);
systemrouter.route("/AddContactUs").post(roleMiddleware, contactuscontroller.add_contactus);
systemrouter.route("/SendContactEmail").post(roleMiddleware, authmiddleware.authmiddleware, contactuscontroller.send_contact_email);



// Newsletter Subscriber Routes
systemrouter.route("/SubscribeNewsletter").post(roleMiddleware, subscribercontroller.subscribe_newsletter);
systemrouter.route("/GetSubscribers").get(roleMiddleware, authmiddleware.authmiddleware, subscribercontroller.get_subscribers);
systemrouter.route("/SendSubscriberEmail").post(roleMiddleware, authmiddleware.authmiddleware, subscribercontroller.send_subscriber_email);

// Help Center Routes
systemrouter.route("/GetHelpCenter").get(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.get_helpcenter);
systemrouter.route("/GetHelpCenterByOwner/:ownerId").get(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.get_owner_helpcenter);
systemrouter.route("/GetHelpCenterDetail/:helpCenterId").get(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.get_helpcenter_by_id);
systemrouter.route("/ResolveHelpCenter/:helpCenterId").put(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.resolve_helpcenter);
systemrouter.route("/AddHelpCenterByOwner/:ownerId").post(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.add_owner_helpcenter);
systemrouter.route("/AddHelpCenterMessage/:helpCenterId").post(roleMiddleware, authmiddleware.authmiddleware, helpcentercontroller.add_helpcenter_message);

// Currency Routes
systemrouter.route("/GetCurrencies").get(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.get_currency);
systemrouter.route("/GetCurrencies_statustrue").get(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.get_currency_with_statustrue);
systemrouter.route("/AddCurrency").post(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.addCurrency);
systemrouter.route("/EditCurrency/:currencyid").get(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.edit_currency);
systemrouter.route("/UpdateCurrency_status/:currencyid").put(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.updateCurrency_status);
systemrouter.route("/UpdateCurrency/:currencyid").put(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.updateCurrency);
systemrouter.route("/DeleteCurrency/:currencyid").delete(roleMiddleware, authmiddleware.authmiddleware, currencycontroller.deletecurrency);

// Tax Routes
systemrouter.route("/GetTaxes").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.get_taxes);
systemrouter.route("/GetActiveTaxes").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.get_active_taxes);
systemrouter.route("/AddTax").post(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.add_tax);
systemrouter.route("/EditTax/:taxId").get(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.edit_tax);
systemrouter.route("/UpdateTaxStatus/:taxId").put(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.update_tax_status);
systemrouter.route("/UpdateTax/:taxId").put(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.update_tax);
systemrouter.route("/DeleteTax/:taxId").delete(roleMiddleware, authmiddleware.authmiddleware, taxcontroller.delete_tax);

// Fiscal Year Routes
systemrouter.route("/CheckCurrentFiscalYear").get(roleMiddleware, fiscalyearcontroller.check_current_fiscalyear);
systemrouter.route("/GetFiscalYear").get(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.get_fiscalyear);
systemrouter.route("/AddFiscalYear").post(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.add_fiscalyear);
systemrouter.route("/EditFiscalYear/:fiscalyearId").get(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.edit_fiscalyear);
systemrouter.route("/UpdateFiscalYear/:fiscalyearId").put(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.update_fiscalyear);
systemrouter.route("/DeleteFiscalYear/:fiscalyearId").delete(roleMiddleware, authmiddleware.authmiddleware, fiscalyearcontroller.delete_fiscalyear);

// General Setting Routes
systemrouter.route("/GetGeneralSetting").get(roleMiddleware, authmiddleware.authmiddleware, generalsettingcontroller.get_general_setting);
systemrouter.route("/GetGeneralSetting_landingpage").get(roleMiddleware, generalsettingcontroller.get_general_setting_for_landingpage);
systemrouter.route("/UpdateGeneralSetting").put(roleMiddleware, authmiddleware.authmiddleware, generalsettingcontroller.update_general_setting);

// Social Media Routes
systemrouter.route("/GetSocialMedia").get(roleMiddleware, authmiddleware.authmiddleware, socialmediacontroller.get_social_media);
systemrouter.route("/UpdateSocialMedia").put(roleMiddleware, authmiddleware.authmiddleware, socialmediacontroller.update_social_media);

// Misc Setting Routes
systemrouter.route("/GetMiscSetting").get(roleMiddleware, authmiddleware.authmiddleware, miscsettingcontroller.get_misc_setting);
systemrouter.route("/UpdateMiscSetting").put(roleMiddleware, authmiddleware.authmiddleware, miscsettingcontroller.update_misc_setting);

// Invoice Setting Routes
systemrouter.route("/GetInvoiceSetting").get(roleMiddleware, authmiddleware.authmiddleware, invoicesettingcontroller.get_invoice_setting);
systemrouter.route("/UpdateInvoiceSetting").put(roleMiddleware, authmiddleware.authmiddleware, invoicesettingcontroller.update_invoice_setting);

// Referral Setting Routes
systemrouter.route("/GetReferralSetting").get(roleMiddleware, authmiddleware.authmiddleware, referralcontroller.get_referral_setting);
systemrouter.route("/UpdateReferralSetting").put(roleMiddleware, authmiddleware.authmiddleware, referralcontroller.update_referral_setting);

// Payment Gateway Setting Routes
systemrouter.route("/GetPaymentGatewaySetting").get(roleMiddleware, authmiddleware.authmiddleware, paymentgatewaycontroller.get_payment_gateway_setting);
systemrouter.route("/UpdatePaymentGatewaySetting").put(roleMiddleware, authmiddleware.authmiddleware, paymentgatewaycontroller.update_payment_gateway_setting);


// Audit Trail / System Activity Log Routes
systemrouter.route("/GetAuditLogs").get(roleMiddleware, authmiddleware.authmiddleware, auditlogcontroller.get_audit_logs);
systemrouter.route("/RecordAuditLog").post(roleMiddleware, authmiddleware.authmiddleware, auditlogcontroller.record_audit_log);

module.exports = systemrouter;