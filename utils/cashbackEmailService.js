"use strict";

const {
    escapeHtml,
    formatMoneyLabel,
    postSesLambdaEmail,
} = require("./sesEmailClient");

/**
 * Renders branded Cashback Earned / Expiring Soon / Expired email HTML.
 */
function buildCashbackEmailHtml({
    customerName = "Valued Guest",
    businessName = "SavoryOps Partner",
    amountLabel = "$0.00",
    balanceLabel = "$0.00",
    expiryLabel = "",
    orderno = null,
    ruleTitle = "",
    eventType = "cashback_earned",
    isProduction = false,
} = {}) {
    const safeName = escapeHtml(customerName || "Valued Guest");
    const safeBiz = escapeHtml(businessName || "SavoryOps Partner");
    const safeAmount = escapeHtml(amountLabel || "$0.00");
    const safeBalance = escapeHtml(balanceLabel || "$0.00");
    const safeExpiry = escapeHtml(expiryLabel || "");
    const safeOrderNo = orderno ? escapeHtml(orderno) : "";
    const safeRuleTitle = ruleTitle ? escapeHtml(ruleTitle) : "";

    const copyMap = {
        cashback_earned: {
            badge: "Cashback Credited",
            accent: "#059669",
            heading: "You Earned Cashback Wallet Credit!",
            intro: () =>
                `Great news! ${safeAmount} cashback was credited to your wallet at ${safeBiz}${safeOrderNo ? ` from Order #${safeOrderNo}` : ""}${safeRuleTitle ? ` (${safeRuleTitle})` : ""}.`,
            amountRowLabel: "Cashback Earned",
        },
        expiring_soon: {
            badge: "Cashback Expiring Soon",
            accent: "#d97706",
            heading: "Your Wallet Cashback Expires Soon",
            intro: () =>
                `Reminder: ${safeAmount} of your cashback wallet balance at ${safeBiz} will expire${safeExpiry ? ` on ${safeExpiry}` : " within 7 days"}. Use it before it expires!`,
            amountRowLabel: "Balance Expiring",
        },
        expired: {
            badge: "Cashback Expired",
            accent: "#64748b",
            heading: "Unused Cashback Wallet Credit Expired",
            intro: () =>
                `${safeAmount} in unused cashback credit at ${safeBiz} expired past its validity window.`,
            amountRowLabel: "Expired Amount",
        },
    };

    const copy = copyMap[eventType] || copyMap.cashback_earned;

    const envNotice = isProduction
        ? ""
        : `<p style="margin:14px 0 0;font-size:12px;color:#94a3b8;">[Sandbox Preview Notice]</p>`;

    return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:${copy.accent};padding:24px;color:#ffffff;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;opacity:0.9;">${copy.badge}</div>
      <h2 style="margin:8px 0 0;font-size:22px;">${copy.heading}</h2>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${safeName}</strong>,</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">${copy.intro()}</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 16px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr>
            <td style="padding:4px 8px 4px 0;color:#64748b;">${copy.amountRowLabel}</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:${copy.accent};">${safeAmount}</td>
          </tr>
          <tr>
            <td style="padding:4px 8px 4px 0;color:#64748b;">Current Wallet Balance</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;">${safeBalance}</td>
          </tr>
          ${safeExpiry ? `<tr>
            <td style="padding:4px 8px 4px 0;color:#64748b;font-size:13px;">Valid until</td>
            <td style="padding:4px 0;text-align:right;font-weight:700;color:#0f172a;font-size:13px;">${safeExpiry}</td>
          </tr>` : ""}
        </table>
      </div>
      <p style="margin:16px 0 0;font-size:13px;color:#64748b;">Thank you for dining with <strong>${safeBiz}</strong>.</p>
      ${envNotice}
    </div>
  </div>
</body>
</html>`;
}

/**
 * Dispatches Cashback Wallet email notifications (earned, expiring_soon, expired).
 */
async function sendCashbackEventEmail({
    to,
    customerName = "Guest",
    businessName = "Restaurant",
    amount = 0,
    availableBalance = 0,
    currencySymbol = "$",
    decimal = 2,
    expiryLabel = "",
    orderno = null,
    ruleTitle = "",
    eventType = "cashback_earned",
    fetchFn = global.fetch,
} = {}) {
    const amountLabel = formatMoneyLabel(amount, currencySymbol, decimal);
    const balanceLabel = formatMoneyLabel(availableBalance, currencySymbol, decimal);
    const isProduction = process.env.IS_PRODUCTION === "true";

    const subjectMap = {
        cashback_earned: `${businessName} · You Earned ${amountLabel} Cashback!`,
        expiring_soon: `${businessName} · ${amountLabel} Wallet Cashback Expiring Soon`,
        expired: `${businessName} · Wallet Cashback Expired`,
    };

    const html = buildCashbackEmailHtml({
        customerName,
        businessName,
        amountLabel,
        balanceLabel,
        expiryLabel,
        orderno,
        ruleTitle,
        eventType,
        isProduction,
    });

    const text = `Hi ${customerName},\n\nCashback update at ${businessName}: ${amountLabel} (${eventType}). Current Wallet Balance: ${balanceLabel}.${expiryLabel ? ` Valid until: ${expiryLabel}.` : ""}`;

    return postSesLambdaEmail({
        to,
        customerName,
        subject: subjectMap[eventType] || subjectMap.cashback_earned,
        html,
        text,
        logPrefix: "[cashback-email]",
        fetchFn,
    });
}

module.exports = {
    sendCashbackEventEmail,
    formatMoneyLabel,
};
