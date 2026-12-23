const moment = require("moment-timezone");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const Customer = require("../models/UserType/customer-model");
const CustomerDateTime = require("../models/Customer/Setting/datetime-model");

const DEFAULT_CUSTOMER_DATETIME = {
  dateformat: "DD/MM/YYYY",
  timeformat: "hh:mm A",
  timezone: "Asia/Kolkata",
};

const WALL_TIME_PARSE_FORMATS = [
  "hh:mm:ss A",
  "h:mm:ss A",
  "hh:mm A",
  "h:mm A",
  "HH:mm:ss",
  "H:mm:ss",
  "HH:mm",
  "H:mm",
  "hh:mm:ssa",
  "h:mm:ssa",
  "hh:mma",
  "h:mma",
];

/**
 * Normalizes Java/Flutter-style date format tokens into moment.js uppercase tokens.
 */
const normalizeMomentDateFormat = (fmt) => {
  if (!fmt || typeof fmt !== "string") return DEFAULT_CUSTOMER_DATETIME.dateformat;
  return fmt
    .trim()
    .replace(/yyyy/g, "YYYY")
    .replace(/yy/g, "YY")
    .replace(/dd/g, "DD") || DEFAULT_CUSTOMER_DATETIME.dateformat;
};

/**
 * Resolves a valid DateTime settings object ({ dateformat, timeformat, timezone })
 * from CustomerDB's DateTime collection for the specified customer.
 */
const resolveCustomerDateTimeSettings = async (customerOrId = null, existingCustomerDb = null) => {
  const resolved = { ...DEFAULT_CUSTOMER_DATETIME };
  try {
    let customerDb = existingCustomerDb || getCustomerDBConnection();
    if (!customerDb) {
      await connectCustomerDB();
      customerDb = getCustomerDBConnection();
    }
    if (!customerDb) return resolved;

    let numericCustomerId = null;
    if (customerOrId && typeof customerOrId === "object") {
      if (customerOrId.customerid != null && Number.isFinite(Number(customerOrId.customerid))) {
        numericCustomerId = Number(customerOrId.customerid);
      } else if (customerOrId._id) {
        const cust = await Customer(customerDb).findOne({ _id: customerOrId._id }).select("customerid").lean();
        if (cust && Number.isFinite(Number(cust.customerid))) {
          numericCustomerId = Number(cust.customerid);
        }
      }
    } else if (customerOrId != null && customerOrId !== "") {
      if (Number.isFinite(Number(customerOrId))) {
        numericCustomerId = Number(customerOrId);
      } else {
        const cust = await Customer(customerDb).findOne({ _id: customerOrId }).select("customerid").lean();
        if (cust && Number.isFinite(Number(cust.customerid))) {
          numericCustomerId = Number(cust.customerid);
        }
      }
    }

    if (numericCustomerId != null) {
      const DateTimeModel = CustomerDateTime(customerDb);
      const dt = await DateTimeModel.findOne({ customerid: numericCustomerId }).lean();
      if (dt) {
        if (dt.dateformat || dt.dateFormat) {
          resolved.dateformat = normalizeMomentDateFormat(dt.dateformat || dt.dateFormat);
        }
        if (dt.timeformat || dt.timeFormat) {
          resolved.timeformat = String(dt.timeformat || dt.timeFormat).trim() || resolved.timeformat;
        }
        const rawTz = String(dt.timezone || dt.timeZone || "").trim();
        if (rawTz && moment.tz.zone(rawTz)) {
          resolved.timezone = rawTz;
        }
      }
    }
  } catch (err) {
    console.warn("Unable to resolve customer datetime settings:", err?.message || err);
  }
  return resolved;
};

const getValidatedSettings = (settings = DEFAULT_CUSTOMER_DATETIME) => {
  const tzRaw = String(settings?.timezone || settings?.timeZone || "").trim();
  const timezone = tzRaw && moment.tz.zone(tzRaw) ? tzRaw : DEFAULT_CUSTOMER_DATETIME.timezone;
  const dateformat = normalizeMomentDateFormat(settings?.dateformat || settings?.dateFormat);
  const timeformat = String(settings?.timeformat || settings?.timeFormat || DEFAULT_CUSTOMER_DATETIME.timeformat).trim()
    || DEFAULT_CUSTOMER_DATETIME.timeformat;
  return { dateformat, timeformat, timezone };
};

