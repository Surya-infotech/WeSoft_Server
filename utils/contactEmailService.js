"use strict";

/**
 * Builds responsive, professional HTML email for Contact Us replies & announcements.
 */
function buildContactEmailHtml(options = {}) {
    const {
        subject = "Response from SavoryOps",
        messageBody = "",
        supportEmail = "",
        softwareName = "SavoryOps",
        isProduction = true,
    } = options;

    // Convert newlines in message body to paragraph/line break tags
    const formattedBody = messageBody
        .split(/\n\n+/)
        .map(para => `<p style="margin: 0 0 16px 0; line-height: 1.6; color: #334155; font-size: 15px;">${para.replace(/\n/g, "<br/>")}</p>`)
        .join("");

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 24px 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #1e293b;">
  <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06);">
    <!-- Top Green Accent Bar -->
    <div style="height: 6px; background: linear-gradient(90deg, #16a34a, #22c55e, #86efac);"></div>

    <div style="padding: 32px 28px 24px;">
      ${!isProduction ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:20px;text-align:center;letter-spacing:0.5px;">SES SANDBOX TEST MODE</div>' : ''}

      <!-- Brand Header -->
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px;">
        <tr>
          <td style="vertical-align: middle;">
            <h1 style="margin: 0; font-size: 24px; font-weight: 700; color: #15803d; letter-spacing: -0.3px;">
              ${softwareName}
            </h1>
            <p style="margin: 3px 0 0; font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.8px;">
              Restaurant Management SaaS Platform
            </p>
          </td>
        </tr>
      </table>

      <!-- Main Message Card -->
      <div style="background-color: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0; padding: 22px 20px; margin-bottom: 24px;">
        ${formattedBody}
      </div>

      <!-- Footer Info -->
      <p style="font-size: 13px; line-height: 1.5; color: #64748b; margin: 24px 0 0; border-top: 1px solid #e2e8f0; padding-top: 16px;">
        ${supportEmail ? `Have questions? Reply directly to this email or reach us at <a href="mailto:${supportEmail}" style="color: #16a34a; text-decoration: none; font-weight: 600;">${supportEmail}</a>.<br />` : ""}
        &copy; ${new Date().getFullYear()} ${softwareName} Technologies. All rights reserved.
      </p>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Dispatches a single contact inquiry reply / email via the AWS SES Lambda URL.
 */
async function dispatchSingleContactEmail(options = {}) {
    const lambdaUrl = process.env.LOGIN_EMAIL_LAMBDA_URL || process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL || process.env.SIGNUP_EMAIL_LAMBDA_URL;

    if (!lambdaUrl) {
        console.warn("[contact-email] No Lambda URL configured in .env. Skipping email dispatch.");
        return { success: false, message: "Lambda URL not configured in .env" };
    }

    const {
        to,
        recipientName = "Valued Customer",
        subject = "Response regarding your inquiry",
        messageBody = "",
    } = options;

    if (!to || !to.includes("@")) {
        return { success: false, message: "Invalid recipient email address" };
    }

    const isProduction = process.env.IS_PRODUCTION === "true";
    const prodSender = (process.env.PRODUCTION_SENDER || "").trim();
    const sandSender = (process.env.SANDBOX_SENDER || "").trim();
    const senderEmail = isProduction ? prodSender : sandSender;
    if (!senderEmail) {
        console.warn("[contact-email] PRODUCTION_SENDER / SANDBOX_SENDER not configured in .env. Skipping email dispatch.");
        return { success: false, message: "Email sender not configured in .env" };
    }
    const supportAddress = prodSender || senderEmail;

    // In AWS SES sandbox, route recipient to verified sandbox address unless in production
    let targetRecipient = to;
    if (!isProduction) {
        targetRecipient = sandSender || to;
    }

    const htmlContent = buildContactEmailHtml({
        recipientName,
        recipientEmail: to,
        subject,
        messageBody,
        supportEmail: supportAddress,
        isProduction,
    });

    const plainText = `Hello ${recipientName},\n\n${messageBody}\n\n---\nSavoryOps Team${supportAddress ? `\nContact: ${supportAddress}` : ""}`;

    const payload = {
        softwareName: "SavoryOps",
        to: targetRecipient,
        customerEmail: targetRecipient,
        customerName: recipientName,
        subject,
        html: htmlContent,
        text: plainText,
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
                Accept: "application/json",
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
            console.error(`[contact-email] Lambda returned status ${response.status}:`, responseData);
            return { success: false, status: response.status, error: responseData };
        }

        return { success: true, data: responseData };
    } catch (error) {
        console.error("[contact-email] Error invoking Lambda Function URL:", error.message || error);
        return { success: false, error: error.message || error };
    }
}

module.exports = {
    dispatchSingleContactEmail,
};
