"use strict";

const escapeHtml = (val = "") =>
    String(val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

const formatMoneyLabel = (amount = 0, currencySymbol = "$", decimal = 2) => {
    const raw = Number(amount || 0);
    const rounded = Math.round((raw + Number.EPSILON) * 100) / 100;
    const num = Math.max(0, Number.isFinite(rounded) ? rounded : 0);
    const safeDec = Number.isFinite(Number(decimal)) ? Math.min(4, Math.max(0, Number(decimal))) : 2;
    return `${currencySymbol || "$"}${num.toFixed(safeDec)}`;
};

const getEmailDispatchConfig = () => {
    const lambdaUrl =
        process.env.CONTACT_EMAIL_LAMBDA_URL ||
        process.env.LOGIN_EMAIL_LAMBDA_URL ||
        process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL ||
        "";
    const isProduction = process.env.IS_PRODUCTION === "true";
    const prodSender = (process.env.PRODUCTION_SENDER || "").trim();
    const sandSender = (process.env.SANDBOX_SENDER || "").trim();
    const senderEmail = isProduction ? prodSender : sandSender;
    return {
        lambdaUrl,
        isProduction,
        prodSender,
        sandSender,
        senderEmail,
    };
};

const postSesLambdaEmail = async ({
    to,
    customerName = "Guest",
    subject,
    html,
    text,
    logPrefix = "[ses-email]",
    fetchFn = global.fetch,
}) => {
    const cleanTo = String(to || "").trim();
    if (!cleanTo || !cleanTo.includes("@")) {
        return { success: false, skipped: true, reason: "missing_email" };
    }

    const cfg = getEmailDispatchConfig();
    if (!cfg.lambdaUrl) {
        return { success: false, skipped: true, reason: "lambda_not_configured" };
    }
    if (!cfg.senderEmail) {
        return { success: false, skipped: true, reason: "sender_not_configured" };
    }

    const targetRecipient = cfg.isProduction ? cleanTo : (cfg.sandSender || cleanTo);

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const response = await fetchFn(cfg.lambdaUrl, {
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
                isProduction: cfg.isProduction,
                senderEmail: cfg.senderEmail,
                productionSender: cfg.prodSender,
                sandboxSender: cfg.sandSender,
            }),
            signal: controller.signal,
        });
        clearTimeout(timeoutId);
        return { success: response.ok, status: response.status };
    } catch (error) {
        console.error(`${logPrefix} Dispatch failed:`, error.message || error);
        return { success: false, error: error.message || "Dispatch failed" };
    }
};

module.exports = {
    escapeHtml,
    formatMoneyLabel,
    postSesLambdaEmail,
};
