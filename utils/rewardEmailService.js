"use strict";

const EVENT_COPY = {
    expiring_soon: {
        badge: "Points Expiring Soon",
        accent: "#d97706",
        heading: "Your Loyalty Points Expire Soon",
        intro: ({ points, businessName, expiryLabel }) =>
            `Friendly reminder: you have ${Number(points || 0)} loyalty points at ${businessName} expiring${expiryLabel ? ` on ${expiryLabel}` : " within 7 days"}. Redeem them on your next order before they expire.`,
    },
    birthday_bonus: {
        badge: "Happy Birthday",
        accent: "#7c3aed",
        heading: "A Birthday Loyalty Gift for You!",
        intro: ({ points, businessName }) =>
            `Happy Birthday from ${businessName}! We added ${Number(points || 0)} bonus loyalty points to your rewards wallet. Enjoy your next meal on us.`,
    },
};

const escapeHtml = (val = "") =>
    String(val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

function buildLoyaltyEmailHtml({
    customerName = "Valued Guest",
    businessName = "SavoryOps Partner",
    points = 0,
    availablePoints = 0,
    expiryLabel = "",
    eventType = "expiring_soon",
    isProduction = false,
}) {
    const copy = EVENT_COPY[eventType] || EVENT_COPY.expiring_soon;
    const safeName = escapeHtml(customerName);
    const safeBiz = escapeHtml(businessName);
    const safePoints = Number(points || 0);
    const safeBalance = Number(availablePoints || 0);
    const safeExpiry = escapeHtml(expiryLabel || "");

    const envNotice = isProduction
        ? ""
        : `<p style="margin:12px 0 0;font-size:12px;color:#94a3b8;">[Sandbox Preview Notice]</p>`;

    return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:${copy.accent};padding:20px 24px;color:#ffffff;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;opacity:0.9;">${escapeHtml(copy.badge)}</div>
      <h2 style="margin:6px 0 0;font-size:20px;line-height:1.3;">${escapeHtml(copy.heading)}</h2>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px;font-size:15px;">Hi <strong>${safeName}</strong>,</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">${copy.intro({ points: safePoints, businessName: safeBiz, expiryLabel: safeExpiry })}</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <tr>
            <td style="padding:4px 8px 4px 0;color:#475569;">Restaurant</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">${safeBiz}</td>
          </tr>
          <tr>
            <td style="padding:4px 8px 4px 0;color:#475569;">${eventType === "birthday_bonus" ? "Birthday Bonus Added" : "Points Expiring"}</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">${safePoints} pts</td>
          </tr>
          <tr>
            <td style="padding:4px 8px 4px 0;color:#475569;">Current Wallet Balance</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">${safeBalance} pts</td>
          </tr>
          ${safeExpiry ? `<tr>
            <td style="padding:4px 8px 4px 0;color:#475569;">Expiry Date</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">${safeExpiry}</td>
          </tr>` : ""}
        </table>
      </div>
      ${envNotice}
    </div>
  </div>
</body>
</html>`;
}

/**
 * Dispatches loyalty email notifications (expiring soon, birthday bonus) via the configured SES Lambda URL.
 */
async function sendLoyaltyEventEmail({
    to,
    customerName = "Guest",
    businessName = "Restaurant",
    points = 0,
    availablePoints = 0,
    expiryLabel = "",
    eventType = "expiring_soon",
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
    const copy = EVENT_COPY[eventType] || EVENT_COPY.expiring_soon;
    const subject = `${businessName} · ${copy.heading}`;
    const html = buildLoyaltyEmailHtml({
        customerName,
        businessName,
        points,
        availablePoints,
        expiryLabel,
        eventType,
        isProduction,
    });
    const text = `Hi ${customerName},\n\n${copy.intro({ points, businessName, expiryLabel })}\nCurrent Balance: ${Number(availablePoints || 0)} pts`;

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
        console.error("[reward-email] Dispatch failed:", error.message || error);
        return { success: false, error: error.message || "Dispatch failed" };
    }
}

module.exports = {
    sendLoyaltyEventEmail,
};
