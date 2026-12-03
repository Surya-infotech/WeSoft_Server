"use strict";

const Admin = require("../models/UserType/admin-model");
const MiscSetting = require("../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../models/AdminPanel/System/Setting/currency-model");

/**
 * Format plan duration string (e.g., "14 Days", "1 Month").
 * @param {string} duration - Duration unit
 * @param {number|string} [durationValue=1] - Numeric duration value
 * @returns {string}
 */
function formatPlanDuration(duration, durationValue = 1) {
  const val = parseInt(durationValue, 10) || 1;
  if (!duration) return `${val} Month${val > 1 ? "s" : ""}`;

  const unit = String(duration).trim().toLowerCase().replace(/s$/, "");
  const capitalized = unit.charAt(0).toUpperCase() + unit.slice(1);
  return `${val} ${capitalized}${val > 1 ? "s" : ""}`;
}

/**
 * Resolve admin misc setting currency details from the central database.
 * @param {Object} db - Central Admin DB connection (req.db)
 * @returns {Promise<{currencysymbol: string, currencyposition: string, decimal: number, thousandseparator: string, decimalseparator: string, currency: string}|null>}
 */
async function resolveAdminCurrency(db) {
  if (!db) return null;
  try {
    const MiscSettingModel = MiscSetting(db);
    const miscSetting = await MiscSettingModel.findOne().lean();
    if (!miscSetting || !miscSetting.currencyid) return null;

    const CurrencyModel = Currency(db);
    const currency = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid }).lean();
    return currency || null;
  } catch (err) {
    console.warn("[signup-email] Could not resolve admin currency:", err.message || err);
    return null;
  }
}

/**
 * Format currency amount using currency configuration.
 * @param {number|string} amount
 * @param {Object} [currencyConfig]
 * @returns {string} e.g. "$0.00", "0.00$", "₹0.00"
 */
function formatCurrencyAmount(amount, currencyConfig) {
  const symbol = currencyConfig?.currencysymbol || "$";
  const position = (currencyConfig?.currencyposition || "left").toLowerCase();
  const decimal = currencyConfig?.decimal !== undefined ? Number(currencyConfig.decimal) : 2;
  const thousandSeparator = currencyConfig?.thousandseparator || ",";
  const decimalSeparator = currencyConfig?.decimalseparator || ".";

  const num = Number(amount) || 0;
  const parts = num.toFixed(decimal).split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, thousandSeparator);
  const formattedNum = parts.join(decimalSeparator);

  if (position === "right") {
    return `${formattedNum}${symbol}`;
  } else if (position === "right_with_space" || position === "right-space") {
    return `${formattedNum} ${symbol}`;
  } else if (position === "left_with_space" || position === "left-space") {
    return `${symbol} ${formattedNum}`;
  } else {
    // default "left"
    return `${symbol}${formattedNum}`;
  }
}

/**
 * Format plan price string for display in emails.
 * e.g., if price is 0 => "Free ($0.00)" (or configured currency format)
 * if price is > 0 => "$49.00"
 * @param {number|string} rawPrice
 * @param {Object} [currencyConfig]
 * @returns {string}
 */
function formatPlanPriceString(rawPrice, currencyConfig) {
  const num = Number(rawPrice) || 0;
  const formatted = formatCurrencyAmount(num, currencyConfig);
  if (num === 0) {
    return `Free (${formatted})`;
  }
  return formatted;
}

/**
 * Format date-time for user-friendly display in email notifications.
 * @param {Date|string|number} [dateInput]
 * @param {string} [timeZone]
 * @returns {string}
 */
function formatSignupDateTime(dateInput, timeZone = "Asia/Kolkata") {
  try {
    const date = dateInput ? new Date(dateInput) : new Date();
    return date.toLocaleString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "short",
      timeZone: timeZone || "Asia/Kolkata",
    });
  } catch {
    return new Date().toUTCString();
  }
}

