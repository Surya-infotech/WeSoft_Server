"use strict";

const Customer = require("../models/UserType/customer-model");
const CustomerOrderSchema = require("../models/Customer/Order/order-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { formatCurrencyAmount } = require("./signupEmailService");
const { formatPlanDuration } = require("./subscriptionEmailService");

/**
 * Normalize branch/currency position values into standard formatCurrencyAmount positions.
 */
function normalizeCurrencyPosition(rawPosition) {
    if (!rawPosition) return "left";
    const normalized = String(rawPosition).trim().toLowerCase().replace(/_/g, "-");
    if (normalized === "before") return "left";
    if (normalized === "after") return "right";
    if (normalized === "leftspace" || normalized === "left space") return "left-space";
    if (normalized === "rightspace" || normalized === "right space") return "right-space";
    return normalized;
}

/**
 * Format order total using totalprice and the order document's currency configuration.
 */
function formatOrderAmount(order) {
    const rawAmount = Number(order?.totalprice) || 0;
    const currencyConfig = {
        currencysymbol: order?.currencysymbol || "$",
        currencyposition: normalizeCurrencyPosition(order?.currencyposition),
        decimal: order?.decimal !== undefined && order?.decimal !== null ? Number(order.decimal) : 2,
        thousandseparator: order?.thousandseparator || ",",
        decimalseparator: order?.decimalseparator || ".",
    };
    return formatCurrencyAmount(rawAmount, currencyConfig);
}

/**
 * Retrieve WhatsApp Cloud API configuration from environment variables.
 * Uses strictly the designated WA_ variables:
 * - WA_PHONE_NUMBER_ID
 * - WA_MESSAGING_ACCOUNT_ID
 * - WA_ACCESS_TOKEN
 * - WA_API_VERSION
 */
function getWhatsAppConfig() {
    const phoneNumberId = (process.env.WA_PHONE_NUMBER_ID || "").trim();
    const messagingAccountId = (process.env.WA_MESSAGING_ACCOUNT_ID || "").trim();
    const accessToken = (process.env.WA_ACCESS_TOKEN || "").trim();
    const apiVersion = (process.env.WA_API_VERSION || "").trim();

    return {
        phoneNumberId,
        messagingAccountId,
        accessToken,
        apiVersion,
    };
}

/**
 * Sanitize a phone number into international digits-only format required by Meta Cloud API
 * (e.g., "+91 76219 08664" -> "917621908664").
 */
function sanitizePhoneNumber(phone) {
    if (!phone) return "";
    const cleanStr = String(phone).trim();
    const digitsOnly = cleanStr.replace(/\D/g, "");
    return digitsOnly;
}

/**
 * Attempt to resolve customer record and registered phone number from CustomerDB if not already provided.
 */
async function resolveCustomerPhone({ customer, order, customerDb }) {
    if (customer?.phone && typeof customer.phone === "string" && customer.phone.trim()) {
        return {
            phone: customer.phone.trim(),
            name: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || customer.name || "Valued Customer",
        };
    }

    if (order?.phone && typeof order.phone === "string" && order.phone.trim()) {
        return {
            phone: order.phone.trim(),
            name: order.customername || "Valued Customer",
        };
    }

    const customerId = Number(order?.customerid);
    if (!Number.isFinite(customerId) || customerId <= 0) {
        return { phone: "", name: order?.customername || "Valued Customer" };
    }

    try {
        let db = customerDb;
        if (!db) {
            await connectCustomerDB();
            db = getCustomerDBConnection();
        }
        if (db) {
            const CustomerModel = Customer(db);
            const query = CustomerModel.findOne({ customerid: customerId });
            const foundCustomer = typeof query?.lean === "function" ? await query.lean() : await query;
            if (foundCustomer?.phone) {
                const fullName = `${foundCustomer.customerfirstname || ""} ${foundCustomer.customerlastname || ""}`.trim();
                return {
                    phone: foundCustomer.phone.trim(),
                    name: fullName || order?.customername || "Valued Customer",
                };
            }
        }
    } catch (err) {
        console.warn("[WhatsApp] Could not resolve customer phone from DB:", err.message || err);
    }

    return {
        phone: "",
        name: order?.customername || "Valued Customer",
    };
}

/**
 * Resolve the order details website URL for the customer.
 * Follows the project routing:
 *   https://{subdomain}.{WEBSITE_DOMAIN_NAME}/orderdetails/{orderId}
 */
async function resolveOrderDetailsUrl({
    order,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const websiteDomain = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/\.$/, "");

    // 1. Resolve subdomain
    let subdomain = "";
    if (order?.subdomain) {
        subdomain = String(order.subdomain).trim().toLowerCase();
    } else if (ownerDbConnection && order?.businessid != null) {
        try {
            const BusinessModel = ownerDbConnection.models?.Business || ownerDbConnection.model("Business", BusinessSchema);
            const business = await BusinessModel.findOne({ businessid: Number(order.businessid) }).select("subdomain").lean();
            if (business?.subdomain) {
                subdomain = String(business.subdomain).trim().toLowerCase();
            }
        } catch (err) {
            console.warn("[WhatsApp] Could not resolve business subdomain for URL:", err.message || err);
        }
    }
    if (!subdomain && owner?.subdomain) {
        subdomain = String(owner.subdomain).trim().toLowerCase();
    }

    // 2. Resolve customerOrderId
    let customerOrderId = customerOrder?._id ? String(customerOrder._id) : "";
    if (!customerOrderId && order?.orderno != null) {
        try {
            let db = customerDb;
            if (!db) {
                await connectCustomerDB();
                db = getCustomerDBConnection();
            }
            if (db) {
                const CustomerOrderModel = db.models?.CustomerOrder || db.model("CustomerOrder", CustomerOrderSchema);
                const query = {
                    orderno: Number(order.orderno),
                    ...(order.ownerid != null ? { ownerid: Number(order.ownerid) } : {}),
                    ...(order.branchid != null ? { branchid: Number(order.branchid) } : {}),
                };
                if (order.customerid != null && Number(order.customerid) > 0) {
                    query.customerid = Number(order.customerid);
                }
                const queryObj = CustomerOrderModel.findOne(query);
                let matched = null;
                if (typeof queryObj?.select === "function") {
                    const sel = queryObj.select("_id");
                    matched = typeof sel?.lean === "function" ? await sel.lean() : await sel;
                } else if (typeof queryObj?.lean === "function") {
                    matched = await queryObj.lean();
                } else {
                    matched = await queryObj;
                }
                if (matched?._id) {
                    customerOrderId = String(matched._id);
                }
            }
        } catch (err) {
            console.warn("[WhatsApp] Could not resolve customerOrderId from CustomerDB:", err.message || err);
        }
    }

    // Fallback: order._id or order.orderno
    if (!customerOrderId) {
        if (order?._id) {
            customerOrderId = String(order._id);
        } else if (order?.orderno != null) {
            customerOrderId = String(order.orderno);
        }
    }

    const path = customerOrderId ? `/orderdetails/${customerOrderId}` : "/orders";
    const fullUrl = websiteDomain
        ? (subdomain ? `https://${subdomain}.${websiteDomain}${path}` : `https://${websiteDomain}${path}`)
        : "";

    return {
        subdomain,
        customerOrderId,
        path,
        url: fullUrl,
    };
}

/**
 * Dispatch a message using the official Meta WhatsApp Cloud API.
 * Supports interactive CTA URL buttons, template-based messages, and freeform text messages.
 */
async function sendWhatsAppMessage({
    to,
    messageText,
    actionUrl = "",
    actionTitle = "View Details",
    templateName = "",
    templateParams = [],
    languageCode = "en_US",
    fetchFn = global.fetch,
}) {
    const config = getWhatsAppConfig();

    if (!config.phoneNumberId || !config.accessToken || !config.apiVersion) {
        console.warn("[WhatsApp] Missing WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN, or WA_API_VERSION. WhatsApp message skipped.");
        return { skipped: true, reason: "missing_credentials" };
    }

    const cleanTo = sanitizePhoneNumber(to);
    if (!cleanTo) {
        console.warn("[WhatsApp] Invalid recipient phone number. WhatsApp message skipped.");
        return { skipped: true, reason: "invalid_recipient_number" };
    }

    const url = `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`;
    const headers = {
        "Authorization": `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
    };

    const executePost = async (bodyPayload) => {
        const response = await fetchFn(url, {
            method: "POST",
            headers,
            body: JSON.stringify(bodyPayload),
        });
        const data = await response.json().catch(() => ({}));
        return { response, data };
    };

    try {
        if (templateName) {
            const templatePayload = {
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: cleanTo,
                type: "template",
                template: {
                    name: templateName,
                    language: { code: languageCode },
                    ...(templateParams && templateParams.length > 0
                        ? {
                            components: [
                                {
                                    type: "body",
                                    parameters: templateParams.map((param) => ({
                                        type: "text",
                                        text: String(param),
                                    })),
                                },
                            ],
                        }
                        : {}),
                },
            };
            const { response, data } = await executePost(templatePayload);
            if (!response.ok) {
                console.error(`[WhatsApp] Meta API error (${response.status}):`, JSON.stringify(data));
                return {
                    success: false,
                    status: response.status,
                    error: data?.error?.message || "Meta API error",
                    data,
                };
            }
            return {
                success: true,
                messageId: data?.messages?.[0]?.id,
                to: cleanTo,
            };
        }

        // If actionUrl is provided, attempt to send interactive CTA URL button
        if (actionUrl) {
            const buttonTitle = String(actionTitle || "View Details").trim().slice(0, 20);
            const interactivePayload = {
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: cleanTo,
                type: "interactive",
                interactive: {
                    type: "cta_url",
                    body: {
                        text: messageText,
                    },
                    action: {
                        name: "cta_url",
                        parameters: {
                            display_text: buttonTitle,
                            url: actionUrl,
                        },
                    },
                },
            };

            const { response, data } = await executePost(interactivePayload);
            if (response.ok) {
                return {
                    success: true,
                    messageId: data?.messages?.[0]?.id,
                    to: cleanTo,
                    interactive: true,
                };
            }

            console.warn(`[WhatsApp] Interactive CTA button failed (${response.status}): ${data?.error?.message || "Falling back to text message"}`);
        }

        // Standard text message (or fallback if interactive CTA failed)
        const textBody = actionUrl
            ? `${messageText}\n\n🔗 *View Details:* ${actionUrl}`
            : messageText;

        const textPayload = {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: cleanTo,
            type: "text",
            text: {
                preview_url: false,
                body: textBody,
            },
        };

        const { response, data } = await executePost(textPayload);
        if (!response.ok) {
            console.error(`[WhatsApp] Meta API error (${response.status}):`, JSON.stringify(data));
            return {
                success: false,
                status: response.status,
                error: data?.error?.message || "Meta API error",
                data,
            };
        }

        return {
            success: true,
            messageId: data?.messages?.[0]?.id,
            to: cleanTo,
            fallbackText: Boolean(actionUrl),
        };
    } catch (err) {
        console.error("[WhatsApp] Network error sending WhatsApp message:", err.message || err);
        return { success: false, error: err.message || String(err) };
    }
}

/**
 * Send WhatsApp notification to customer when their order is marked Completed.
 * Includes interactive "View Details" button to open business website order details page.
 */
async function notifyCustomerOnWhatsAppOrderCompleted({
    order,
    customer = null,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    fetchFn = global.fetch,
}) {
    if (!order) return { skipped: true, reason: "missing_order" };

    const { phone: rawCustomerPhone, name: customerName } = await resolveCustomerPhone({
        customer,
        order,
        customerDb,
    });

    const targetPhone = sanitizePhoneNumber(rawCustomerPhone);
    if (!targetPhone) {
        console.warn(`[WhatsApp] No registered phone number found for order #${order.orderno} (customerid: ${order.customerid}). WhatsApp notification skipped.`);
        return { skipped: true, reason: "no_phone_number" };
    }

    const orderNo = order.orderno != null ? String(order.orderno) : "N/A";
    const businessName = order.businessname || "SavoryOps";
    const formattedTotal = formatOrderAmount(order);

    const { url: orderDetailsUrl } = await resolveOrderDetailsUrl({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
    });

    const messageText = [
        `Dear *${customerName}*,`,
        "",
        `🎉 *Your order is completed!*`,
        "",
        `We are pleased to inform you that your order has been prepared and completed.`,
        "",
        `📋 *Order Details:*`,
        `• *Order ID:* #${orderNo}`,
        `• *Restaurant:* ${businessName}`,
        `• *Total Bill:* ${formattedTotal}`,
        "",
        `Thank you for choosing *${businessName}*. We look forward to serving you again! ✨`,
        "",
        `Warm regards,`,
        `*${businessName}*`,
    ].join("\n");

    return await sendWhatsAppMessage({
        to: targetPhone,
        messageText,
        actionUrl: orderDetailsUrl,
        actionTitle: "View Details",
        fetchFn,
    });
}

/**
 * Send WhatsApp notification to customer when their delivery order is marked Delivered.
 * Includes interactive "View Details" button to open business website order details page.
 */
async function notifyCustomerOnWhatsAppOrderDelivered({
    order,
    customer = null,
    customerOrder = null,
    driverName = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    fetchFn = global.fetch,
}) {
    if (!order) return { skipped: true, reason: "missing_order" };

    const { phone: rawCustomerPhone, name: customerName } = await resolveCustomerPhone({
        customer,
        order,
        customerDb,
    });

    const targetPhone = sanitizePhoneNumber(rawCustomerPhone);
    if (!targetPhone) {
        console.warn(`[WhatsApp] No registered phone number found for order #${order.orderno} (customerid: ${order.customerid}). WhatsApp notification skipped.`);
        return { skipped: true, reason: "no_phone_number" };
    }

    const orderNo = order.orderno != null ? String(order.orderno) : "N/A";
    const businessName = order.businessname || "SavoryOps";
    const formattedTotal = formatOrderAmount(order);
    const driverDetail = driverName ? `\n• *Delivered By:* ${driverName}` : "";

    const { url: orderDetailsUrl } = await resolveOrderDetailsUrl({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
    });

    const messageText = [
        `Dear *${customerName}*,`,
        "",
        `🛵 *Your order has been delivered!*`,
        "",
        `Your food order from *${businessName}* has arrived and been delivered successfully.`,
        "",
        `📋 *Delivery Summary:*`,
        `• *Order ID:* #${orderNo}`,
        `• *Restaurant:* ${businessName}${driverDetail}`,
        `• *Total Bill:* ${formattedTotal}`,
        "",
        `Enjoy your meal! Thank you for dining with *${businessName}*. Bon appétit! 🍽️✨`,
        "",
        `Warm regards,`,
        `*${businessName}*`,
    ].join("\n");

    return await sendWhatsAppMessage({
        to: targetPhone,
        messageText,
        actionUrl: orderDetailsUrl,
        actionTitle: "View Details",
        fetchFn,
    });
}

/**
 * Send WhatsApp notification to customer when their order is cancelled.
 * Includes interactive "View Details" button to open business website order details page.
 */
async function notifyCustomerOnWhatsAppOrderCancelled({
    order,
    customer = null,
    customerOrder = null,
    cancelScope = "order",
    cancelledItem = null,
    allKotsCancelled = false,
    cancelReason = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    fetchFn = global.fetch,
} = {}) {
    if (!order) return { skipped: true, reason: "missing_order" };

    const { phone: rawCustomerPhone, name: customerName } = await resolveCustomerPhone({
        customer,
        order,
        customerDb,
    });

    const targetPhone = sanitizePhoneNumber(rawCustomerPhone);
    if (!targetPhone) {
        console.warn(`[WhatsApp] No registered phone number found for order #${order.orderno} (customerid: ${order.customerid}). WhatsApp cancellation notification skipped.`);
        return { skipped: true, reason: "no_phone_number" };
    }

    const orderNo = order.orderno != null ? String(order.orderno) : "N/A";
    const businessName = order.businessname || "SavoryOps";
    const formattedTotal = formatOrderAmount(order);
    const trimmedReason = String(cancelReason || order.cancelreason || "").trim();
    const reasonBullet = trimmedReason ? `\n• *Reason:* ${trimmedReason}` : "";

    const { url: orderDetailsUrl } = await resolveOrderDetailsUrl({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
    });

    let headerLine = "⚠️ *Your order has been cancelled.*";
    let summaryLine = `We regret to inform you that your order from *${businessName}* has been cancelled.`;

    if (cancelScope === "item" && cancelledItem?.itemname && !allKotsCancelled) {
        headerLine = "⚠️ *Item Cancelled from your order*";
        summaryLine = `An item (*${cancelledItem.itemname}*) in your order from *${businessName}* has been cancelled.`;
    } else if (cancelScope === "kot" && !allKotsCancelled) {
        headerLine = "⚠️ *Items Cancelled from your order*";
        summaryLine = `Items in your order from *${businessName}* have been cancelled.`;
    }

    const messageText = [
        `Dear *${customerName}*,`,
        "",
        headerLine,
        "",
        summaryLine,
        "",
        `📋 *Order Details:*`,
        `• *Order ID:* #${orderNo}`,
        `• *Restaurant:* ${businessName}`,
        `• *Total Bill:* ${formattedTotal}`,
        `• *Status:* Cancelled${reasonBullet}`,
        "",
        `If you have any questions or require assistance, please contact *${businessName}* directly.`,
        "",
        `Warm regards,`,
        `*${businessName}*`,
    ].join("\n");

    return await sendWhatsAppMessage({
        to: targetPhone,
        messageText,
        actionUrl: orderDetailsUrl,
        actionTitle: "View Details",
        fetchFn,
    });
}

/**
 * Send WhatsApp notification to an Owner when they successfully purchase a subscription.
 * Sends a clean, standard text notification without view details / action buttons.
 */
async function notifyOwnerOnWhatsAppSubscriptionPurchased({
    owner,
    plan = null,
    subscriptionHistory = null,
    totalAmount = 0,
    formattedTotalAmount = "",
    currencySymbol = "$",
    duration = "",
    expiryDateFormatted = "",
    invoiceNumber = "",
    paymentMethod = "",
    fetchFn = global.fetch,
} = {}) {
    if (!owner) return { skipped: true, reason: "missing_owner" };

    const rawOwnerPhone = owner.phone || owner.ownerphone || owner.phoneno || "";
    const targetPhone = sanitizePhoneNumber(rawOwnerPhone);
    if (!targetPhone) {
        console.warn(`[WhatsApp] No phone number found for owner (ownerid: ${owner.ownerid}). WhatsApp subscription notification skipped.`);
        return { skipped: true, reason: "no_phone_number" };
    }

    const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ")
        || owner.name
        || "Restaurant Owner";

    const resolvedPlanName = plan?.planname || subscriptionHistory?.planname || "Subscription Plan";
    const resolvedDuration = duration || formatPlanDuration(plan?.duration, plan?.durationvalue);
    const resolvedAmount = formattedTotalAmount
        || `${currencySymbol || "$"}${Number(totalAmount != null ? totalAmount : subscriptionHistory?.totalamount || 0).toFixed(2)}`;
    const resolvedInvoiceNo = invoiceNumber || subscriptionHistory?.invoicenumber || "N/A";
    const resolvedPaymentMethod = paymentMethod || subscriptionHistory?.paymentmethod || "Online";
    const resolvedExpiry = expiryDateFormatted || subscriptionHistory?.expiredAt || "N/A";

    const messageText = [
        `Dear *${ownerFullName}*,`,
        "",
        `🎉 *Subscription Activated Successfully!*`,
        "",
        `Thank you for subscribing to *SavoryOps*. Your restaurant workspace is now active and ready with all plan features.`,
        "",
        `📋 *Subscription Details:*`,
        `• *Plan:* ${resolvedPlanName}`,
        `• *Billing Cycle:* ${resolvedDuration}`,
        `• *Amount Paid:* ${resolvedAmount}`,
        `• *Invoice No:* #${resolvedInvoiceNo}`,
        `• *Payment Method:* ${resolvedPaymentMethod}`,
        `• *Valid Until:* ${resolvedExpiry}`,
        "",
        `You can manage your restaurant operations, branches, and subscription anytime in your workspace.`,
        "",
        `Warm regards,`,
        `*SavoryOps Team*`,
    ].join("\n");

    return await sendWhatsAppMessage({
        to: targetPhone,
        messageText,
        fetchFn,
    });
}

/**
 * Send WhatsApp notification to an Owner when their subscription is cancelled.
 * Sends a clean, standard text notification without view details / action buttons.
 */
async function notifyOwnerOnWhatsAppSubscriptionCancelled({
    owner,
    subscriptionHistory = null,
    planName = "",
    invoiceNumber = "",
    cancellationDateFormatted = "",
    fetchFn = global.fetch,
} = {}) {
    if (!owner) return { skipped: true, reason: "missing_owner" };

    const rawOwnerPhone = owner.phone || owner.ownerphone || owner.phoneno || "";
    const targetPhone = sanitizePhoneNumber(rawOwnerPhone);
    if (!targetPhone) {
        console.warn(`[WhatsApp] No phone number found for owner (ownerid: ${owner.ownerid}). WhatsApp subscription cancellation notification skipped.`);
        return { skipped: true, reason: "no_phone_number" };
    }

    const ownerFullName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ")
        || owner.name
        || "Restaurant Owner";

    const resolvedPlanName = planName || subscriptionHistory?.planname || "Subscription Plan";
    const resolvedInvoiceNo = invoiceNumber || subscriptionHistory?.invoicenumber || "N/A";
    const resolvedCancelDate = cancellationDateFormatted || new Date().toLocaleDateString("en-GB");

    const messageText = [
        `Dear *${ownerFullName}*,`,
        "",
        `⚠️ *Subscription Cancelled*`,
        "",
        `Your subscription for *${resolvedPlanName}* has been successfully cancelled.`,
        "",
        `📋 *Cancellation Details:*`,
        `• *Plan:* ${resolvedPlanName}`,
        `• *Cancelled On:* ${resolvedCancelDate}`,
        `• *Invoice No:* #${resolvedInvoiceNo}`,
        `• *Status:* Cancelled`,
        "",
        `If you wish to restore full access or explore new plans, you can renew or upgrade your subscription anytime from your workspace.`,
        "",
        `Warm regards,`,
        `*SavoryOps Team*`,
    ].join("\n");

    return await sendWhatsAppMessage({
        to: targetPhone,
        messageText,
        fetchFn,
    });
}

/**
 * Send WhatsApp Gift Card voucher notification to a customer when purchased.
 */
async function notifyCustomerOnWhatsAppGiftCardVoucher({
    to,
    customerName = "Guest",
    businessName = "SavoryOps",
    amountLabel = "",
    cardCodeDisplay = "",
    actionUrl = "",
    fetchFn = global.fetch,
} = {}) {
    const cleanPhone = sanitizePhoneNumber(to);
    if (!cleanPhone) return { skipped: true, reason: "no_phone_number" };

    const lines = [
        `Hello *${customerName || "Guest"}*,`,
        "",
        `🎁 *Your Gift Card from ${businessName} is ready!*`,
        amountLabel ? `Amount: *${amountLabel}*` : "",
        cardCodeDisplay ? `Card Code: \`${cardCodeDisplay}\`` : "",
    ].filter(Boolean);

    return await sendWhatsAppMessage({
        to: cleanPhone,
        messageText: lines.join("\n"),
        actionUrl: actionUrl || "",
        actionTitle: "View Gift Card",
        fetchFn,
    });
}

module.exports = {
    notifyCustomerOnWhatsAppOrderCompleted,
    notifyCustomerOnWhatsAppOrderDelivered,
    notifyCustomerOnWhatsAppOrderCancelled,
    notifyOwnerOnWhatsAppSubscriptionPurchased,
    notifyOwnerOnWhatsAppSubscriptionCancelled,
    notifyCustomerOnWhatsAppGiftCardVoucher,
};