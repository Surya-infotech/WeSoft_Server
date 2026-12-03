"use strict";

const EVENT_COPY = {
    activated: {
        badge: "Membership Active",
        accent: "#0d9488",
        heading: "Your Membership Pass is Ready!",
        intro: (planName, bizName) =>
            `Welcome to ${planName} at ${bizName}! Your digital pass is now active and your perks are ready to use.`,
    },
    scheduled: {
        badge: "Membership Scheduled",
        accent: "#2563eb",
        heading: "Your Next Membership Pass is Scheduled",
        intro: (planName, bizName) =>
            `Your ${planName} pass at ${bizName} is confirmed and will activate automatically when your current pass ends.`,
    },
    renewed: {
        badge: "Membership Renewed",
        accent: "#059669",
        heading: "Membership Renewal Confirmed",
        intro: (planName, bizName) =>
            `Thank you for renewing ${planName} at ${bizName}. Your membership validity has been extended.`,
    },
    tier_upgraded: {
        badge: "Tier Unlocked",
        accent: "#7c3aed",
        heading: "Congratulations! You Unlocked a Loyalty Tier",
        intro: (planName, bizName) =>
            `Based on your loyalty at ${bizName}, you automatically unlocked ${planName}! Enjoy your upgraded dining rewards.`,
    },
    renewal_reminder_7d: {
        badge: "Expiring in 7 Days",
        accent: "#d97706",
        heading: "Your Membership Expires in 7 Days",
        intro: (planName, bizName) =>
            `Friendly reminder: your ${planName} pass at ${bizName} is expiring soon. Renew to keep your member perks uninterrupted.`,
    },
    renewal_reminder_1d: {
        badge: "Expires Tomorrow",
        accent: "#dc2626",
        heading: "Final Reminder: Membership Expires Tomorrow",
        intro: (planName, bizName) =>
            `Your ${planName} pass at ${bizName} expires within 24 hours. Renew anytime to keep enjoying your member benefits.`,
    },
    refunded: {
        badge: "Payment Refunded",
        accent: "#64748b",
        heading: "Membership Payment Refund Processed",
        intro: (planName, bizName) =>
            `A refund for your ${planName} payment at ${bizName} has been initiated to your original payment method.`,
    },
};

const escapeHtml = (val = "") =>
    String(val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

function buildMembershipEmailHtml(details) {
    const {
        customerName = "Valued Member",
        planName = "VIP Membership",
        businessName = "SavoryOps Partner",
        memberCode = "",
        expiryLabel = "Lifetime",
        amountLabel = "",
        eventType = "activated",
        isProduction = true,
    } = details;

    const copy = EVENT_COPY[eventType] || EVENT_COPY.activated;
    const safeName = escapeHtml(customerName);
    const safePlan = escapeHtml(planName);
    const safeBiz = escapeHtml(businessName);
    const safeCode = escapeHtml(memberCode);
    const safeExpiry = escapeHtml(expiryLabel);
    const safeAmt = escapeHtml(amountLabel);

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeBiz} - ${escapeHtml(copy.heading)}</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden;">
      <div style="height: 5px; background: ${copy.accent};"></div>
      <div style="padding: 26px 26px 22px;">
        ${!isProduction ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:16px;text-align:center;">SES SANDBOX MODE</div>' : ""}
        <p style="margin: 0 0 8px;">
          <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#f8fafc;border:1px solid #cbd5e1;color:${copy.accent};text-transform:uppercase;">
            ${escapeHtml(copy.badge)}
          </span>
        </p>
        <h2 style="margin: 6px 0 10px; font-size: 18px; color: #0f172a;">${escapeHtml(copy.heading)}</h2>
        <p style="margin: 0 0 12px; font-size: 14px; color: #334155;">Hi <b>${safeName}</b>,</p>
        <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.55; color: #475569;">${escapeHtml(copy.intro(planName, businessName))}</p>

        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 18px;margin-bottom:18px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <tr>
              <td style="padding:6px 0;color:#64748b;">Restaurant</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeBiz}</td>
            </tr>
            <tr>
              <td style="padding:6px 0;color:#64748b;">Plan</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safePlan}</td>
            </tr>
            ${safeCode ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Member Code</td>
              <td style="padding:6px 0;text-align:right;font-weight:700;color:${copy.accent};font-family:monospace;">${safeCode}</td>
            </tr>` : ""}
            <tr>
              <td style="padding:6px 0;color:#64748b;">Valid Until</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeExpiry}</td>
            </tr>
            ${safeAmt ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Amount</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeAmt}</td>
            </tr>` : ""}
          </table>
        </div>
        <p style="margin:0;font-size:12px;color:#94a3b8;">Sent automatically by SavoryOps Membership Notifications.</p>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Dispatches a membership lifecycle email (welcome, tier upgrade, renewal reminder, refund)
 * via the configured AWS SES Lambda Function URL. Never throws so business flows continue safely.
 */
async function sendMembershipEventEmail({
    to,
    customerName = "Member",
    planName = "VIP Membership",
    businessName = "Restaurant",
    memberCode = "",
    expiryLabel = "Lifetime",
    amountLabel = "",
    eventType = "activated",
} = {}) {
    const cleanTo = String(to || "").trim();
    if (!cleanTo || !cleanTo.includes("@")) {
        return { success: false, skipped: true, reason: "missing_email" };
    }

    const lambdaUrl =
        process.env.CONTACT_EMAIL_LAMBDA_URL ||
        process.env.LOGIN_EMAIL_LAMBDA_URL ||
        process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL;
    if (!lambdaUrl) {
        return { success: false, skipped: true, reason: "lambda_not_configured" };
    }

    const isProduction = process.env.IS_PRODUCTION === "true";
    const prodSender = (process.env.PRODUCTION_SENDER || "").trim();
    const sandSender = (process.env.SANDBOX_SENDER || "").trim();
    const senderEmail = isProduction ? prodSender : sandSender;
    if (!senderEmail) {
        return { success: false, skipped: true, reason: "sender_not_configured" };
    }

    const targetRecipient = isProduction ? cleanTo : (sandSender || cleanTo);
    const copy = EVENT_COPY[eventType] || EVENT_COPY.activated;
    const subject = `${businessName} · ${copy.heading}`;
    const html = buildMembershipEmailHtml({
        customerName,
        planName,
        businessName,
        memberCode,
        expiryLabel,
        amountLabel,
        eventType,
        isProduction,
    });
    const text = `Hi ${customerName},\n\n${copy.intro(planName, businessName)}\nMember Code: ${memberCode || "-"}\nValid Until: ${expiryLabel}${amountLabel ? `\nAmount: ${amountLabel}` : ""}`;

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const response = await fetch(lambdaUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
                softwareName: "SavoryOps",
                to: targetRecipient,
                customerEmail: targetRecipient,
                customerName,
                subject,
                html,
                text,
                isProduction,
                senderEmail,
                productionSender: prodSender,
                sandboxSender: sandSender,
            }),
            signal: controller.signal,
        });
        clearTimeout(timeoutId);
        return { success: response.ok, status: response.status };
    } catch (error) {
        console.error("[membership-email] Dispatch failed:", error.message || error);
        return { success: false, error: error.message || "Dispatch failed" };
    }
}

module.exports = {
    sendMembershipEventEmail,
};
