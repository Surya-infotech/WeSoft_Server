"use strict";

/**
 * Format date-time for user-friendly display in email notifications.
 * @param {Date|string|number} [dateInput]
 * @returns {string}
 */
function formatLoginDateTime(dateInput) {
    try {
        const date = dateInput ? new Date(dateInput) : new Date();
        return date.toLocaleString("en-US", {
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            timeZoneName: "short",
        });
    } catch {
        return new Date().toUTCString();
    }
}

/**
 * Dispatch owner login security notification email via the dedicated Login Lambda.
 * @param {Object} params
 * @param {string} params.ownerEmail - Email address of the restaurant owner
 * @param {string} [params.ownerName] - Full name of the owner
 * @param {string} [params.loginTime] - Formatted login time string or Date
 * @param {string} [params.ipAddress] - IP address of the client
 * @param {string} [params.browserDetails] - Browser/User-Agent string
 * @param {string} [params.device] - Device type (Desktop, Mobile, etc.)
 * @param {string} [params.location] - Location string if available
 * @param {string} [params.subdomain] - Subdomain of the tenant
 * @returns {Promise<{success: boolean, message?: string, error?: any}>}
 */
async function sendOwnerLoginNotificationEmail(params) {
    const lambdaUrl = process.env.LOGIN_EMAIL_LAMBDA_URL || process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL;

    if (!lambdaUrl) {
        console.warn("[login-email] Neither LOGIN_EMAIL_LAMBDA_URL nor SUBSCRIPTION_EMAIL_LAMBDA_URL is defined in .env. Skipping email.");
        return { success: false, message: "Lambda URL not configured" };
    }

    const {
        ownerEmail,
        ownerName = "Restaurant Owner",
        loginTime = formatLoginDateTime(),
        ipAddress = "Unknown",
        browserDetails = "Unknown",
        device = "Unknown",
        location = "Unknown",
        subdomain = "",
    } = params || {};

    if (!ownerEmail || !ownerEmail.includes("@")) {
        console.warn("[login-email] No valid owner login email provided. Skipping email.", { ownerEmail });
        return { success: false, message: "Invalid recipient email" };
    }

    const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
    const websiteDomain = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/\.$/, "");
    const workspaceHost = subdomain && domainName ? `${subdomain}.${domainName}` : (subdomain || domainName);
    const resetPasswordUrl = process.env.RESET_PASSWORD_URL || (websiteDomain ? `https://website.${websiteDomain}/signin` : "");

    const plainText = `Hello ${ownerName},

Your SavoryOps owner account was recently logged into.

Login Details:
- Date & Time: ${loginTime}
- IP Address: ${ipAddress}
- Device: ${device}
- Browser: ${browserDetails}
${location && location !== "Unknown" ? `- Location: ${location}\n` : ""}- Account: ${ownerEmail}
${workspaceHost ? `- Workspace: ${workspaceHost}\n` : ""}

Was this you? If you just logged in, you can safely ignore this email.${resetPasswordUrl ? `\nIf you did not authorize this login, please reset your password immediately: ${resetPasswordUrl}` : ""}

Best regards,
The SavoryOps Security Team
`;

    const isProduction = process.env.IS_PRODUCTION === "true";
    const prodSender = process.env.PRODUCTION_SENDER;
    const sandSender = process.env.SANDBOX_SENDER;
    const senderEmail = isProduction ? prodSender : sandSender;

    // Payload formatted specifically for the separate owner login Lambda
    const payload = {
        softwareName: "SavoryOps",
        customerEmail: ownerEmail,
        customerName: ownerName,
        loginTime,
        ipAddress,
        browserDetails,
        device,
        location,
        subdomain,
        domainName,
        websiteDomain,
        ...(resetPasswordUrl ? { resetPasswordUrl } : {}),
        text: plainText,
        isProduction,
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
            console.error(`[login-email] Lambda returned status ${response.status}:`, responseData);
            return {
                success: false,
                status: response.status,
                error: responseData,
            };
        }

        return { success: true, data: responseData };
    } catch (error) {
        if (error.name === "AbortError") {
            console.error("[login-email] Request to Lambda timed out after 10 seconds.");
        } else {
            console.error("[login-email] Error invoking Lambda Function URL:", error.message || error);
        }
        return { success: false, error: error.message || error };
    }
}

