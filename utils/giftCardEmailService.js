"use strict";

const crypto = require("crypto");
const QRCode = require("qrcode");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const BusinessSchema = require("../models/Owner/Main/business-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const { getCustomerDBConnection } = require("../src/customerDB");
const { decryptSecret } = require("./cryptoSecretHelper");
const {
    formatGiftCardCodeDisplay,
} = require("./giftCardHelpers");
const { notifyCustomerOnWhatsAppGiftCardVoucher } = require("./whatsappNotificationService");
const { notifyCustomerOnCashbackWalletEvent } = require("./fcmNotificationService");
const {
    escapeHtml,
    formatMoneyLabel,
    postSesLambdaEmail,
} = require("./sesEmailClient");

const resolveGiftCardBusinessMeta = async ({
    ownerDbConnection,
    owner,
    businessid,
    branchid = null,
    businessName = "",
    subdomain = "",
}) => {
    let resolvedName = String(businessName || "").trim();
    let resolvedSubdomain = String(subdomain || owner?.subdomain || "").trim().toLowerCase();
    let currencySymbol = "$";
    let decimal = 2;

    if (ownerDbConnection && businessid != null) {
        try {
            const BusinessModel = ownerDbConnection.models?.Business || ownerDbConnection.model("Business", BusinessSchema);
            const BranchModel = ownerDbConnection.models?.Branches || ownerDbConnection.models?.Branch || ownerDbConnection.model("Branches", BranchSchema);

            const [biz, br] = await Promise.all([
                BusinessModel.findOne({ businessid: Number(businessid) }).select("businessname subdomain").lean(),
                BranchModel.findOne(
                    branchid != null
                        ? { businessid: Number(businessid), branchid: Number(branchid) }
                        : { businessid: Number(businessid), status: true }
                )
                    .select("currencysymbol decimal")
                    .lean(),
            ]);

            if (biz?.businessname && !resolvedName) resolvedName = String(biz.businessname).trim();
            if (biz?.subdomain && !resolvedSubdomain) resolvedSubdomain = String(biz.subdomain).trim().toLowerCase();
            if (br?.currencysymbol) currencySymbol = String(br.currencysymbol);
            if (br?.decimal != null) decimal = Number(br.decimal);
        } catch {
            // graceful fallback
        }
    }

    return {
        businessName: resolvedName || "SavoryOps Partner",
        subdomain: resolvedSubdomain,
        currencySymbol,
        decimal,
    };
};

const resolveGiftCardQrImageUrl = async ({ owner = null, giftCard = null, qrToken = "" }) => {
    const cleanToken = String(qrToken || "").trim();
    if (!cleanToken) return "";

    const bucketName = String(process.env.AWS_S3_BUCKET_NAME || "").trim();
    const region = String(process.env.AWS_REGION || "").trim();
    const accessKeyId = String(process.env.AWS_ACCESS_KEY_ID || "").trim();
    const secretAccessKey = String(process.env.AWS_SECRET_ACCESS_KEY || "").trim();

    if (bucketName && region && accessKeyId && secretAccessKey) {
        try {
            const tenantPrefix = String(owner?.dbName || `owner_${giftCard?.ownerid || "shared"}`)
                .replace(/[^a-zA-Z0-9_-]/g, "_");
            const hash = crypto.createHash("sha256").update(cleanToken).digest("hex").slice(0, 24);
            const s3Key = `${tenantPrefix}/giftcards/qr/gc_${giftCard?.giftCardId || "card"}_${hash}.png`;
            const pngBuffer = await QRCode.toBuffer(cleanToken, {
                type: "png",
                width: 240,
                margin: 2,
                errorCorrectionLevel: "M",
            });
            const s3 = new S3Client({
                region,
                credentials: { accessKeyId, secretAccessKey },
            });
            await s3.send(new PutObjectCommand({
                Bucket: bucketName,
                Key: s3Key,
                Body: pngBuffer,
                ContentType: "image/png",
                CacheControl: "public, max-age=31536000",
            }));
            return `https://${bucketName}.s3.${region}.amazonaws.com/${s3Key}`;
        } catch (err) {
            console.warn("[giftcard-email] Failed to upload QR image to S3, falling back:", err?.message || err);
        }
    }

    return `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=6&data=${encodeURIComponent(cleanToken)}`;
};

const buildGiftCardEmailLinks = async ({ subdomain = "", qrToken = "", owner = null, giftCard = null }) => {
    const websiteDomain = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/^\./, "").replace(/\.$/, "");
    const giftCardUrl = subdomain && websiteDomain
        ? `https://${subdomain}.${websiteDomain}/giftcards`
        : `/giftcards`;

    const qrImageUrl = await resolveGiftCardQrImageUrl({ owner, giftCard, qrToken });

    return { giftCardUrl, qrImageUrl };
};