/**
 * Build a clean, modern, responsive HTML email template for Owner Account Signup confirmation.
 * Follows the light-themed card styling of SavoryOps email lambdas.
 * @param {Object} details
 * @returns {string} HTML string
 */
function generateOwnerSignupWelcomeEmailHtml(details) {
  const {
    ownerName = "Restaurant Owner",
    ownerEmail = "",
    phone = "—",
    subdomain = "",
    referralcode = "",
    planName = "Free Plan",
    duration = "14 Days",
    expiryDate = "—",
    price = "Free ($0.00)",
    status = "Active",
    signupTime = new Date().toUTCString(),
    senderEmail = "",
    isProd = false,
    workspaceDisplay: explicitWorkspaceDisplay,
  } = details;

  const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
  const workspaceDisplay = explicitWorkspaceDisplay || (subdomain && domainName ? `${subdomain}.${domainName}` : subdomain);
  const workspaceUrl = workspaceDisplay ? `https://${workspaceDisplay}` : "";

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SavoryOps - Welcome &amp; Account Created</title>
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
                SavoryOps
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
          Welcome to SavoryOps! Your Account is Ready
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 12px;">
          Hi <b>${ownerName}</b>,
        </p>
        <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
          Welcome to <b>SavoryOps</b>! Your restaurant owner account has been successfully created and your free plan is now active. You have full access to start setting up your digital menus, managing billing, staff, inventory, and restaurant operations seamlessly.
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
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #1e40af; font-size: 13px;">SavoryOps</td>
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
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${ownerName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Login Email:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${ownerEmail}</td>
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
            Automated onboarding notification generated by <b>SavoryOps</b>.<br />
            &copy; ${new Date().getFullYear()} SavoryOps. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Build a clean, modern HTML email template for Super Admin alerting them of new owner registration.
 * @param {Object} details
 * @returns {string} HTML string
 */
function generateAdminNewOwnerNotificationEmailHtml(details) {
  const {
    ownerName = "New Owner",
    ownerEmail = "",
    phone = "—",
    subdomain = "",
    planName = "Free Plan",
    duration = "14 Days",
    expiryDate = "—",
    price = "Free (₹0.00)",
    status = "Active",
    signupTime = new Date().toUTCString(),
    ipAddress = "Unknown",
    device = "Unknown",
    isProd = false,
    workspaceDisplay: explicitWorkspaceDisplay,
  } = details;

  const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
  const workspaceDisplay = explicitWorkspaceDisplay || (subdomain && domainName ? `${subdomain}.${domainName}` : subdomain);
  const workspaceUrl = workspaceDisplay ? `https://${workspaceDisplay}` : "";

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SavoryOps - New Owner Registration Alert</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; padding: 24px 12px; color: #1e293b; margin: 0;">
    <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 10px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
      <!-- Top Brand Accent Bar -->
      <div style="height: 5px; background: linear-gradient(90deg, #2563eb, #3b82f6, #06b6d4);"></div>

      <div style="padding: 28px 28px 24px;">
        ${!isProd ? '<div style="background:#edf2f7;border:1px dashed #718096;color:#4a5568;padding:6px 12px;border-radius:4px;font-size:11px;font-weight:bold;margin-bottom:18px;text-align:center;letter-spacing:0.5px;">SES SANDBOX TEST MODE</div>' : ''}

        <!-- Header: Logo / Brand & Admin Badge -->
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 22px;">
          <tr>
            <td style="vertical-align: middle;">
              <h1 style="margin: 0; font-size: 22px; font-weight: 700; color: #1e40af; letter-spacing: -0.3px;">
                SavoryOps
              </h1>
              <p style="margin: 2px 0 0; font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.8px;">
                Super Admin Console Alert
              </p>
            </td>
            <td style="text-align: right; vertical-align: middle;">
              <span style="display: inline-block; background-color: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; padding: 5px 12px; border-radius: 20px;">
                🔔 New Registration
              </span>
            </td>
          </tr>
        </table>

        <!-- Greeting & Context -->
        <h2 style="color: #0f172a; font-size: 17px; font-weight: 600; margin: 0 0 12px; line-height: 1.4;">
          New Restaurant Owner Registration
        </h2>
        <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px;">
          A new restaurant owner has just signed up for <b>SavoryOps</b>. Below are their registration details and assigned free plan.
        </p>

        <!-- Notification Banner -->
        <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #16a34a; border-radius: 6px; padding: 14px 16px; margin-bottom: 22px;">
          <p style="margin: 0; font-size: 13px; color: #166534; line-height: 1.5;">
            <strong>New Account:</strong> <b>${ownerName}</b> (<code>${ownerEmail}</code>) registered and was automatically assigned the <strong>${planName}</strong>.
          </p>
        </div>

        <!-- Owner Information Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Owner Information
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 36%;">Full Name:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${ownerName}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Email Address:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #1e40af; font-size: 13px;">${ownerEmail}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Phone Number:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${phone}</td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Workspace:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; font-size: 13px;">
                <a href="${workspaceUrl}" style="color: #2563eb; text-decoration: none;" target="_blank">${workspaceDisplay}</a>
              </td>
            </tr>
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Signup Timestamp:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${signupTime}</td>
            </tr>
            ${ipAddress && ipAddress !== "Unknown" ? `
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">IP Address:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px; font-family: monospace;">${ipAddress}</td>
            </tr>
            ` : ""}
            ${device && device !== "Unknown" ? `
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Device / Browser:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #0f172a; font-size: 13px;">${device}</td>
            </tr>
            ` : ""}
          </table>
        </div>

        <!-- Assigned Plan Card -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px 20px; margin-bottom: 22px;">
          <h3 style="color: #1e293b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; font-weight: 700;">
            Assigned Free Plan
          </h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr style="border-bottom: 1px solid #edf2f7;">
              <td style="padding: 9px 0; color: #64748b; font-size: 13px; width: 36%;">Plan Name:</td>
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
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Expiry Date:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #d97706; font-size: 13px;">${expiryDate}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #64748b; font-size: 13px;">Plan Status:</td>
              <td style="padding: 9px 0; text-align: right; font-weight: 600; color: #16a34a; font-size: 13px;">${status}</td>
            </tr>
          </table>
        </div>

        <!-- Footer -->
        <div style="border-top: 1px solid #e2e8f0; padding-top: 18px; font-size: 12px; color: #94a3b8; line-height: 1.6;">
          <p style="margin: 0;">
            Automated Super Admin notification generated by <b>SavoryOps</b> Core Platform.<br />
            &copy; ${new Date().getFullYear()} SavoryOps. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

/**
 * Resolve super admin emails from the database, general settings, or environment variables.
 * In SES Sandbox mode, only verified addresses (like SANDBOX_SENDER) can receive emails.
 * Dispatching to unverified DB admins in sandbox causes SES to fail and redirect to SANDBOX_SENDER,
 * resulting in duplicate notifications if both are targeted.
 * @param {Object} [db]
 * @returns {Promise<string[]>}
 */
async function resolveSuperAdminEmails(db) {
  const isProduction = process.env.IS_PRODUCTION === "true";
  const prodSender = process.env.PRODUCTION_SENDER ? process.env.PRODUCTION_SENDER.trim().toLowerCase() : "";
  const sandSender = process.env.SANDBOX_SENDER ? process.env.SANDBOX_SENDER.trim().toLowerCase() : "";
  const isExcludedSender = (email) => Boolean(prodSender) && String(email || "").trim().toLowerCase().includes(prodSender);

  // In SES Sandbox mode, unverified addresses cannot receive SES emails
  // and trigger SES rejection which the Lambda redirects to SANDBOX_SENDER.
  // To prevent duplicate delivery to SANDBOX_SENDER, route exclusively to SANDBOX_SENDER in sandbox mode.
  if (!isProduction && sandSender && sandSender.includes("@") && !isExcludedSender(sandSender)) {
    return [sandSender];
  }

  const adminEmails = new Set();

  if (db) {
    try {
      const AdminModel = Admin(db);
      const admins = await AdminModel.find({}, "email").lean();
      for (const adm of admins) {
        if (adm.email && adm.email.includes("@")) {
          adminEmails.add(adm.email.trim().toLowerCase());
        }
      }
    } catch (err) {
      console.warn("[signup-email] Could not fetch admins from db:", err.message || err);
    }
  }

  const excludedEmails = new Set();
  if (prodSender) excludedEmails.add(prodSender);

  const finalAdminEmails = Array.from(adminEmails).filter((email) => {
    if (!email) return false;
    const clean = email.trim().toLowerCase();
    return !excludedEmails.has(clean) && !isExcludedSender(clean);
  });

  // Fallback if no admin emails were found in DB
  if (finalAdminEmails.length === 0) {
    if (isProduction && prodSender) {
      finalAdminEmails.push(prodSender);
    } else if (sandSender) {
      finalAdminEmails.push(sandSender);
    }
  }

  return Array.from(new Set(finalAdminEmails));
}


/**
 * Send an email payload via the configured AWS Lambda Function URL.
 * @param {Object} payload
 * @returns {Promise<{success: boolean, data?: any, error?: any, status?: number}>}
 */
async function sendEmailViaLambda(payload) {
  const lambdaUrl = process.env.SIGNUP_EMAIL_LAMBDA_URL || process.env.SUBSCRIPTION_EMAIL_LAMBDA_URL || process.env.LOGIN_EMAIL_LAMBDA_URL;

  if (!lambdaUrl) {
    console.warn("[signup-email] No Lambda URL configured in .env. Skipping email dispatch.");
    return { success: false, message: "Lambda URL not configured" };
  }

  const isProduction = process.env.IS_PRODUCTION === "true";
  const prodSender = process.env.PRODUCTION_SENDER;
  const sandSender = process.env.SANDBOX_SENDER;
  const senderEmail = isProduction ? prodSender : sandSender;
  const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");

  const fullPayload = {
    softwareName: "SavoryOps",
    isProduction,
    senderEmail,
    productionSender: prodSender,
    sandboxSender: sandSender,
    domainName,
    ...payload,
  };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    const response = await fetch(lambdaUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(fullPayload),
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
      console.error(`[signup-email] Lambda returned status ${response.status}:`, responseData);
      return {
        success: false,
        status: response.status,
        error: responseData,
      };
    }

    return { success: true, data: responseData };
  } catch (error) {
    if (error.name === "AbortError") {
      console.error("[signup-email] Request to Lambda timed out after 10 seconds.");
    } else {
      console.error("[signup-email] Error invoking Lambda Function URL:", error.message || error);
    }
    return { success: false, error: error.message || error };
  }
}

/**
 * Dispatch welcome email to new owner and notification email to super admin(s).
 * Safely invoked asynchronously without blocking the signup HTTP response.
 *
 * @param {Object} options
 * @param {Object} options.newOwner - Created owner document or data
 * @param {Object} [options.planDetails] - Free plan details (planName, duration, expiryDate, price)
 * @param {Object} [options.clientInfo] - Client metadata (ipAddress, device, browserDetails, location)
 * @param {Object} [options.db] - Central database connection (req.db)
 * @param {string} [options.timeZone] - Timezone for formatting
 * @returns {Promise<{ownerResult: any, adminResults: any[]}>}
 */
async function dispatchOwnerSignupEmails(options = {}) {
  const {
    newOwner = {},
    planDetails = {},
    clientInfo = {},
    db,
    timeZone = "Asia/Kolkata",
    usedreferralcode: rawUsedReferralCode = "",
  } = options;

  const ownerName = [newOwner.ownerfirstname, newOwner.ownerlastname].filter(Boolean).join(" ") || "Restaurant Owner";
  const signupTime = formatSignupDateTime(newOwner.createdAt || new Date(), timeZone);

  const ownerEmail = newOwner.email;
  const phone = newOwner.phone || "—";
  const subdomain = newOwner.subdomain || "";
  const referralcode = newOwner.referralcode || "";
  const usedreferralcode = (rawUsedReferralCode || newOwner.usedreferralcode || "").trim();

  const isProd = process.env.IS_PRODUCTION === "true";
  const senderEmail = isProd ? process.env.PRODUCTION_SENDER : process.env.SANDBOX_SENDER;

  const domainName = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
  const workspaceDisplay = subdomain && domainName ? `${subdomain}.${domainName}` : (subdomain || domainName);

  // Resolve admin currency settings from misc setting
  const adminCurrency = await resolveAdminCurrency(db);

  const planName = planDetails.planName || "Free Starter Plan";
  const duration = planDetails.duration || "14 Days";
  const expiryDate = planDetails.expiryDate || "—";
  let price = planDetails.price;
  if (!price || price === "Free (₹0.00)" || price === "Free" || price === 0 || price === "0") {
    price = formatPlanPriceString(0, adminCurrency);
  } else if (typeof price === "number" || (!isNaN(price) && !String(price).includes("Free"))) {
    price = formatPlanPriceString(price, adminCurrency);
  } else if (typeof price === "string" && price.includes("₹") && adminCurrency?.currencysymbol && adminCurrency.currencysymbol !== "₹") {
    const zeroFormatted = formatCurrencyAmount(0, adminCurrency);
    price = price.replace(/₹\s*0(\.00)?/g, zeroFormatted);
  }
  const status = planDetails.status || "Active";

  const {
    ipAddress = "Unknown",
    device = "Unknown",
    browserDetails = "Unknown",
    location = "Unknown",
  } = clientInfo;

  // 1. Dispatch Owner Welcome Email
  const ownerHtml = generateOwnerSignupWelcomeEmailHtml({
    ownerName,
    ownerEmail,
    phone,
    subdomain,
    referralcode,
    planName,
    duration,
    expiryDate,
    price,
    status,
    signupTime,
    senderEmail,
    isProd,
  });

  const ownerPlainText = `Hello ${ownerName},

Welcome to SavoryOps! Your restaurant owner account has been successfully created and your free plan is now active.

Assigned Free Plan Details:
- Software: SavoryOps
- Plan Name: ${planName}
- Duration: ${duration}
- Price: ${price}
- Status: ${status}
- Valid Until: ${expiryDate}

Account & Workspace Details:
- Owner Name: ${ownerName}
- Login Email: ${ownerEmail}
- Phone: ${phone}
- Dedicated Workspace: ${workspaceDisplay}${workspaceDisplay ? ` (https://${workspaceDisplay})` : ""}
${referralcode ? `- Referral Code: ${referralcode}\n` : ""}- Registered At: ${signupTime}

============================================================
READY TO GET STARTED?
Sign in to your dedicated restaurant workspace:
${workspaceDisplay ? `https://${workspaceDisplay}` : ""}
============================================================

Quick Setup Tips for Restaurant Owners:
1. Create separate staff logins for waiters, kitchen, and managers.
2. Upload menu items and configure pricing.
3. Set up dining tables and layout.
4. Keep owner login credentials secure.

Need assistance? Contact support at: ${senderEmail}

Automated onboarding notification sent by SavoryOps.
(c) ${new Date().getFullYear()} SavoryOps. All rights reserved.
`;

  const ownerPromise = sendEmailViaLambda({
    customerEmail: ownerEmail,
    customerName: ownerName,
    to: ownerEmail,
    ownerEmail,
    ownerName,
    phone,
    subdomain,
    referralcode,
    planName,
    duration,
    expiryDate,
    price,
    currencySymbol: adminCurrency?.currencysymbol || "$",
    currencyPosition: adminCurrency?.currencyposition || "left",
    decimal: adminCurrency?.decimal ?? 2,
    thousandSeparator: adminCurrency?.thousandseparator || ",",
    decimalSeparator: adminCurrency?.decimalseparator || ".",
    currency: adminCurrency?.currency || "USD",
    status,
    signupTime,
    subject: `Welcome to SavoryOps! Your Account & Free Plan are Ready 🚀`,
    html: ownerHtml,
    text: ownerPlainText,
  }).then((res) => {
    if (!res.success) {
      console.warn(`[signup-email] Failed to send welcome email to owner ${ownerEmail}:`, res.error || res.message);
    }
    return res;
  }).catch((err) => {
    console.error(`[signup-email] Exception sending welcome email to owner ${ownerEmail}:`, err);
    return { success: false, error: err.message || err };
  });

  // 2. Dispatch Super Admin Notification Email(s)
  const adminPromise = (async () => {
    const allAdminEmails = await resolveSuperAdminEmails(db);
    const prodSenderLower = (process.env.PRODUCTION_SENDER || "").trim().toLowerCase();
    // Explicitly do not send super admin alert to PRODUCTION_SENDER and deduplicate
    const adminEmails = Array.from(
      new Set(
        (allAdminEmails || [])
          .filter((email) => email && !(prodSenderLower && email.toLowerCase().includes(prodSenderLower)))
          .map((email) => email.trim().toLowerCase())
      )
    );

    if (!adminEmails || adminEmails.length === 0) {
      console.warn("[signup-email] No super admin emails resolved. Skipping admin notification.");
      return [];
    }

    const adminHtml = generateAdminNewOwnerNotificationEmailHtml({
      ownerName,
      ownerEmail,
      phone,
      subdomain,
      referralcode,
      usedreferralcode,
      planName,
      duration,
      expiryDate,
      price,
      status,
      signupTime,
      ipAddress,
      device,
      browserDetails,
      location,
      senderEmail,
      isProd,
    });

    const adminPlainText = `Hello Super Admin,

A new restaurant owner account has signed up on SavoryOps.

Owner Details:
- Name: ${ownerName}
- Email: ${ownerEmail}
- Phone: ${phone}
- Workspace: ${workspaceDisplay ? `https://${workspaceDisplay}` : ""}
- Signup Time: ${signupTime}
- IP Address: ${ipAddress}
- Device: ${device}

Assigned Free Plan Details:
- Plan Name: ${planName}
- Duration: ${duration}
- Price: ${price}
- Expiry Date: ${expiryDate}
- Status: ${status}

SavoryOps Admin System
`;

    const adminDispatches = adminEmails.map((adminEmail) =>
      sendEmailViaLambda({
        customerEmail: adminEmail,
        customerName: "Super Admin",
        to: adminEmail,
        subject: `New Owner Registration: ${ownerName} (${workspaceDisplay})`,
        html: adminHtml,
        text: adminPlainText,
      }).then((res) => {
        if (!res.success) {
          console.warn(`[signup-email] Failed to send super admin alert to ${adminEmail}:`, res.error || res.message);
        }
        return { adminEmail, ...res };
      }).catch((err) => {
        console.error(`[signup-email] Exception sending super admin alert to ${adminEmail}:`, err);
        return { adminEmail, success: false, error: err.message || err };
      })
    );

    const settled = await Promise.allSettled(adminDispatches);
    return settled.map((r) => (r.status === "fulfilled" ? r.value : { success: false, error: r.reason }));
  })();

  const [ownerResult, adminResults] = await Promise.allSettled([ownerPromise, adminPromise]);

  return {
    ownerResult: ownerResult.status === "fulfilled" ? ownerResult.value : { success: false, error: ownerResult.reason },
    adminResults: adminResults.status === "fulfilled" ? adminResults.value : [],
  };
}

module.exports = {
  dispatchOwnerSignupEmails,
  formatPlanDuration,
  formatCurrencyAmount,
  formatPlanPriceString,
  resolveAdminCurrency,
};