/**
 * Formats an ISO/Date timestamp in the customer's timezone, date format, and optional time format.
 */
const formatTimestampByCustomerSettings = (value, settings = DEFAULT_CUSTOMER_DATETIME, includeTime = false) => {
  if (!value) return "";
  const m = moment(value);
  if (!m.isValid()) return String(value);
  const { dateformat, timeformat, timezone } = getValidatedSettings(settings);
  const formatStr = includeTime ? `${dateformat} ${timeformat}` : dateformat;
  return m.tz(timezone).format(formatStr);
};

/**
 * Formats a calendar date string (e.g. "YYYY-MM-DD") according to customer dateformat without shifting days across timezones.
 */
const formatCalendarDateByCustomerSettings = (dateStr, settings = DEFAULT_CUSTOMER_DATETIME) => {
  if (!dateStr) return "";
  const trimmed = String(dateStr).trim();
  const { dateformat } = getValidatedSettings(settings);

  if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(trimmed)) {
    const parsed = moment(trimmed, ["YYYY-MM-DD", "YYYY/MM/DD"], true);
    if (parsed.isValid()) return parsed.format(dateformat);
  }

  return formatTimestampByCustomerSettings(trimmed, settings, false);
};

/**
 * Formats a wall-clock time string (e.g. "07:00 PM" or "19:00") using customer timeformat without shifting across timezones.
 */
const formatWallTimeByCustomerSettings = (timeStr, settings = DEFAULT_CUSTOMER_DATETIME) => {
  if (!timeStr) return "";
  const trimmed = String(timeStr).trim();
  const { timeformat, timezone } = getValidatedSettings(settings);

  const strict = moment(trimmed, WALL_TIME_PARSE_FORMATS, true);
  if (strict.isValid()) return strict.format(timeformat);

  const loose = moment(trimmed, WALL_TIME_PARSE_FORMATS, false);
  if (loose.isValid()) return loose.format(timeformat);

  const m = moment(trimmed);
  if (m.isValid()) return m.tz(timezone).format(timeformat);

  return String(timeStr);
};

/**
 * Attaches backend-formatted reservation date/time/status-log strings and dateTimeSettings onto a reservation payload.
 */
const attachReservationDateTime = (resDoc, settings = DEFAULT_CUSTOMER_DATETIME) => {
  if (!resDoc) return resDoc;
  const plain = typeof resDoc.toObject === "function" ? resDoc.toObject() : { ...resDoc };
  const dtSettings = getValidatedSettings(settings);

  const statusLogs = Array.isArray(plain.statusLogs)
    ? plain.statusLogs.map((log) => ({
        ...(typeof log?.toObject === "function" ? log.toObject() : log),
        updatedAtFormatted: log?.updatedAt ? formatTimestampByCustomerSettings(log.updatedAt, dtSettings, false) : "",
        updatedAtDateTimeFormatted: log?.updatedAt ? formatTimestampByCustomerSettings(log.updatedAt, dtSettings, true) : "",
      }))
    : plain.statusLogs;

  return {
    ...plain,
    dateTimeSettings: dtSettings,
    reservationdateFormatted: plain.reservationdate
      ? formatCalendarDateByCustomerSettings(plain.reservationdate, dtSettings)
      : "",
    reservationtimeFormatted: plain.reservationtime
      ? formatWallTimeByCustomerSettings(plain.reservationtime, dtSettings)
      : "",
    createdAtFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, false) : "",
    createdAtDateTimeFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, true) : "",
    updatedAtFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, false) : "",
    updatedAtDateTimeFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, true) : "",
    statusLogs,
  };
};

/**
 * Attaches backend-formatted timestamp strings and dateTimeSettings onto an order/order-details payload.
 */