/**
 * Renders branded HTML Gift Card voucher email (QR code image, 16-char code).
 */
function buildGiftCardVoucherEmailHtml({
    customerName = "Valued Guest",
    businessName = "SavoryOps Partner",
    amountLabel = "$0.00",
    formattedCode = "",
    expiresAtLabel = "",
    qrImageUrl = "",
    isProduction = false,
} = {}) {
    const safeCustomer = escapeHtml(customerName || "Valued Guest");
    const safeBiz = escapeHtml(businessName || "SavoryOps Partner");
    const safeAmount = escapeHtml(amountLabel || "$0.00");
    const safeCode = escapeHtml(formattedCode || "");
    const safeExpiry = escapeHtml(expiresAtLabel || "");
    const safeQrImg = escapeHtml(qrImageUrl || "");
    const safeAccent = "#0d9488";
    const safeDesign = "Official Gift Card";

    const envNotice = isProduction
        ? ""
        : `<p style="margin:14px 0 0;font-size:12px;color:#94a3b8;">[Sandbox Preview Notice]</p>`;

    return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 20px rgba(15,23,42,0.06);">
    <div style="background:${safeAccent};padding:26px 24px;color:#ffffff;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;opacity:0.9;">${safeDesign}</div>
      <h2 style="margin:6px 0 4px;font-size:24px;line-height:1.25;">${safeBiz} Gift Card</h2>
      <div style="font-size:32px;font-weight:800;margin-top:10px;letter-spacing:-0.5px;">${safeAmount}</div>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${safeCustomer}</strong>,</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
        Here is your gift card redeemable at <strong>${safeBiz}</strong> (online checkout &amp; in-store POS).
      </p>
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:18px;text-align:center;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#64748b;">Gift Card Code</div>
        <div style="margin:6px 0 10px;font-family:'Courier New',monospace;font-size:20px;font-weight:700;letter-spacing:2px;color:#0f172a;">${safeCode}</div>
        ${safeQrImg ? `<div style="margin:12px auto 8px;display:inline-block;padding:10px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;"><img src="${safeQrImg}" alt="Gift Card QR Code" width="180" height="180" style="display:block;width:180px;height:180px;max-width:100%;border:0;" /></div><div style="font-size:12px;color:#64748b;">Show this QR code at the restaurant counter or scan during checkout</div>` : ""}
      </div>
      <div style="margin-top:16px;font-size:12px;color:#64748b;text-align:center;">
        ${safeExpiry ? `Valid until: <strong>${safeExpiry}</strong>` : "No expiration date"}
      </div>
      ${envNotice}
    </div>
  </div>
</body>
</html>`;
}

/**
 * Dispatches branded Gift Card Voucher email (+ optional WhatsApp & Push) upon gift delivery.
 */
async function sendGiftCardVoucherEmail({
    ownerDbConnection = null,
    owner = null,
    giftCard = null,
    plainCode = "",
    businessName = "",
    subdomain = "",
    customerDb = null,
    fetchFn = global.fetch,
} = {}) {
    if (!giftCard) return { success: false, skipped: true, reason: "missing_gift_card" };

    let resolvedPlain = String(plainCode || "").trim();
    if (!resolvedPlain && giftCard.encryptedCardCode) {
        try {
            resolvedPlain = decryptSecret(giftCard.encryptedCardCode);
        } catch {
            resolvedPlain = "";
        }
    }

    const formattedCode = resolvedPlain
        ? formatGiftCardCodeDisplay(resolvedPlain)
        : (giftCard.maskedCode || `****-****-****-${giftCard.cardNumberLast4 || "****"}`);

    const meta = await resolveGiftCardBusinessMeta({
        ownerDbConnection,
        owner,
        businessid: giftCard.businessid,
        branchid: giftCard.issuedBranchId,
        businessName,
        subdomain,
    });

    const targetName = giftCard.purchaserName || "Valued Guest";

    let targetEmail = String(giftCard.purchaserEmail || "").trim();

    if ((!targetEmail || !targetEmail.includes("@")) && (giftCard.purchaserCustomerId != null || giftCard.claimedByCustomerId != null)) {
        try {
            const custConn = customerDb || getCustomerDBConnection();
            const custId = giftCard.claimedByCustomerId ?? giftCard.purchaserCustomerId;
            if (custConn && custId != null) {
                const CustomerModel = require("../models/UserType/customer-model")(custConn);
                const doc = await CustomerModel.findOne({ customerid: Number(custId) }).select("email").lean();
                if (doc?.email && String(doc.email).includes("@")) {
                    targetEmail = String(doc.email).trim();
                }
            }
        } catch {
            // ignore email lookup fallback error
        }
    }

    const targetPhone = String(giftCard.purchaserPhone || "").trim();

    const amountLabel = formatMoneyLabel(giftCard.initialAmount ?? giftCard.currentBalance ?? 0, meta.currencySymbol, meta.decimal);
    const { giftCardUrl, qrImageUrl } = await buildGiftCardEmailLinks({
        subdomain: meta.subdomain,
        qrToken: giftCard.qrToken || "",
        owner,
        giftCard,
    });

    const expiresAtLabel = giftCard.expiresAt ? String(giftCard.expiresAt).slice(0, 10) : "";
    const isProduction = process.env.IS_PRODUCTION === "true";

    const html = buildGiftCardVoucherEmailHtml({
        customerName: targetName,
        businessName: meta.businessName,
        amountLabel,
        formattedCode,
        expiresAtLabel,
        qrImageUrl,
        isProduction,
    });

    const text = [
        `Hello ${targetName},`,
        "",
        `Here is your ${amountLabel} Gift Card at ${meta.businessName}.`,
        `Gift Card Code: ${formattedCode}`,
        `View your gift card: ${giftCardUrl}`,
        expiresAtLabel ? `Valid until: ${expiresAtLabel}` : "No expiration date",
    ]
        .filter(Boolean)
        .join("\n");

    const subject = `${meta.businessName} · Your ${amountLabel} Gift Card`;

    const [emailResult] = await Promise.allSettled([
        postSesLambdaEmail({
            to: targetEmail,
            customerName: targetName,
            subject,
            html,
            text,
            logPrefix: "[giftcard-email]",
            fetchFn,
        }),
        targetPhone
            ? notifyCustomerOnWhatsAppGiftCardVoucher({
                to: targetPhone,
                customerName: targetName,
                businessName: meta.businessName,
                amountLabel,
                cardCodeDisplay: formattedCode,
                actionUrl: giftCardUrl,
                fetchFn,
            }).catch(() => { })
            : Promise.resolve(),
        giftCard.claimedByCustomerId != null || targetPhone
            ? notifyCustomerOnCashbackWalletEvent({
                customerId: giftCard.claimedByCustomerId ?? null,
                customerphone: targetPhone,
                businessid: giftCard.businessid,
                eventType: "gift_card_received",
                amountLabel,
                balanceLabel: amountLabel,
                maskedCode: giftCard.maskedCode || "",
                businessName: meta.businessName,
                owner,
                ownerDbConnection,
                customerDb,
            }).catch(() => { })
            : Promise.resolve(),
    ]);

    return emailResult.status === "fulfilled"
        ? emailResult.value
        : { success: false, error: emailResult.reason?.message || "Email failed" };
}

module.exports = {
    sendGiftCardVoucherEmail,
    formatMoneyLabel,
};
