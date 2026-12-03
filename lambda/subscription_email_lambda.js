import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

const ses = new SESv2Client({ region: process.env.AWS_REGION });

// Detect environment: Production vs Sandbox/Development
const IS_PRODUCTION = process.env.IS_PRODUCTION === "true";

// Production sender vs Sandbox verified sender
const PRODUCTION_SENDER = process.env.PRODUCTION_SENDER;
const SANDBOX_SENDER = process.env.SANDBOX_SENDER;

export const handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  // Handle CORS preflight requests
  if (event.requestContext?.http?.method === "OPTIONS") {
    return { statusCode: 200, headers, body: JSON.stringify({ message: "OK" }) };
  }

  try {
    // 1. Safe payload parsing
    let payload = event;
    if (typeof event.body === "string") {
      try {
        payload = JSON.parse(event.body);
      } catch {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ success: false, error: "Malformed JSON payload" })
        };
      }
    } else if (event.body) {
      payload = event.body;
    }

    const {
      customerEmail = payload.ownerEmail || payload.email || payload.to,
      customerName = payload.ownerName || payload.name || "Restaurant Owner",
      softwareName = payload.softwareName || "SavoryOps",
      planName = payload.planName || payload.planname || "Subscription Plan",
      amount = payload.formattedTotalAmount || payload.amount || (payload.totalAmount !== undefined ? `$${payload.totalAmount}` : "$0.00"),
      billingCycle = payload.duration || payload.billingCycle || "1 Month",
      expiryDate = payload.expiryDateFormatted || payload.expiryDate || "—",
      purchaseDate = payload.purchaseDateFormatted || payload.purchaseDate || new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
      invoiceNumber = payload.invoiceNumber || payload.invoice || "—",
      paymentMethod = payload.paymentMethod || "Online Payment",
      transactionId = payload.transactionId || payload.orderId || "—",
      subdomain = payload.subdomain || "",
      workspaceUrl: customWorkspaceUrl,
      dashboardUrl: customDashboardUrl
    } = payload;

    // 2. Validate required recipient email
    if (!customerEmail || !customerEmail.includes("@")) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ success: false, error: "Valid customerEmail is required" })
      };
    }

    // Determine environment mode (payload can also override with isProduction: true/false)
    const isProd = payload.isProduction !== undefined ? Boolean(payload.isProduction) : IS_PRODUCTION;
    const prodSender = process.env.PRODUCTION_SENDER || payload.productionSender || PRODUCTION_SENDER;
    const sandSender = process.env.SANDBOX_SENDER || payload.sandboxSender || SANDBOX_SENDER;
    const senderEmail = payload.senderEmail || (isProd ? prodSender : sandSender);
    const fromName = isProd ? `${softwareName} Billing` : `${softwareName} Billing [Sandbox]`;

    // 2b. Explicit rule: do not send notification emails to PRODUCTION_SENDER
    const excludedProd = (prodSender || "").trim().toLowerCase();
    if (excludedProd && customerEmail && customerEmail.trim().toLowerCase().includes(excludedProd)) {
      console.log(`[subscription-lambda] Skipping dispatch to excluded address: ${customerEmail}`);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          skipped: true,
          message: `${customerEmail} is explicitly excluded from notifications`
        })
      };
    }

    const domainName = (process.env.DOMAIN_NAME || payload.domainName || "").replace(/\.$/, "");
    const workspaceDisplay = subdomain && domainName ? `${subdomain}.${domainName}` : (domainName || subdomain || "");
    const workspaceUrl = customWorkspaceUrl || customDashboardUrl || (workspaceDisplay ? `https://${workspaceDisplay}` : "");

    // 3. Subscription confirmation HTML template matching owner login email design system
    const defaultSubscriptionHtml = `<!DOCTYPE html>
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
          Hi <b>${customerName}</b>,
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
            ${amount}
          </p>
          <p style="margin: 0; font-size: 13px; color: #64748b;">
            Billing Cycle: <b>${billingCycle}</b> &nbsp;|&nbsp; Status: <span style="display: inline-block; background-color: #dcfce7; color: #15803d; font-weight: 700; font-size: 11px; padding: 2px 8px; border-radius: 10px;">Active</span>
          </p>
        </div>

        <!-- Subscription Activity & Receipt Details Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Receipt &amp; Plan Details
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 38%;">Account Email:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${customerEmail}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Dedicated Workspace:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; font-size: 13px;">
                <a href="${workspaceUrl}" style="color: #2563eb; text-decoration: none;" target="_blank">${workspaceDisplay}</a>
              </td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Plan Name:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${planName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Amount Paid:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 700; color: #1e40af; font-size: 13px;">${amount}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Billing Cycle:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${billingCycle}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Purchase Date:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${purchaseDate}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Valid Until:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #15803d; font-size: 13px;">${expiryDate}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Payment Method:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${paymentMethod}</td>
            </tr>
            ${invoiceNumber && invoiceNumber !== "—" ? `
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Invoice Number:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${invoiceNumber}</td>
            </tr>
            ` : ""}
            ${transactionId && transactionId !== "—" ? `
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Transaction ID:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${transactionId}</td>
            </tr>
            ` : ""}
          </table>
        </div>

        <!-- Action Box: Launch Workspace -->
        <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; border-radius: 6px; padding: 16px 18px; margin-bottom: 22px;">
          <p style="margin: 0 0 8px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Ready to use your new features?</strong> Your plan privileges and restaurant limits have been automatically unlocked.
          </p>
          <p style="margin: 0 0 12px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Dedicated Workspace:</strong> <a href="${workspaceUrl}" style="color: #15803d; font-weight: 700; text-decoration: underline;" target="_blank">${workspaceDisplay}</a>
          </p>
          <a href="${workspaceUrl}" style="background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 5px; font-weight: 600; font-size: 13px; display: inline-block;" target="_blank">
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
          <p style="margin: 0 0 6px;">
            Questions about your subscription or billing? Contact our team at <a href="mailto:${senderEmail}" style="color: #2563eb; text-decoration: none;">${senderEmail}</a>.
          </p>
          <p style="margin: 0;">
            Automated billing confirmation generated by <b>${softwareName}</b> Billing System.<br />
            &copy; ${new Date().getFullYear()} ${softwareName}. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;

    // Plain text email fallback
    const defaultText = `Hello ${customerName},

