"use strict";

const escapeHtml = (val = "") =>
    String(val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

function buildReservationCancellationRefundEmailHtml(details = {}) {
    const {
        customerName = "Guest",
        businessName = "SavoryOps Partner",
        branchName = "",
        reservationNo = "",
        reservationDate = "",
        reservationTime = "",
        statusLabel = "Cancelled",
        cancellationReason = "",
        depositAmountLabel = "",
        refundAmountLabel = "",
        refundTypeLabel = "",
        refundMethod = "",
        refundStatus = "",
        providerRefundId = "",
        isProduction = true,
    } = details;

    const safeName = escapeHtml(customerName);
    const safeBiz = escapeHtml(businessName);
    const safeBranch = escapeHtml(branchName);
    const safeResNo = escapeHtml(reservationNo);
    const safeDate = escapeHtml(reservationDate);
    const safeTime = escapeHtml(reservationTime);
    const safeReason = escapeHtml(cancellationReason);
    const safeDepAmt = escapeHtml(depositAmountLabel);
    const safeRefAmt = escapeHtml(refundAmountLabel);
    const safeRefType = escapeHtml(refundTypeLabel);
    const safeRefMethod = escapeHtml(refundMethod);
    const safeRefId = escapeHtml(providerRefundId);

    const hasRefund = refundStatus === "succeeded" && Boolean(refundAmountLabel);
    const refundFailed = refundStatus === "failed";
    const badgeColor = hasRefund ? "#0d9488" : refundFailed ? "#d97706" : "#dc2626";
    const heading =
        statusLabel === "No Show"
            ? `Reservation #${safeResNo} Marked as No Show`
            : statusLabel === "Rejected"
                ? `Reservation #${safeResNo} Declined`
                : hasRefund
                    ? `Reservation #${safeResNo} Cancelled & Refund Processed`
                    : `Reservation #${safeResNo} ${escapeHtml(statusLabel)}`;

    const intro = hasRefund
        ? `Your reservation${safeDate ? ` on ${safeDate}` : ""}${safeTime ? ` at ${safeTime}` : ""} at ${safeBiz}${safeBranch ? ` (${safeBranch})` : ""} has been updated and a refund of <b>${safeRefAmt}</b> has been initiated.`
        : refundFailed
            ? `Your reservation${safeDate ? ` on ${safeDate}` : ""}${safeTime ? ` at ${safeTime}` : ""} at ${safeBiz}${safeBranch ? ` (${safeBranch})` : ""} has been cancelled. Our team is completing your deposit refund manually.`
            : `Your reservation${safeDate ? ` on ${safeDate}` : ""}${safeTime ? ` at ${safeTime}` : ""} at ${safeBiz}${safeBranch ? ` (${safeBranch})` : ""} is now marked as <b>${escapeHtml(statusLabel)}</b>.`;

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeBiz} - ${heading}</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden;">
      <div style="height: 5px; background: ${badgeColor};"></div>
      <div style="padding: 26px 26px 22px;">
        ${!isProduction ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:16px;text-align:center;">SES SANDBOX MODE</div>' : ""}
        <p style="margin: 0 0 8px;">
          <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#f8fafc;border:1px solid #cbd5e1;color:${badgeColor};text-transform:uppercase;">
            ${escapeHtml(statusLabel)}
          </span>
        </p>
        <h2 style="margin: 6px 0 10px; font-size: 18px; color: #0f172a;">${heading}</h2>
        <p style="margin: 0 0 12px; font-size: 14px; color: #334155;">Hi <b>${safeName}</b>,</p>
        <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.55; color: #475569;">${intro}</p>

        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 18px;margin-bottom:18px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <tr>
              <td style="padding:6px 0;color:#64748b;">Reservation #</td>
              <td style="padding:6px 0;text-align:right;font-weight:700;color:#0f172a;">#${safeResNo}</td>
            </tr>
            ${safeDate || safeTime ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Date &amp; Time</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeDate}${safeTime ? ` · ${safeTime}` : ""}</td>
            </tr>` : ""}
            ${safeReason ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Reason</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeReason}</td>
            </tr>` : ""}
            ${safeDepAmt ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Original Deposit</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeDepAmt}</td>
            </tr>` : ""}
            ${safeRefAmt ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Refund Amount</td>
              <td style="padding:6px 0;text-align:right;font-weight:700;color:#0d9488;">${safeRefAmt}</td>
            </tr>` : ""}
            ${safeRefType ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Refund Policy Outcome</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeRefType}</td>
            </tr>` : ""}
            ${safeRefMethod ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Refund Method</td>
              <td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a;">${safeRefMethod}</td>
            </tr>` : ""}
            ${safeRefId ? `<tr>
              <td style="padding:6px 0;color:#64748b;">Refund Reference</td>
              <td style="padding:6px 0;text-align:right;font-weight:700;color:#0f172a;font-family:monospace;">${safeRefId}</td>
            </tr>` : ""}
          </table>
        </div>
        <p style="margin:0;font-size:12px;color:#94a3b8;">Sent automatically by SavoryOps Reservations.</p>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Dispatches reservation cancellation / refund confirmation email via SES Lambda.
 * Fail-safe: never throws so reservation updates continue cleanly even without email config.
 */
async function sendReservationCancellationRefundEmail({
    to,
    customerName = "Guest",
    businessName = "Restaurant",
    branchName = "",
    reservationNo = "",
    reservationDate = "",
    reservationTime = "",
    statusLabel = "Cancelled",
    cancellationReason = "",
    depositAmountLabel = "",
    refundAmountLabel = "",
    refundTypeLabel = "",
    refundMethod = "",
    refundStatus = "",
    providerRefundId = "",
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
    const subject = `${businessName} · Reservation #${reservationNo} ${statusLabel}${refundAmountLabel ? ` (${refundAmountLabel} Refund)` : ""}`;
    const html = buildReservationCancellationRefundEmailHtml({
        customerName,
        businessName,
        branchName,
        reservationNo,
        reservationDate,
        reservationTime,
        statusLabel,
        cancellationReason,
        depositAmountLabel,
        refundAmountLabel,
        refundTypeLabel,
        refundMethod,
        refundStatus,
        providerRefundId,
        isProduction,
    });
    const text = `Hi ${customerName},\n\nYour reservation #${reservationNo} at ${businessName} (${reservationDate} ${reservationTime}) is now ${statusLabel}.${refundAmountLabel ? `\nRefund Amount: ${refundAmountLabel} (${refundMethod || refundTypeLabel || "Refund"})` : ""}${providerRefundId ? `\nRefund Ref: ${providerRefundId}` : ""}`;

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
        console.error("[reservation-email] Dispatch failed:", error.message || error);
        return { success: false, error: error.message || "Dispatch failed" };
    }
}

module.exports = {
    sendReservationCancellationRefundEmail,
};