/**
 * Build HTML email template for Super Admin login security notification.
 * @param {Object} details
 * @returns {string} HTML string
 */
function generateAdminLoginEmailHtml(details) {
    const {
        adminName = "Super Admin",
        adminEmail = "",
        loginTime = new Date().toUTCString(),
        ipAddress = "Unknown",
        browserDetails = "Unknown",
        device = "Desktop",
        location = "Unknown",
        isProd = false,
    } = details;

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SavoryOps - Super Admin Security Alert</title>
  </head>
  <body style="font-family: Arial, sans-serif; background-color: #f7fafc; padding: 20px; color: #2d3748; margin: 0;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; padding: 24px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
      ${!isProd ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:14px;text-align:center;">SES SANDBOX TEST MODE</div>' : ''}
      <h2 style="color: #2b6cb0; margin-top: 0; margin-bottom: 8px;">SavoryOps - Super Admin Login Alert 🛡️</h2>
      <p style="font-size: 15px; line-height: 1.5; margin: 12px 0;">Hi <b>${adminName}</b>,</p>
      <p style="font-size: 14px; line-height: 1.6; color: #4a5568; margin: 0 0 16px;">
        Your <b>SavoryOps Super Admin</b> account was recently logged into. Because this account holds elevated administrative privileges across the platform, we notify you for every sign-in.
      </p>

      <div style="background: #ebf8ff; border-left: 4px solid #3182ce; padding: 12px 14px; border-radius: 4px; margin: 16px 0;">
        <p style="margin: 0; font-size: 13px; color: #2b6cb0; line-height: 1.5;">
          <strong>Security Check:</strong> Review the session details below to confirm this activity was authorized by you.
        </p>
      </div>

      <h3 style="color: #2b6cb0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; margin: 20px 0 8px; border-bottom: 2px solid #edf2f7; padding-bottom: 6px;">Login Session Details</h3>
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Role:</td>
          <td style="padding: 9px 0; text-align: right; font-weight: bold; color: #2b6cb0; font-size: 13px;">Super Admin</td>
        </tr>
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Admin Account:</td>
          <td style="padding: 9px 0; text-align: right; font-weight: bold; color: #2d3748; font-size: 13px;">${adminEmail}</td>
        </tr>
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Date &amp; Time:</td>
          <td style="padding: 9px 0; text-align: right; font-weight: bold; color: #2d3748; font-size: 13px;">${loginTime}</td>
        </tr>
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">IP Address:</td>
          <td style="padding: 9px 0; text-align: right; font-weight: bold; color: #2d3748; font-size: 13px;">${ipAddress}</td>
        </tr>
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Device:</td>
          <td style="padding: 9px 0; text-align: right; color: #4a5568; font-size: 13px;">${device}</td>
        </tr>
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Browser / Client:</td>
          <td style="padding: 9px 0; text-align: right; color: #4a5568; font-size: 13px; max-width: 240px; word-break: break-word;">${browserDetails}</td>
        </tr>
        ${location && location !== "Unknown" ? `
        <tr style="border-bottom: 1px solid #edf2f7;">
          <td style="padding: 9px 0; color: #718096; font-size: 13px;">Location:</td>
          <td style="padding: 9px 0; text-align: right; color: #4a5568; font-size: 13px;">${location}</td>
        </tr>
        ` : ""}
      </table>

      <div style="background: #fffaf0; border-left: 4px solid #dd6b20; padding: 12px 14px; border-radius: 4px; margin-top: 16px; margin-bottom: 20px;">
        <p style="margin: 0; font-size: 13px; color: #9c4221; line-height: 1.5;">
          <strong>Was this you?</strong> If you recently logged in, no further action is required.<br />
          <strong>Didn't log in?</strong> If you do not recognize this activity, change your Super Admin password immediately to protect the platform.
        </p>
      </div>

      <p style="font-size: 13px; color: #a0aec0; margin-top: 24px; border-top: 1px solid #edf2f7; padding-top: 12px; line-height: 1.5;">
        Automated security notification generated by SavoryOps Core Platform.<br />
        &copy; ${new Date().getFullYear()} SavoryOps. All rights reserved.
      </p>
    </div>
  </body>
</html>`;
}

/**
 * Dispatch super admin login security notification email via Lambda.
 * @param {Object} params
 * @param {string} params.adminEmail - Email of the super admin
 * @param {string} [params.adminName] - Name of the super admin
 * @param {string} [params.loginTime] - Formatted login time string
 * @param {string} [params.ipAddress] - IP address
 * @param {string} [params.browserDetails] - Browser/User-Agent string
 * @param {string} [params.device] - Device type
 * @param {string} [params.location] - Location string
 * @returns {Promise<{success: boolean, message?: string, error?: any}>}
 */
async function sendAdminLoginNotificationEmail(params) {
    const lambdaUrl = process.env.LOGIN_EMAIL_LAMBDA_URL || process.env.SIGNUP_EMAIL_LAMBDA_URL || process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL;

    if (!lambdaUrl) {
        console.warn("[admin-login-email] No Lambda URL configured in .env. Skipping email.");
        return { success: false, message: "Lambda URL not configured" };
    }

    const {
        adminEmail,
        adminName = "Super Admin",
        loginTime = formatLoginDateTime(),
        ipAddress = "Unknown",
        browserDetails = "Unknown",
        device = "Desktop",
        location = "Unknown",
    } = params || {};

    const isProduction = process.env.IS_PRODUCTION === "true";
    const prodSender = process.env.PRODUCTION_SENDER;
    const sandSender = process.env.SANDBOX_SENDER;
    const senderEmail = isProduction ? prodSender : sandSender;

    // In sandbox mode, target the verified sandbox address unless in production
    // Ensure PRODUCTION_SENDER is not targeted in sandbox
    const excludedProd = (prodSender || "").trim().toLowerCase();
    let targetRecipient = adminEmail;
    if (!isProduction) {
        targetRecipient = sandSender || adminEmail;
    }

    if (!targetRecipient || !targetRecipient.includes("@") || (excludedProd && targetRecipient.toLowerCase().includes(excludedProd))) {
        if (sandSender && sandSender.includes("@")) {
            targetRecipient = sandSender;
        } else {
            console.warn("[admin-login-email] No verified recipient available. Skipping email.");
            return { success: false, message: "No valid verified recipient" };
        }
    }

    const htmlContent = generateAdminLoginEmailHtml({
        adminName,
        adminEmail,
        loginTime,
        ipAddress,
        browserDetails,
        device,
        location,
        senderEmail,
        isProd: isProduction,
    });

    const plainText = `Hello ${adminName},

Your SavoryOps Super Admin account was recently logged into.

Login Details:
- Role: Super Admin
- Account: ${adminEmail}
- Date & Time: ${loginTime}
- IP Address: ${ipAddress}
- Device: ${device}
- Browser: ${browserDetails}
${location && location !== "Unknown" ? `- Location: ${location}\n` : ""}
Was this you? If you recently logged in, no further action is required.
If you did not authorize this login, please reset your password immediately.

Best regards,
The SavoryOps Security Team
`;

    const payload = {
        softwareName: "SavoryOps",
        customerEmail: targetRecipient,
        customerName: adminName,
        to: targetRecipient,
        subject: `SavoryOps - Super Admin Security Alert: New Login 🛡️`,
        html: htmlContent,
        text: plainText,
        loginTime,
        ipAddress,
        browserDetails,
        device,
        location,
        isProduction,
        senderEmail,
        productionSender: prodSender,
        sandboxSender: sandSender,
    };

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);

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
            console.error(`[admin-login-email] Lambda returned status ${response.status}:`, responseData);
            return { success: false, status: response.status, error: responseData };
        }

        return { success: true, data: responseData };
    } catch (error) {
        if (error.name === "AbortError") {
            console.error("[admin-login-email] Request to Lambda timed out after 10 seconds.");
        } else {
            console.error("[admin-login-email] Error invoking Lambda Function URL:", error.message || error);
        }
        return { success: false, error: error.message || error };
    }
}

module.exports = {
    formatLoginDateTime,
    sendOwnerLoginNotificationEmail,
    sendAdminLoginNotificationEmail,
};