Thank you for your purchase! Your ${softwareName} subscription is now active.

Subscription Details:
- Software: ${softwareName}
- Plan Name: ${planName}
- Amount Paid: ${amount}
- Billing Cycle: ${billingCycle}
- Purchase Date: ${purchaseDate}
- Valid Until: ${expiryDate}
- Payment Method: ${paymentMethod}
${invoiceNumber && invoiceNumber !== "—" ? `- Invoice Number: ${invoiceNumber}\n` : ""}${transactionId && transactionId !== "—" ? `- Transaction ID: ${transactionId}\n` : ""}- Account Email: ${customerEmail}
- Dedicated Workspace: ${workspaceDisplay} (${workspaceUrl})

============================================================
ACCESS YOUR RESTAURANT WORKSPACE:
Sign in to start using all features included in your plan:
${workspaceUrl}
============================================================

Subscription Notes:
1. You can access and download all past invoices from your workspace billing settings.
2. Feature limits and staff permissions are unlocked immediately.
3. Keep your account login credentials secure.

Questions or billing inquiries? Contact support at: ${senderEmail}

Automated billing confirmation sent by ${softwareName}.
(c) ${new Date().getFullYear()} ${softwareName}. All rights reserved.
`;

    const htmlContent = payload.html || defaultSubscriptionHtml;
    const textContent = payload.text || defaultText;
    const emailSubject = payload.subject || `Your ${softwareName} - ${planName} Subscription is Active 🎉`;

    // Helper to build SES params
    const buildSesParams = (fromAddress, toAddress) => ({
      FromEmailAddress: `"${fromName}" <${fromAddress}>`,
      Destination: {
        ToAddresses: [toAddress]
      },
      Content: {
        Simple: {
          Subject: {
            Data: emailSubject,
            Charset: "UTF-8"
          },
          Body: {
            Html: {
              Data: htmlContent,
              Charset: "UTF-8"
            },
            Text: {
              Data: textContent,
              Charset: "UTF-8"
            }
          }
        }
      }
    });

    try {
      // 4. Primary attempt using configured sender
      const response = await ses.send(new SendEmailCommand(buildSesParams(senderEmail, customerEmail)));
      console.log("SES send success, MessageId:", response.MessageId);

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ success: true, messageId: response.MessageId, mode: isProd ? "production" : "sandbox" })
      };
    } catch (primaryError) {
      console.warn("Primary SES send failed:", primaryError.message);

      // 5. Automatic Sandbox Fallback: If unverified sender/recipient identity error occurs, fallback to verified sandbox identity
      const isIdentityError = primaryError.message && (
        primaryError.message.includes("Email address is not verified") ||
        primaryError.message.includes("identity") ||
        primaryError.name === "MessageRejected"
      );

      if (!isProd && isIdentityError && sandSender) {
        // Case 1: Sender address is unverified in sandbox, retry with verified sandSender
        if (senderEmail !== sandSender) {
          console.log(`Retrying with verified sandbox sender: ${sandSender}`);
          try {
            const fallbackResponse = await ses.send(new SendEmailCommand(buildSesParams(sandSender, customerEmail)));
            return {
              statusCode: 200,
              headers,
              body: JSON.stringify({ success: true, messageId: fallbackResponse.MessageId, mode: "sandbox-fallback" })
            };
          } catch (fallbackError) {
            if (fallbackError.message && fallbackError.message.includes("Email address is not verified")) {
              console.log(`Target ${customerEmail} not verified in sandbox. Forwarding to verified address: ${sandSender}`);
              const redirectResponse = await ses.send(new SendEmailCommand(buildSesParams(sandSender, sandSender)));
              return {
                statusCode: 200,
                headers,
                body: JSON.stringify({
                  success: true,
                  messageId: redirectResponse.MessageId,
                  note: `[Sandbox] Target ${customerEmail} not verified in SES sandbox; delivered to ${sandSender}`
                })
              };
            }
            throw fallbackError;
          }
        }

        // Case 2: Recipient address is unverified in sandbox, forward to verified sandSender
        if (customerEmail !== sandSender) {
          console.log(`Target ${customerEmail} not verified in sandbox. Forwarding to verified address: ${sandSender}`);
          try {
            const redirectResponse = await ses.send(new SendEmailCommand(buildSesParams(sandSender, sandSender)));
            return {
              statusCode: 200,
              headers,
              body: JSON.stringify({
                success: true,
                messageId: redirectResponse.MessageId,
                note: `[Sandbox] Target ${customerEmail} not verified in SES sandbox; delivered to ${sandSender}`
              })
            };
          } catch (redirectError) {
            console.error("Redirect send error:", redirectError);
            throw redirectError;
          }
        }
      }

      throw primaryError;
    }
  } catch (error) {
    console.error("SES send error:", error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ success: false, error: error.message })
    };
  }
};