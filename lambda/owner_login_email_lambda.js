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
      loginTime = payload.loginTime || new Date().toUTCString(),
      ipAddress = payload.ipAddress || payload.ip || "Unknown",
      device = payload.device || "Unknown",
      browserDetails = payload.browserDetails || payload.browser || payload.userAgent || "Unknown",
      location = payload.location || payload.clientLocation || "Unknown",
      subdomain = payload.subdomain || "",
      workspaceUrl: customWorkspaceUrl,
      resetPasswordUrl: customResetPasswordUrl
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
    const fromName = isProd ? `${softwareName} Security` : `${softwareName} Security [Sandbox]`;

    // 2b. Explicit rule: do not send notification emails to PRODUCTION_SENDER
    const excludedProd = (prodSender || "").trim().toLowerCase();
    if (excludedProd && customerEmail && customerEmail.trim().toLowerCase().includes(excludedProd)) {
      console.log(`[login-lambda] Skipping dispatch to excluded address: ${customerEmail}`);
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
    const websiteDomain = (process.env.WEBSITE_DOMAIN_NAME || payload.websiteDomain || "").replace(/\.$/, "");
    const workspaceDisplay = subdomain && domainName ? `${subdomain}.${domainName}` : (domainName || subdomain || "");
    const workspaceUrl = customWorkspaceUrl || (workspaceDisplay ? `https://${workspaceDisplay}` : "");
    const resetPasswordUrl = customResetPasswordUrl || (websiteDomain ? `https://website.${websiteDomain}/signin` : "");

    // 3. Security alert email HTML template with enterprise styling
    const htmlTemplate = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${softwareName} - Security Alert: Owner Login</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
      <!-- Top Brand Accent Bar -->
      <div style="height: 5px; background: linear-gradient(90deg, #2563eb, #3b82f6, #06b6d4);"></div>

      <div style="padding: 28px 28px 24px;">
        ${!isProd ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:18px;text-align:center;letter-spacing:0.5px;">SES SANDBOX TEST MODE</div>' : ''}

        <!-- Header: Logo / Brand & Alert Badge -->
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
                🛡️ Security Alert
              </span>
            </td>
          </tr>
        </table>

        <!-- Greeting & Context -->
        <h2 style="color: #0f172a; font-size: 17px; font-weight: 600; margin: 0 0 12px; line-height: 1.4;">
          New Sign-In to Your Owner Account
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 12px;">
          Hi <b>${customerName}</b>,
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
          We detected a new sign-in to your <b>${softwareName}</b> restaurant owner account. Please review the session details below to verify that this was authorized by you.
        </p>

        <!-- Session Activity Details Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Session Activity Details
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 36%;">Account Email:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${customerEmail}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Dedicated Workspace:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; font-size: 13px;">
                <a href="${workspaceUrl}" style="color: #2563eb; text-decoration: none;" target="_blank">${workspaceDisplay}</a>
              </td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Date &amp; Time:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${loginTime}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">IP Address:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${ipAddress}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Device / System:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${device}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Browser / Client:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; max-width: 250px; word-break: break-word;">${browserDetails}</td>
            </tr>
            ${location && location !== "Unknown" ? `
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Approximate Location:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${location}</td>
            </tr>
            ` : ""}
          </table>
        </div>

        <!-- Action Box 1: Was this you? -->
        <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; border-radius: 6px; padding: 14px 16px; margin-bottom: 16px;">
          <p style="margin: 0 0 10px; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>Was this you?</strong> If you recently signed in, you are all set. No further action is required.
          </p>
          <a href="${workspaceUrl}" style="background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 8px 18px; border-radius: 5px; font-weight: 600; font-size: 13px; display: inline-block;" target="_blank">
            Open Restaurant Dashboard &rarr;
          </a>
        </div>

        <!-- Action Box 2: Didn't log in? -->
        <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-left: 4px solid #ea580c; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0 0 10px; font-size: 13px; color: #9a3412; line-height: 1.5;">
            <strong>Didn't log in?</strong> If you do not recognize this device or location, someone else may have gained access to your owner credentials. We strongly advise resetting your password immediately:
          </p>
          <a href="${resetPasswordUrl}" style="background-color: #ea580c; color: #ffffff; text-decoration: none; padding: 8px 18px; border-radius: 5px; font-weight: 600; font-size: 13px; display: inline-block;" target="_blank">
            Reset Your Password Immediately &rarr;
          </a>
        </div>

        <!-- Security Best Practices Checklist -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0 0 8px; font-size: 12px; font-weight: 700; color: #334155; text-transform: uppercase; letter-spacing: 0.5px;">
            💡 Quick Security Tips for Restaurant Owners
          </p>
          <ul style="margin: 0; padding-left: 18px; font-size: 12px; color: #475569; line-height: 1.6;">
            <li style="margin-bottom: 4px;">Never share your restaurant owner credentials with staff; create separate employee accounts instead.</li>
            <li style="margin-bottom: 4px;">Sign out of your workspace after using shared restaurant billing or POS terminals.</li>
            <li>Use a unique, high-strength password for your owner account.</li>
          </ul>
        </div>

        <!-- Footer -->
        <div style="border-top: 1px solid #e2e8f0; padding-top: 18px; font-size: 12px; color: #94a3b8; line-height: 1.6;">
          <p style="margin: 0 0 6px;">
            Questions or security concerns? Contact our support team at <a href="mailto:${senderEmail}" style="color: #2563eb; text-decoration: none;">${senderEmail}</a>.
          </p>
          <p style="margin: 0;">
            Automated security notification generated by <b>${softwareName}</b> Core Security.<br />
            &copy; ${new Date().getFullYear()} ${softwareName}. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;

    // Plain text email fallback
    const defaultText = `Hello ${customerName},

SECURITY ALERT: New Sign-In to Your ${softwareName} Owner Account

Your ${softwareName} restaurant owner account was recently logged into. Here are the details of this login activity:

- Account: ${customerEmail}
- Dedicated Workspace: ${workspaceDisplay} (${workspaceUrl})
- Date & Time: ${loginTime}
- IP Address: ${ipAddress}
- Device / System: ${device}
- Browser / Client: ${browserDetails}
- Location: ${location}

============================================================
RECOGNIZE THIS ACTIVITY?
If you recently signed in, no further action is required.
Access your restaurant dashboard: ${workspaceUrl}

DIDN'T SIGN IN?
If you did not log in or do not recognize this activity, please reset your password immediately to protect your restaurant data:
${resetPasswordUrl}
============================================================

Security Best Practices:
1. Never share owner credentials with employees or staff.
2. Sign out when using shared POS terminals or devices.
3. Keep your account password strong and unique.

Need assistance? Contact support at: ${senderEmail}

Automated security notification sent by ${softwareName}.
(c) ${new Date().getFullYear()} ${softwareName}. All rights reserved.
`;

    const htmlContent = payload.html || htmlTemplate;
    const textContent = payload.text || defaultText;
    const emailSubject = payload.subject || `Security Alert: New Sign-In to Your ${softwareName} Owner Account 🛡️`;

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
