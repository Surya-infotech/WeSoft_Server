"use strict";

/**
 * Format plan duration into human-readable label, e.g. "1 Month", "1 Year".
 * @param {string} duration - 'month', 'year', 'week', 'day'
 * @param {number|string} durationValue - e.g. 1, 12, etc.
 * @returns {string}
 */
function formatPlanDuration(duration, durationValue = 1) {
  const val = parseInt(durationValue, 10) || 1;
  if (!duration) return `${val} Month${val > 1 ? "s" : ""}`;

  const unit = String(duration).trim().toLowerCase().replace(/s$/, "");
  const capitalized = unit.charAt(0).toUpperCase() + unit.slice(1);
  return `${val} ${capitalized}${val > 1 ? "s" : ""}`;
}

/**
 * Build a modern, responsive HTML email template for subscription confirmation.
 * @param {Object} details
 * @returns {string} HTML string
 */
function generateSubscriptionEmailHtml(details) {
  const {
    ownerName = "Valued Customer",
    customerEmail = "",
    planName = "Subscription Plan",
    duration = "1 Month",
    formattedTotalAmount = "$0.00",
    expiryDateFormatted = "—",
    purchaseDateFormatted = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    invoiceNumber = "—",
    paymentMethod = "Online",
    transactionId = "—",
    dashboardUrl = "",
    workspaceUrl = "",
    workspaceDisplay = "",
    supportEmail = "",
    softwareName = "SavoryOps",
    isProd = true,
  } = details;

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${softwareName} - Subscription Confirmed</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
      <!-- Top Brand Accent Bar -->
      <div style="height: 5px; background: linear-gradient(90deg, #2563eb, #3b82f6, #06b6d4);"></div>

      <div style="padding: 28px 28px 24px;">
        ${!isProd ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:18px;text-align:center;letter-spacing:0.5px;">SES SANDBOX TEST MODE</div>' : ''}

        <!-- Header: Logo / Brand & Subscription Badge -->
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 22px;">
          <tr>
            <td style="vertical-align: middle;">
              <h1 style="margin: 0; font-size: 22px; font-weight: 700; color: #1e40af; letter-spacing: -0.3px;">
                ${softwareName}
              </h1>
              <p style="margin: 2px 0 0; font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.8px;">
                Restaurant Management Platform
              </p>
            </td>
            <td style="text-align: right; vertical-align: middle;">
              <span style="display: inline-block; background-color: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; padding: 5px 12px; border-radius: 20px;">
                ✨ Subscription Active
              </span>
            </td>
          </tr>
        </table>

        <!-- Greeting & Context -->
        <h2 style="color: #0f172a; font-size: 17px; font-weight: 600; margin: 0 0 12px; line-height: 1.4;">
          Your Subscription is Confirmed!
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 12px;">
          Hi <b>${ownerName}</b>,
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
          Thank you for subscribing to <b>${softwareName}</b>. Your payment has been received and your plan has been successfully activated for your restaurant workspace.
        </p>

        <!-- Plan Summary Highlight Card -->
        <div style="background: linear-gradient(135deg, #f0fdf4 0%, #f8fafc 100%); border: 1px solid #bbf7d0; border-radius: 8px; padding: 20px; text-align: center; margin-bottom: 22px;">
          <p style="margin: 0 0 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #15803d;">
            Active Plan
          </p>
          <h3 style="margin: 0 0 8px; font-size: 22px; font-weight: 800; color: #0f172a;">
            ${planName}
          </h3>
          <p style="margin: 0 0 6px; font-size: 28px; font-weight: 800; color: #1e40af;">
            ${formattedTotalAmount}
          </p>
          <p style="margin: 0; font-size: 13px; color: #64748b;">
            Billing Cycle: <b>${duration}</b> &nbsp;|&nbsp; Status: <span style="display: inline-block; background-color: #dcfce7; color: #15803d; font-weight: 700; font-size: 11px; padding: 2px 8px; border-radius: 10px;">Active</span>
          </p>
        </div>

        <!-- Subscription Activity & Receipt Details Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Receipt &amp; Plan Details
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            ${customerEmail ? `
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 38%;">Account Email:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${customerEmail}</td>
            </tr>` : ""}
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Dedicated Workspace:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; font-size: 13px;">
                <a href="${workspaceUrl || dashboardUrl}" style="color: #2563eb; text-decoration: none;" target="_blank">${workspaceDisplay}</a>
              </td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Plan Name:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${planName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Amount Paid:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 700; color: #1e40af; font-size: 13px;">${formattedTotalAmount}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Billing Cycle:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${duration}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Purchase Date:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${purchaseDateFormatted}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Valid Until:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #15803d; font-size: 13px;">${expiryDateFormatted}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Payment Method:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${paymentMethod}</td>
            </tr>
            ${invoiceNumber && invoiceNumber !== "—" ? `
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Invoice Number:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${invoiceNumber}</td>
            </tr>` : ""}
            ${transactionId && transactionId !== "—" ? `
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Transaction ID:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${transactionId}</td>
            </tr>` : ""}
          </table>
        </div>

        <!-- Action Box: Launch Workspace -->
        <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; border-radius: 6px; padding: 16px 18px; margin-bottom: 22px;">
          <p style="margin: 0 0 8px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Ready to use your new features?</strong> Your plan privileges and restaurant limits have been automatically unlocked.
          </p>
          <p style="margin: 0 0 12px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Dedicated Workspace:</strong> <a href="${workspaceUrl || dashboardUrl}" style="color: #15803d; font-weight: 700; text-decoration: underline;" target="_blank">${workspaceDisplay}</a>
          </p>
          <a href="${workspaceUrl || dashboardUrl}" style="background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 5px; font-weight: 600; font-size: 13px; display: inline-block;" target="_blank">
            Open Restaurant Dashboard &rarr;
          </a>
        </div>

        <!-- Billing Best Practices & Tips Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0 0 8px; font-size: 12px; font-weight: 700; color: #334155; text-transform: uppercase; letter-spacing: 0.5px;">
            💡 Subscription &amp; Billing Notes
          </p>
          <ul style="margin: 0; padding-left: 18px; font-size: 12px; color: #475569; line-height: 1.6;">
            <li style="margin-bottom: 4px;">You can view and download invoices anytime from your workspace's billing settings.</li>
            <li style="margin-bottom: 4px;">All tables, order limits, and staff permissions for this plan are active immediately.</li>
            <li>Need to add more branches or custom POS integrations? Contact our support team.</li>
          </ul>
        </div>

        <!-- Footer -->
        <div style="border-top: 1px solid #e2e8f0; padding-top: 18px; font-size: 12px; color: #94a3b8; line-height: 1.6;">
          ${supportEmail ? `<p style="margin: 0 0 6px;">
            Questions about your subscription or billing? Contact our team at <a href="mailto:${supportEmail}" style="color: #2563eb; text-decoration: none;">${supportEmail}</a>.
          </p>` : ""}
          <p style="margin: 0;">
            Automated billing confirmation generated by <b>${softwareName}</b> Billing System.<br />
            &copy; ${new Date().getFullYear()} ${softwareName}. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Sends a subscription confirmation email to the owner's login email via AWS Lambda Function URL.
 * Designed to be non-blocking with safety timeouts so subscription activation is never interrupted.
 *
 * @param {Object} params
 * @param {string} params.ownerEmail - Owner's login email address
 * @param {string} [params.ownerName] - Owner's full name
 * @param {string} params.planName - Name of the purchased plan
 * @param {string} [params.duration] - Human-readable duration, e.g. "1 Month" or "1 Year"
 * @param {string} [params.expiryDate] - ISO or raw expiry date
 * @param {string} params.expiryDateFormatted - Formatted expiry date string
 * @param {string} [params.purchaseDateFormatted] - Formatted purchase date string
 * @param {number|string} params.totalAmount - Numeric total amount
 * @param {string} params.formattedTotalAmount - Total with currency symbol, e.g. "$49.00"
 * @param {string} [params.currencySymbol] - Currency symbol, e.g. "$"
 * @param {string} [params.invoiceNumber] - Invoice number
 * @param {string} [params.paymentMethod] - e.g. "Lemon Squeezy", "Cash"
 * @param {string} [params.transactionId] - Transaction or Order ID
 * @returns {Promise<{success: boolean, message?: string, error?: any}>}
 */
async function sendSubscriptionConfirmationEmail(params) {
  const lambdaUrl = process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL;

  if (!lambdaUrl) {
    console.warn("[subscription-email] SUBSCRIPTION_EMAIL_LAMBDA_URL is not defined in .env. Skipping email.");
    return { success: false, message: "Lambda URL not configured" };
  }

  const {
    ownerEmail,
    ownerName = "Restaurant Owner",
    planName = "Subscription Plan",
    duration = "1 Month",
    expiryDateFormatted = "—",
    purchaseDateFormatted = new Date().toLocaleDateString(),
    totalAmount = 0,
    formattedTotalAmount = `$${totalAmount}`,
    currencySymbol = "$",
    invoiceNumber = "",
    paymentMethod = "Online",
    transactionId = "",
  } = params;

  if (!ownerEmail || !ownerEmail.includes("@")) {
    console.warn("[subscription-email] No valid owner login email provided. Skipping email.", { ownerEmail });
    return { success: false, message: "Invalid recipient email" };
  }

  const isProd = process.env.IS_PRODUCTION === "true";
  const prodSender = process.env.PRODUCTION_SENDER;
  const sandSender = process.env.SANDBOX_SENDER;
  const senderEmail = isProd ? prodSender : sandSender;

  const subdomain = params.subdomain || "";
  const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
  const workspaceDisplay = subdomain && domainName ? `${subdomain}.${domainName}` : (domainName || subdomain || "");
  const workspaceUrl = params.workspaceUrl || (workspaceDisplay ? `https://${workspaceDisplay}` : "");

  const subject = `Your SavoryOps Subscription Confirmation - ${planName}`;
  const html = generateSubscriptionEmailHtml({
    ownerName,
    customerEmail: ownerEmail,
    planName,
    duration,
    formattedTotalAmount,
    expiryDateFormatted,
    purchaseDateFormatted,
    invoiceNumber,
    paymentMethod,
    transactionId,
    subdomain,
    workspaceDisplay,
    workspaceUrl,
    dashboardUrl: workspaceUrl,
    supportEmail: senderEmail || "",
    softwareName: "SavoryOps",
    isProd,
  });

  const plainText = `Hello ${ownerName},

Thank you for subscribing to SavoryOps!

Subscription Details:
- Plan Name: ${planName}
- Duration: ${duration}
- Expiry Date: ${expiryDateFormatted}
- Total Amount Paid: ${formattedTotalAmount}
- Purchase Date: ${purchaseDateFormatted}
- Payment Method: ${paymentMethod}
${invoiceNumber ? `- Invoice Number: ${invoiceNumber}\n` : ""}${transactionId ? `- Transaction ID: ${transactionId}\n` : ""}- Account Email: ${ownerEmail}
- Workspace: ${workspaceDisplay} (${workspaceUrl})

============================================================
ACCESS YOUR RESTAURANT WORKSPACE:
Sign in to start using all features included in your plan:
${workspaceUrl}
============================================================

Subscription Notes:
1. You can access and download all past invoices from your workspace billing settings.
2. Feature limits and staff permissions are unlocked immediately.
3. Keep your account login credentials secure.

${senderEmail ? `Questions or billing inquiries? Contact support at: ${senderEmail}\n\n` : ""}Automated billing confirmation sent by SavoryOps.
(c) ${new Date().getFullYear()} SavoryOps. All rights reserved.
`;

  // Payload containing keys matching user's Lambda handler and rich structured data
  const payload = {
    softwareName: "SavoryOps",
    customerEmail: ownerEmail,
    customerName: ownerName,
    planName: planName,
    amount: formattedTotalAmount,
    billingCycle: duration,
    expiryDate: expiryDateFormatted,
    to: ownerEmail,
    ownerEmail,
    ownerName,
    subject,
    html,
    text: plainText,
    duration,
    expiryDateFormatted,
    purchaseDateFormatted,
    totalAmount,
    formattedTotalAmount,
    currencySymbol,
    invoiceNumber,
    paymentMethod,
    transactionId,
    subdomain,
    domainName,
    workspaceUrl,
    isProduction: isProd,
    senderEmail,
    productionSender: prodSender,
    sandboxSender: sandSender,
  };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

    const response = await fetch(lambdaUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const responseText = await response.text();
    let responseData = null;
    try {
      responseData = JSON.parse(responseText);
    } catch {
      responseData = { raw: responseText };
    }

    if (!response.ok) {
      console.error(`[subscription-email] Lambda returned status ${response.status}:`, responseData);
      return {
        success: false,
        status: response.status,
        error: responseData,
      };
    }

    return { success: true, data: responseData };
  } catch (error) {
    if (error.name === "AbortError") {
      console.error("[subscription-email] Request to Lambda timed out after 10 seconds.");
    } else {
      console.error("[subscription-email] Error invoking Lambda Function URL:", error.message || error);
    }
    return { success: false, error: error.message || error };
  }
}

module.exports = {
  formatPlanDuration,
  sendSubscriptionConfirmationEmail,
};