const attachOrderDateTime = (orderDoc, settings = DEFAULT_CUSTOMER_DATETIME) => {
  if (!orderDoc) return orderDoc;
  const plain = typeof orderDoc.toObject === "function" ? orderDoc.toObject() : { ...orderDoc };
  const dtSettings = getValidatedSettings(settings);

  const rawCancelledAt =
    plain.cancelledat || plain.cancelledtime || plain.cancelledTime || plain.cancelledAt || null;

  const statusLogs = Array.isArray(plain.statusLogs)
    ? plain.statusLogs.map((log) => ({
        ...(typeof log?.toObject === "function" ? log.toObject() : log),
        updatedAtFormatted: log?.updatedAt ? formatTimestampByCustomerSettings(log.updatedAt, dtSettings, false) : "",
        updatedAtDateTimeFormatted: log?.updatedAt ? formatTimestampByCustomerSettings(log.updatedAt, dtSettings, true) : "",
      }))
    : plain.statusLogs;

  const items = Array.isArray(plain.items)
    ? plain.items.map((item) => {
        const itemPlain = typeof item?.toObject === "function" ? item.toObject() : { ...item };
        const itemCancelAt =
          itemPlain.cancelledat || itemPlain.cancelledtime || itemPlain.cancelledTime || itemPlain.cancelledAt || null;
        return {
          ...itemPlain,
          ...(itemCancelAt
            ? {
                cancelledAtFormatted: formatTimestampByCustomerSettings(itemCancelAt, dtSettings, false),
                cancelledAtDateTimeFormatted: formatTimestampByCustomerSettings(itemCancelAt, dtSettings, true),
              }
            : {}),
        };
      })
    : plain.items;

  const refundDetails = Array.isArray(plain.refundDetails)
    ? plain.refundDetails.map((refItem) => ({
        ...(typeof refItem?.toObject === "function" ? refItem.toObject() : refItem),
        refundedAtFormatted: refItem?.refundedAt
          ? formatTimestampByCustomerSettings(refItem.refundedAt, dtSettings, false)
          : "",
        refundedAtDateTimeFormatted: refItem?.refundedAt
          ? formatTimestampByCustomerSettings(refItem.refundedAt, dtSettings, true)
          : "",
      }))
    : plain.refundDetails;

  return {
    ...plain,
    dateTimeSettings: dtSettings,
    createdAtFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, false) : "",
    createdAtDateTimeFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, true) : "",
    updatedAtFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, false) : "",
    updatedAtDateTimeFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, true) : "",
    ...(rawCancelledAt
      ? {
          cancelledAtFormatted: formatTimestampByCustomerSettings(rawCancelledAt, dtSettings, false),
          cancelledAtDateTimeFormatted: formatTimestampByCustomerSettings(rawCancelledAt, dtSettings, true),
        }
      : {}),
    statusLogs,
    items,
    refundDetails,
  };
};

/**
 * Attaches standard createdAt/updatedAt formatted timestamps and dateTimeSettings onto a generic customer document (e.g. Review).
 */
const attachTimestampFields = (doc, settings = DEFAULT_CUSTOMER_DATETIME) => {
  if (!doc) return doc;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  const dtSettings = getValidatedSettings(settings);
  return {
    ...plain,
    dateTimeSettings: dtSettings,
    createdAtFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, false) : "",
    createdAtDateTimeFormatted: plain.createdAt ? formatTimestampByCustomerSettings(plain.createdAt, dtSettings, true) : "",
    updatedAtFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, false) : "",
    updatedAtDateTimeFormatted: plain.updatedAt ? formatTimestampByCustomerSettings(plain.updatedAt, dtSettings, true) : "",
  };
};

module.exports = {
  DEFAULT_CUSTOMER_DATETIME,
  normalizeMomentDateFormat,
  resolveCustomerDateTimeSettings,
  formatCalendarDateByCustomerSettings,
  attachReservationDateTime,
  attachOrderDateTime,
  attachTimestampFields,
};
