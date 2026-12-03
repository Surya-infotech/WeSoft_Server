import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

const ses = new SESv2Client({ region: process.env.AWS_REGION });

// Detect environment: Production vs Sandbox/Development
const IS_PRODUCTION = process.env.IS_PRODUCTION === "true";

// Production sender vs Sandbox verified sender from environment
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
      signupTime = payload.signupTime || new Date().toUTCString(),
      subdomain = payload.subdomain || "",
      phone = payload.phone || "—",
      planName = payload.planName || "Free Starter Plan",
      duration = payload.duration || "14 Days",
      expiryDate = payload.expiryDate || "—",
      status = payload.status || "Active",
      referralcode = payload.referralcode || "",
      workspaceUrl: customWorkspaceUrl,
      currencySymbol = payload.currencySymbol || payload.currencysymbol || "$",
      currencyPosition = payload.currencyPosition || payload.currencyposition || "left",
      decimal = payload.decimal ?? payload.decimalValue ?? 2,
      thousandSeparator = payload.thousandSeparator || payload.thousandseparator || ",",
      decimalSeparator = payload.decimalSeparator || payload.decimalseparator || ".",
    } = payload;

    // Helper to format currency based on admin database misc setting
    const formatCurrency = (amount) => {
      const num = Number(amount) || 0;
      const dec = Number(decimal);
      const decPlaces = isNaN(dec) ? 2 : dec;
      const parts = num.toFixed(decPlaces).split(".");
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, thousandSeparator);
      const formattedNum = parts.join(decimalSeparator);

      const pos = (currencyPosition || "left").toLowerCase();
      if (pos === "right") {
        return `${formattedNum}${currencySymbol}`;
      } else if (pos === "right_with_space" || pos === "right-space") {
        return `${formattedNum} ${currencySymbol}`;
      } else if (pos === "left_with_space" || pos === "left-space") {
        return `${currencySymbol} ${formattedNum}`;
      } else {
        return `${currencySymbol}${formattedNum}`;
      }
    };

    // Calculate formatted price matching admin database misc setting currency
    let price = payload.price;
    if (!price || price === "Free (₹0.00)" || price === "Free") {
      price = `Free (${formatCurrency(0)})`;
    } else if (typeof price === "number" || (!isNaN(price) && !String(price).includes("Free") && !String(price).includes(currencySymbol))) {
      const num = Number(price);
      price = num === 0 ? `Free (${formatCurrency(0)})` : formatCurrency(num);
    } else if (typeof price === "string" && price.includes("₹") && currencySymbol !== "₹") {
      price = price.replace(/₹\s*0(\.00)?/g, formatCurrency(0));
    }

    // 2. Validate required recipient email
    if (!customerEmail || !customerEmail.includes("@")) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ success: false, error: "Valid customerEmail is required (e.g. user@example.com)" })
      };
    }

    // Determine environment mode: if isProduction is false use SANDBOX_SENDER, if true use PRODUCTION_SENDER
    const isProd = payload.isProduction !== undefined ? Boolean(payload.isProduction) : IS_PRODUCTION;
    const prodSender = process.env.PRODUCTION_SENDER || payload.productionSender || PRODUCTION_SENDER;
    const sandSender = process.env.SANDBOX_SENDER || payload.sandboxSender || SANDBOX_SENDER;
    const senderEmail = payload.senderEmail || (isProd ? prodSender : sandSender);
    const fromName = isProd ? `${softwareName} Team` : `${softwareName} Team [Sandbox]`;

    // 2b. Explicit rule: do not send notification emails to PRODUCTION_SENDER
    const excludedProd = (prodSender || "").trim().toLowerCase();
    if (excludedProd && customerEmail && customerEmail.trim().toLowerCase().includes(excludedProd)) {
      console.log(`[signup-lambda] Skipping dispatch to excluded address: ${customerEmail}`);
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
    const workspaceUrl = customWorkspaceUrl || (workspaceDisplay ? `https://${workspaceDisplay}` : "");

    // Modern enterprise HTML matching owner login email template
    const defaultHtml = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${softwareName} - Welcome &amp; Account Created</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
      <!-- Top Brand Accent Bar -->
      <div style="height: 5px; background: linear-gradient(90deg, #2563eb, #3b82f6, #06b6d4);"></div>

      <div style="padding: 28px 28px 24px;">
        ${!isProd ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:18px;text-align:center;letter-spacing:0.5px;">SES SANDBOX TEST MODE</div>' : ''}

        <!-- Header: Logo / Brand & Welcome Badge -->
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
              <span style="display: inline-block; background-color: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; padding: 5px 12px; border-radius: 20px;">
                🎉 Welcome Aboard
              </span>
            </td>
          </tr>
        </table>

        <!-- Greeting & Context -->
        <h2 style="color: #0f172a; font-size: 17px; font-weight: 600; margin: 0 0 12px; line-height: 1.4;">
          Welcome to ${softwareName}! Your Account is Ready
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 12px;">
          Hi <b>${customerName}</b>,
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
          Welcome to <b>${softwareName}</b>! Your restaurant owner account has been successfully created and your free plan is now active. You have full access to start setting up your digital menus, managing billing, staff, inventory, and restaurant operations seamlessly.
        </p>

        <!-- Plan Highlight Callout Box -->
        <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-left: 4px solid #2563eb; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0; font-size: 13px; color: #1e40af; line-height: 1.5;">
            <strong>🎁 Free Plan Assigned:</strong> Enjoy complimentary access to the <strong>${planName}</strong> for <strong>${duration}</strong> at <strong>${price}</strong> cost.
          </p>
        </div>

        <!-- Assigned Plan Details Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Assigned Plan Details
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 36%;">Software:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #1e40af; font-size: 13px;">${softwareName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Plan Name:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${planName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Duration:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${duration}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Price:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #16a34a; font-size: 13px;">${price}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Status:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #16a34a; font-size: 13px;">${status}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Valid Until:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #d97706; font-size: 13px;">${expiryDate}</td>
            </tr>
          </table>
        </div>

        <!-- Account & Workspace Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Your Account &amp; Workspace
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 36%;">Owner Name:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${customerName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Login Email:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${customerEmail}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Phone:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${phone}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Dedicated Workspace:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; font-size: 13px;">
                <a href="${workspaceUrl}" style="color: #2563eb; text-decoration: none;" target="_blank">${workspaceDisplay}</a>
              </td>
            </tr>
            ${referralcode ? `
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Referral Code:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${referralcode}</td>
            </tr>
            ` : ""}
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Registered At:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${signupTime}</td>
            </tr>
          </table>
        </div>

        <!-- Action Box: Launch Workspace -->
        <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0 0 10px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Ready to get started?</strong> Sign in to your dedicated restaurant workspace to start configuring your menus, tables, and staff accounts.
          </p>
          <a href="${workspaceUrl}" style="background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 10px 22px; border-radius: 5px; font-weight: 600; font-size: 13px; display: inline-block;" target="_blank">
            Access Your Restaurant Workspace &rarr;
          </a>
        </div>

        <!-- Quick Tips for Restaurant Owners -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0 0 8px; font-size: 12px; font-weight: 700; color: #334155; text-transform: uppercase; letter-spacing: 0.5px;">
            💡 Quick Setup Tips for Restaurant Owners
          </p>
          <ul style="margin: 0; padding-left: 18px; font-size: 12px; color: #475569; line-height: 1.6;">
            <li style="margin-bottom: 4px;"><strong>Create Staff Accounts:</strong> Set up manager, waiter, and kitchen cashier logins with distinct role permissions.</li>
            <li style="margin-bottom: 4px;"><strong>Upload Menu &amp; Categories:</strong> Add your items, categories, and taxes for fast POS billing.</li>
            <li style="margin-bottom: 4px;"><strong>Configure Floor &amp; Tables:</strong> Design your dining room layout to track orders and table occupancy in real time.</li>
            <li><strong>Keep Credentials Secure:</strong> Never share your restaurant owner credentials with staff; use dedicated employee roles instead.</li>
          </ul>
        </div>

        <!-- Footer -->
        <div style="border-top: 1px solid #e2e8f0; padding-top: 18px; font-size: 12px; color: #94a3b8; line-height: 1.6;">
          <p style="margin: 0 0 6px;">
            Questions or need help getting started? Contact our support team at <a href="mailto:${senderEmail}" style="color: #2563eb; text-decoration: none;">${senderEmail}</a>.
          </p>
          <p style="margin: 0;">
            Automated onboarding notification generated by <b>${softwareName}</b>.<br />
            &copy; ${new Date().getFullYear()} ${softwareName}. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;

    // Plain text email fallback
    const defaultText = `Hello ${customerName},

Welcome to ${softwareName}! Your restaurant owner account has been successfully created and your free plan is now active.

Assigned Free Plan Details:
- Software: ${softwareName}
- Plan Name: ${planName}
- Duration: ${duration}
- Price: ${price}
- Status: ${status}
- Valid Until: ${expiryDate}

Your Account & Workspace Details:
- Owner Name: ${customerName}
- Login Email: ${customerEmail}
- Phone: ${phone}
- Dedicated Workspace: ${workspaceDisplay} (${workspaceUrl})
${referralcode ? `- Referral Code: ${referralcode}\n` : ""}- Registered At: ${signupTime}

============================================================
READY TO GET STARTED?
Sign in to your dedicated restaurant workspace:
${workspaceUrl}
============================================================

Quick Setup Tips for Restaurant Owners:
1. Create separate staff logins for waiters, kitchen, and managers.
2. Upload menu items and configure pricing.
3. Set up dining tables and layout.
4. Keep owner login credentials secure.

Need assistance? Contact support at: ${senderEmail}

Automated onboarding notification sent by ${softwareName}.
(c) ${new Date().getFullYear()} ${softwareName}. All rights reserved.
`;

    const htmlContent = payload.html || defaultHtml;
    const textContent = payload.text || defaultText;
    const emailSubject = payload.subject || `Welcome to ${softwareName}! Your Account & Free Plan are Ready 🚀`;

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
      // Primary attempt
      const response = await ses.send(new SendEmailCommand(buildSesParams(senderEmail, customerEmail)));
      console.log("SES send success, MessageId:", response.MessageId);

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ success: true, messageId: response.MessageId, mode: isProd ? "production" : "sandbox" })
      };
    } catch (primaryError) {
      console.warn("Primary SES send failed:", primaryError.message);

      // Automatic Sandbox Fallback: If identity error occurs in sandbox mode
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
