const moment = require("moment-timezone");

const PAYROLL_FREQUENCIES = ["daily", "weekly", "biweekly", "monthly"];

const generatePayrollRunId = (branchid) =>
    `PAY-${branchid}-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const roundMoney = (value, decimalPlaces = 2) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Math.max(0, Math.min(4, Number(decimalPlaces))) : 2;
    const num = Number(value) || 0;
    return Number(num.toFixed(dec));
};

const roundHours = (minutes) => Number(((Math.max(0, Number(minutes) || 0)) / 60).toFixed(2));

/**
 * Enumerate inclusive YYYY-MM-DD calendar days inside [periodStartDate, periodEndDate].
 */
const enumerateDatesInRange = (startDateStr, endDateStr, timeZone = "UTC") => {
    const start = moment.tz(String(startDateStr || "").slice(0, 10), "YYYY-MM-DD", true, timeZone || "UTC");
    const end = moment.tz(String(endDateStr || "").slice(0, 10), "YYYY-MM-DD", true, timeZone || "UTC");
    if (!start.isValid() || !end.isValid() || end.isBefore(start, "day")) {
        return null;
    }
    const dates = [];
    const cursor = start.clone();
    while (!cursor.isAfter(end, "day") && dates.length <= 95) {
        dates.push(cursor.format("YYYY-MM-DD"));
        cursor.add(1, "day");
    }
    return {
        startDateStr: start.format("YYYY-MM-DD"),
        endDateStr: end.format("YYYY-MM-DD"),
        startUtcIso: start.clone().startOf("day").utc().toISOString(),
        endUtcIso: end.clone().endOf("day").utc().toISOString(),
        dates,
        workingDaysInPeriod: Math.max(1, dates.length),
    };
};

/**
 * Count distinct days in [startDateStr, endDateStr] covered by approved unpaid leave requests.
 */
const countOverlappingUnpaidLeaveDays = (leaveRequests = [], startDateStr, endDateStr, timeZone = "UTC") => {
    const unpaidDates = new Set();
    for (const req of leaveRequests || []) {
        if (!req || req.status !== "approved" || req.leaveType !== "unpaid_leave") continue;
        const s = moment.tz(req.startDate, "YYYY-MM-DD", true, timeZone || "UTC");
        const e = moment.tz(req.endDate, "YYYY-MM-DD", true, timeZone || "UTC");
        if (!s.isValid() || !e.isValid()) continue;
        const cursor = moment.max(s, moment.tz(startDateStr, "YYYY-MM-DD", timeZone || "UTC"));
        const limit = moment.min(e, moment.tz(endDateStr, "YYYY-MM-DD", timeZone || "UTC"));
        while (!cursor.isAfter(limit, "day")) {
            unpaidDates.add(cursor.format("YYYY-MM-DD"));
            cursor.add(1, "day");
        }
    }
    return unpaidDates.size;
};

/**
 * Compute gross, tax, deductions, and net pay from payType, attendances, leave, and adjustments.
 */
const computePayrollEntry = ({
    employee,
    payProfile = {},
    attendances = [],
    scheduledMinutes = 0,
    unpaidLeaveDays = 0,
    workingDaysInPeriod = 1,
    bonuses = 0,
    bonusNotes = "",
    advanceOrOtherDeduction = 0,
    deductionNotes = "",
    nonTaxableItems = 0,
    decimalPlaces = 2,
}) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    const payType = ["hourly", "monthly_salary", "daily_wage"].includes(payProfile?.payType)
        ? payProfile.payType
        : "hourly";
    const baseRate = Math.max(0, Number(payProfile?.baseRate || 0));
    const overtimeMultiplier = Math.max(1, Number(payProfile?.overtimeMultiplier || 1.5));
    const standardDailyMinutes = Math.max(60, Number(payProfile?.standardDailyMinutes || 480));
    const standardWeeklyMinutes = Math.max(60, Number(payProfile?.standardWeeklyMinutes || 2400));
    const overtimeEligible = payProfile?.overtimeEligible !== undefined ? Boolean(payProfile.overtimeEligible) : true;
    const taxPercent = Math.max(0, Math.min(100, Number(payProfile?.taxDeductionPercent || 0)));

    let regularMinutes = 0;
    let overtimeMinutes = 0;
    const workedDaysSet = new Set();
    const attendanceIds = [];

    for (const att of attendances || []) {
        if (!att) continue;
        regularMinutes += Math.max(0, Number(att.regularMinutes || 0));
        overtimeMinutes += Math.max(0, Number(att.overtimeMinutes || 0));
        if (att.shiftDateLocal) workedDaysSet.add(att.shiftDateLocal);
        if (att._id) attendanceIds.push(att._id);
    }

    const regularHours = roundHours(regularMinutes);
    const overtimeHours = roundHours(overtimeMinutes);
    const scheduledHours = roundHours(scheduledMinutes);
    const workedDaysCount = workedDaysSet.size > 0 ? workedDaysSet.size : (attendances || []).length;
    const safeWorkingDays = Math.max(1, Number(workingDaysInPeriod) || 1);
    const safeUnpaidDays = Math.max(0, Math.min(safeWorkingDays, Number(unpaidLeaveDays) || 0));
    const standardDailyHours = standardDailyMinutes / 60;

    let regularPay;
    let overtimePay;
    let unpaidLeaveDeduction = 0;

    if (payType === "monthly_salary") {
        const dailyRate = baseRate / safeWorkingDays;
        unpaidLeaveDeduction = roundMoney(safeUnpaidDays * dailyRate, dec);
        regularPay = roundMoney(Math.max(0, baseRate - unpaidLeaveDeduction), dec);
        const otHourlyRate = (dailyRate / standardDailyHours) * overtimeMultiplier;
        overtimePay = overtimeEligible ? roundMoney((overtimeMinutes / 60) * otHourlyRate, dec) : 0;
    } else if (payType === "daily_wage") {
        regularPay = roundMoney(workedDaysCount * baseRate, dec);
        const otHourlyRate = (baseRate / standardDailyHours) * overtimeMultiplier;
        overtimePay = overtimeEligible ? roundMoney((overtimeMinutes / 60) * otHourlyRate, dec) : 0;
    } else {
        regularPay = roundMoney((regularMinutes / 60) * baseRate, dec);
        overtimePay = overtimeEligible ? roundMoney((overtimeMinutes / 60) * baseRate * overtimeMultiplier, dec) : 0;
    }

    const cleanBonuses = roundMoney(Math.max(0, Number(bonuses) || 0), dec);
    const cleanNonTaxable = roundMoney(Math.max(0, Number(nonTaxableItems) || 0), dec);
    const cleanAdvanceDeduction = roundMoney(Math.max(0, Number(advanceOrOtherDeduction) || 0), dec);

    const grossPay = roundMoney(regularPay + overtimePay + cleanBonuses, dec);
    const taxableGross = Math.max(0, grossPay - cleanNonTaxable);
    const taxAmount = roundMoney(taxableGross * (taxPercent / 100), dec);
    const netPay = roundMoney(Math.max(0, grossPay - taxAmount - cleanAdvanceDeduction), dec);

    return {
        employeeid: Number(employee.employeeid),
        empid: employee.empid || "",
        employeeName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim() || `Employee #${employee.employeeid}`,
        role: employee.role || "",
        payType,
        baseRate,
        overtimeMultiplier,
        standardDailyMinutes,
        standardWeeklyMinutes,
        overtimeEligible,
        workingDaysInPeriod: safeWorkingDays,
        workedDaysCount,
        unpaidLeaveDays: safeUnpaidDays,
        scheduledHours,
        regularHours,
        overtimeHours,
        regularPay,
        overtimePay,
        bonuses: cleanBonuses,
        bonusNotes: String(bonusNotes || "").trim(),
        unpaidLeaveDeduction,
        advanceOrOtherDeduction: cleanAdvanceDeduction,
        deductionNotes: String(deductionNotes || "").trim(),
        nonTaxableItems: cleanNonTaxable,
        taxPercent,
        taxAmount,
        grossPay,
        netPay,
        attendanceIds,
        bankAccountMeta: {
            accountHolder: payProfile?.bankAccountMeta?.accountHolder || "",
            ibanOrAccountNo: payProfile?.bankAccountMeta?.ibanOrAccountNo || "",
            bankName: payProfile?.bankAccountMeta?.bankName || "",
        },
    };
};

/**
 * Recompute entry taxes and net pay after bonus/deduction edits on a draft entry.
 */
const recalculateEntryAdjustments = (entry, { bonuses, bonusNotes, advanceOrOtherDeduction, deductionNotes, nonTaxableItems }, decimalPlaces = 2) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    const nextBonuses = bonuses !== undefined ? roundMoney(Math.max(0, Number(bonuses) || 0), dec) : Number(entry.bonuses || 0);
    const nextAdvance = advanceOrOtherDeduction !== undefined
        ? roundMoney(Math.max(0, Number(advanceOrOtherDeduction) || 0), dec)
        : Number(entry.advanceOrOtherDeduction || 0);
    const nextNonTaxable = nonTaxableItems !== undefined
        ? roundMoney(Math.max(0, Number(nonTaxableItems) || 0), dec)
        : Number(entry.nonTaxableItems || 0);

    const grossPay = roundMoney(Number(entry.regularPay || 0) + Number(entry.overtimePay || 0) + nextBonuses, dec);
    const taxableGross = Math.max(0, grossPay - nextNonTaxable);
    const taxAmount = roundMoney(taxableGross * ((Number(entry.taxPercent) || 0) / 100), dec);
    const netPay = roundMoney(Math.max(0, grossPay - taxAmount - nextAdvance), dec);

    return {
        ...(typeof entry.toObject === "function" ? entry.toObject() : entry),
        bonuses: nextBonuses,
        bonusNotes: bonusNotes !== undefined ? String(bonusNotes || "").trim() : (entry.bonusNotes || ""),
        advanceOrOtherDeduction: nextAdvance,
        deductionNotes: deductionNotes !== undefined ? String(deductionNotes || "").trim() : (entry.deductionNotes || ""),
        nonTaxableItems: nextNonTaxable,
        taxAmount,
        grossPay,
        netPay,
    };
};

const computePayrollRunTotals = (entries = [], decimalPlaces = 2) => {
    const dec = Number.isFinite(Number(decimalPlaces)) ? Number(decimalPlaces) : 2;
    const totals = {
        employeeCount: entries.length,
        totalScheduledHours: 0,
        totalRegularHours: 0,
        totalOvertimeHours: 0,
        totalRegularPay: 0,
        totalOvertimePay: 0,
        totalBonuses: 0,
        totalGrossPay: 0,
        totalTaxes: 0,
        totalDeductions: 0,
        totalNetPay: 0,
    };

    for (const e of entries) {
        totals.totalScheduledHours += Number(e.scheduledHours || 0);
        totals.totalRegularHours += Number(e.regularHours || 0);
        totals.totalOvertimeHours += Number(e.overtimeHours || 0);
        totals.totalRegularPay += Number(e.regularPay || 0);
        totals.totalOvertimePay += Number(e.overtimePay || 0);
        totals.totalBonuses += Number(e.bonuses || 0);
        totals.totalGrossPay += Number(e.grossPay || 0);
        totals.totalTaxes += Number(e.taxAmount || 0);
        totals.totalDeductions += Number(e.advanceOrOtherDeduction || 0);
        totals.totalNetPay += Number(e.netPay || 0);
    }

    return {
        employeeCount: totals.employeeCount,
        totalScheduledHours: Number(totals.totalScheduledHours.toFixed(2)),
        totalRegularHours: Number(totals.totalRegularHours.toFixed(2)),
        totalOvertimeHours: Number(totals.totalOvertimeHours.toFixed(2)),
        totalRegularPay: roundMoney(totals.totalRegularPay, dec),
        totalOvertimePay: roundMoney(totals.totalOvertimePay, dec),
        totalBonuses: roundMoney(totals.totalBonuses, dec),
        totalGrossPay: roundMoney(totals.totalGrossPay, dec),
        totalTaxes: roundMoney(totals.totalTaxes, dec),
        totalDeductions: roundMoney(totals.totalDeductions, dec),
        totalNetPay: roundMoney(totals.totalNetPay, dec),
    };
};

const PAY_TYPE_LABELS = {
    hourly: "Hourly",
    monthly_salary: "Monthly Salary",
    daily_wage: "Daily Wage",
};

const FREQUENCY_LABELS = {
    daily: "Daily",
    weekly: "Weekly",
    biweekly: "Bi-Weekly",
    monthly: "Monthly",
};

const STATUS_LABELS = {
    draft: "DRAFT",
    finalized: "FINALIZED",
    paid: "PAID",
};

// Standard AFM widths (1/1000 em) for Type1 Helvetica (Regular) & Helvetica-Bold (ASCII 32..126)
const HELVETICA_WIDTHS = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const HELVETICA_BOLD_WIDTHS = [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

const formatDecimalHoursToHm = (hours = 0) => {
    const totalMinutes = Math.max(0, Math.round((Number(hours) || 0) * 60));
    const hrs = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return `${hrs}h ${String(mins).padStart(2, "0")}m`;
};

const formatPayslipDate = (dateInput, dateFormat = "DD/MM/YYYY") => {
    if (!dateInput) return "-";
    const raw = String(dateInput).trim();
    if (!raw) return "-";
    const targetFormat = dateFormat || "DD/MM/YYYY";
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const parsed = moment(raw, "YYYY-MM-DD", true);
        return parsed.isValid() ? parsed.format(targetFormat) : raw;
    }
    const m = moment(raw);
    return m.isValid() ? m.format(targetFormat) : raw;
};

const formatCurrencyFromDetails = (amount = 0, currencyDetails = {}) => {
    const num = Number(amount);
    const safeNum = Number.isFinite(num) ? num : 0;
    const dec = Number.isFinite(Number(currencyDetails?.decimal)) ? Math.max(0, Math.min(4, Number(currencyDetails.decimal))) : 2;
    const thousandSep = currencyDetails?.thousandseparator ?? ",";
    const decimalSep = currencyDetails?.decimalseparator ?? ".";
    const sym = currencyDetails?.currencysymbol ?? "$";

    let rawPos = String(currencyDetails?.currencyposition ?? "").trim().toLowerCase().replace(/_/g, "-");
    if (rawPos === "leftspace" || rawPos === "left space") rawPos = "left-space";
    if (rawPos === "rightspace" || rawPos === "right space") rawPos = "right-space";
    if (rawPos === "before") rawPos = "left";
    if (rawPos === "after") rawPos = "right";
    if (!["left", "right", "left-space", "right-space"].includes(rawPos)) {
        rawPos = String(sym).includes("\u20AC") ? "right-space" : "left";
    }

    const isNegative = safeNum < 0;
    const absStr = Math.abs(safeNum).toFixed(dec);
    const [intPart, fracPart] = absStr.split(".");
    const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandSep);
    const formatted = fracPart !== undefined ? `${groupedInt}${decimalSep}${fracPart}` : groupedInt;
    const signed = isNegative ? `-${formatted}` : formatted;

    if (!sym) return signed;
    switch (rawPos) {
        case "left-space":
            return `${sym} ${signed}`;
        case "right":
            return `${signed}${sym}`;
        case "right-space":
            return `${signed} ${sym}`;
        case "left":
        default:
            return `${sym}${signed}`;
    }
};

/**
 * Generates an A4 branded Payslip PDF buffer matching the Owner Panel jsPDF layout
 * (header banner, 2-column summary cards, 4-box KPI strip, earnings/deductions table,
 * net pay highlight row, bank payout card, and footer).
 */
const buildPayslipPdfBuffer = ({
    run,
    entry,
    branchName = "",
    businessName = "",
    currencyDetails = {},
    dateFormat = "DD/MM/YYYY",
    softwareName = "SavoryOps",
}) => {
    const MM_TO_PT = 72 / 25.4;
    const pageW = 210;
    const pageH = 297;
    const margin = 12;
    const contentW = pageW - margin * 2;
    const primaryRgb = [2, 136, 2];
    const softTintRgb = primaryRgb.map((c) => Math.min(255, Math.round(c + (255 - c) * 0.9)));

    const safeText = (val, fallback = "-") => {
        if (val === undefined || val === null || val === "") return fallback;
        return (
            String(val)
                .replace(/\u20B9/g, "Rs.")
                .replace(/[\u2605\u2606]/g, "*")
                .replace(/[\u2013\u2014]/g, "-")
                .replace(/\u2192/g, "->")
                .replace(/[^\x20-\xFF\u20AC\n]/g, " ")
                .trim() || fallback
        );
    };

    const fmt = (val) => safeText(formatCurrencyFromDetails(val || 0, currencyDetails), "0.00");

    const charWidthEm = (ch, bold) => {
        const code = ch.charCodeAt(0);
        if (code >= 32 && code <= 126) {
            const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
            return table[code - 32];
        }
        if (code === 0x20ac) return 556; // Euro
        if (code === 0x00b7) return 278; // Middle dot
        return 550;
    };

    const measureWidthMm = (text, fontSize, bold = false) => {
        let emSum = 0;
        for (let i = 0; i < text.length; i += 1) {
            emSum += charWidthEm(text[i], bold);
        }
        const widthPt = (emSum / 1000) * fontSize;
        return widthPt / MM_TO_PT;
    };

    const fitTextToWidth = (text, fontSize, bold, maxWidthMm) => {
        if (!maxWidthMm || measureWidthMm(text, fontSize, bold) <= maxWidthMm) return text;
        const suffix = "...";
        let out = text;
        while (out.length > 0 && measureWidthMm(`${out}${suffix}`, fontSize, bold) > maxWidthMm) {
            out = out.slice(0, -1);
        }
        return out ? `${out}${suffix}` : text.slice(0, 1);
    };

    const encodePdfString = (text) => {
        let out = "";
        for (let i = 0; i < text.length; i += 1) {
            const ch = text[i];
            const code = ch.charCodeAt(0);
            if (code === 0x20ac) {
                out += "\\200"; // Euro in WinAnsiEncoding
            } else if (ch === "\\" || ch === "(" || ch === ")") {
                out += `\\${ch}`;
            } else if (code >= 0x20 && code <= 0xff) {
                out += ch;
            } else {
                out += " ";
            }
        }
        return out;
    };

    const px = (xMm) => (xMm * MM_TO_PT).toFixed(2);
    const py = (yMm) => ((pageH - yMm) * MM_TO_PT).toFixed(2);
    const rgb = (arr) => arr.map((c) => (c / 255).toFixed(3)).join(" ");

    const ops = [];
    const setFill = (c) => ops.push(`${rgb(c)} rg`);
    const setStroke = (c, widthMm = 0.2) => {
        ops.push(`${(widthMm * MM_TO_PT).toFixed(2)} w`);
        ops.push(`${rgb(c)} RG`);
    };

    const drawRect = (x, y, w, h, mode = "F") => {
        const op = mode === "FD" || mode === "DF" ? "B" : mode === "S" ? "S" : "f";
        ops.push(`${px(x)} ${py(y + h)} ${(w * MM_TO_PT).toFixed(2)} ${(h * MM_TO_PT).toFixed(2)} re ${op}`);
    };

    const drawRoundedRect = (x, y, w, h, r, mode = "F") => {
        const radius = Math.min(r, w / 2, h / 2);
        const k = radius * 0.5522847498;
        const op = mode === "FD" || mode === "DF" ? "B" : mode === "S" ? "S" : "f";
        ops.push(`${px(x + radius)} ${py(y)} m`);
        ops.push(`${px(x + w - radius)} ${py(y)} l`);
        ops.push(`${px(x + w - radius + k)} ${py(y)} ${px(x + w)} ${py(y + radius - k)} ${px(x + w)} ${py(y + radius)} c`);
        ops.push(`${px(x + w)} ${py(y + h - radius)} l`);
        ops.push(`${px(x + w)} ${py(y + h - radius + k)} ${px(x + w - radius + k)} ${py(y + h)} ${px(x + w - radius)} ${py(y + h)} c`);
        ops.push(`${px(x + radius)} ${py(y + h)} l`);
        ops.push(`${px(x + radius - k)} ${py(y + h)} ${px(x)} ${py(y + h - radius + k)} ${px(x)} ${py(y + h - radius)} c`);
        ops.push(`${px(x)} ${py(y + radius)} l`);
        ops.push(`${px(x)} ${py(y + radius - k)} ${px(x + radius - k)} ${py(y)} ${px(x + radius)} ${py(y)} c`);
        ops.push(`h ${op}`);
    };

    const drawLine = (x1, y1, x2, y2) => {
        ops.push(`${px(x1)} ${py(y1)} m ${px(x2)} ${py(y2)} l S`);
    };

    const drawText = (raw, xMm, yMm, { size = 9, bold = false, color = [17, 24, 39], align = "left", maxWidth = null } = {}) => {
        const cleaned = safeText(raw, "");
        if (!cleaned) return;
        const text = fitTextToWidth(cleaned, size, bold, maxWidth);
        const textW = measureWidthMm(text, size, bold);
        let targetX = xMm;
        if (align === "right") targetX = xMm - textW;
        else if (align === "center") targetX = xMm - textW / 2;

        const fontRef = bold ? "/F2" : "/F1";
        setFill(color);
        ops.push(`BT ${fontRef} ${size} Tf ${px(targetX)} ${py(yMm)} Td (${encodePdfString(text)}) Tj ET`);
    };

    const drawSectionHeading = (title, topY) => {
        setFill(softTintRgb);
        drawRoundedRect(margin, topY, contentW, 7.5, 1.5, "F");
        setFill(primaryRgb);
        drawRect(margin, topY, 2.5, 7.5, "F");
        drawText(title, margin + 5.5, topY + 5.1, { size: 10, bold: true, color: primaryRgb });
        return topY + 10.5;
    };

    // --- 1. Branded Top Header Banner ---
    setFill(primaryRgb);
    drawRect(0, 0, pageW, 29, "F");

    drawText("Payslip", margin, 11.5, { size: 17, bold: true, color: [255, 255, 255] });
    const branchSubtitle = [branchName, businessName].filter(Boolean).join(" - ") || run.periodName;
    drawText(branchSubtitle, margin, 18.2, { size: 9.5, color: [255, 255, 255], maxWidth: contentW - 42 });

    const periodText = `Period: ${run.periodName || "-"} (${formatPayslipDate(run.periodStartDate, dateFormat)} - ${formatPayslipDate(run.periodEndDate, dateFormat)})`;
    drawText(periodText, margin, 24, { size: 8.5, color: [255, 255, 255], maxWidth: contentW - 42 });

    // Status Pill + Run ID (Right)
    const statusLabel = STATUS_LABELS[run.status] || String(run.status || "DRAFT").toUpperCase();
    setFill([255, 255, 255]);
    drawRoundedRect(pageW - margin - 28, 7, 28, 7.5, 3.5, "F");
    drawText(statusLabel, pageW - margin - 14, 12, { size: 8.5, bold: true, color: primaryRgb, align: "center" });
    drawText(run.payrollRunId, pageW - margin, 21, { size: 8, color: [240, 253, 244], align: "right" });

    let y = 35;

    // --- 2. Two-Column Summary Cards: Employee Details & Hours Breakdown ---
    const colGap = 5;
    const halfW = (contentW - colGap) / 2;
    const cardH = 39;

    const employeeRows = [
        ["Employee Name", safeText(entry.employeeName)],
        ["Employee Id", entry.empid ? safeText(entry.empid) : `#${entry.employeeid}`],
        ["Role", safeText(entry.role)],
        ["Pay Type", PAY_TYPE_LABELS[entry.payType] || safeText(entry.payType)],
        ["Base Rate", fmt(entry.baseRate)],
    ];

    const freqText = FREQUENCY_LABELS[run.frequency] || (run.frequency ? `${String(run.frequency).charAt(0).toUpperCase()}${String(run.frequency).slice(1)}` : "-");
    const hoursRows = [
        ["Pay Frequency", freqText],
        ["Scheduled Hours", formatDecimalHoursToHm(entry.scheduledHours)],
        ["Regular Hours", formatDecimalHoursToHm(entry.regularHours)],
        ["Overtime Hours", formatDecimalHoursToHm(entry.overtimeHours)],
        ["Worked Days", `${entry.workedDaysCount || 0}  (Unpaid Leave Days: ${entry.unpaidLeaveDays || 0})`],
    ];

    setStroke([215, 222, 230]);
    setFill([252, 253, 254]);
    drawRoundedRect(margin, y, halfW, cardH, 2, "FD");
    drawText("Employee Details", margin + 4, y + 6.5, { size: 9.5, bold: true, color: primaryRgb });

    let ly = y + 12.5;
    employeeRows.forEach(([lbl, val], idx) => {
        drawText(`${lbl}:`, margin + 4, ly, { size: 8, bold: true, color: [100, 116, 139] });
        drawText(val, margin + 32, ly, { size: 8, bold: idx === 0, color: [17, 24, 39], maxWidth: halfW - 36 });
        ly += 5.4;
    });

    const rx = margin + halfW + colGap;
    setStroke([215, 222, 230]);
    setFill([252, 253, 254]);
    drawRoundedRect(rx, y, halfW, cardH, 2, "FD");
    drawText("Hours Breakdown", rx + 4, y + 6.5, { size: 9.5, bold: true, color: primaryRgb });

    let ry = y + 12.5;
    hoursRows.forEach(([lbl, val]) => {
        drawText(`${lbl}:`, rx + 4, ry, { size: 8, bold: true, color: [100, 116, 139] });
        drawText(val, rx + 36, ry, { size: 8, color: [17, 24, 39], maxWidth: halfW - 40 });
        ry += 5.4;
    });

    y += cardH + 6;

    // --- 3. 4-Box KPI Summary Strip ---
    const kpiGap = 4;
    const kpiW = (contentW - kpiGap * 3) / 4;
    const kpiH = 16;
    const kpis = [
        { label: "Gross Pay", value: fmt(entry.grossPay), accent: [37, 99, 235] },
        { label: `Tax Amount (${entry.taxPercent || 0}%)`, value: fmt(entry.taxAmount), accent: [217, 119, 6] },
        { label: "Other Deductions", value: fmt(entry.advanceOrOtherDeduction), accent: [220, 38, 38] },
        { label: "Net Pay", value: fmt(entry.netPay), accent: primaryRgb, highlight: true },
    ];

    kpis.forEach((k, idx) => {
        const kx = margin + idx * (kpiW + kpiGap);
        setStroke(k.highlight ? primaryRgb : [215, 222, 230]);
        setFill(k.highlight ? softTintRgb : [252, 253, 254]);
        drawRoundedRect(kx, y, kpiW, kpiH, 2, "FD");
        setFill(k.accent);
        drawRect(kx, y, kpiW, 1.5, "F");

        drawText(k.label, kx + 3.5, y + 6.5, { size: 7.5, bold: true, color: [100, 116, 139], maxWidth: kpiW - 7 });
        drawText(k.value, kx + 3.5, y + 12.8, {
            size: 10.5,
            bold: true,
            color: k.highlight ? primaryRgb : [17, 24, 39],
            maxWidth: kpiW - 7,
        });
    });

    y += kpiH + 7;

    // --- 4. Earnings & Deductions Table ---
    y = drawSectionHeading("Earnings & Deductions", y);

    const rowH = 8.2;
    setFill(primaryRgb);
    drawRect(margin, y, contentW, rowH, "F");
    drawText("Description", margin + 4, y + 5.6, { size: 9, bold: true, color: [255, 255, 255] });
    drawText("Amount", pageW - margin - 4, y + 5.6, { size: 9, bold: true, color: [255, 255, 255], align: "right" });
    y += rowH;

    const tableRows = [
        { label: "Regular Pay", amount: fmt(entry.regularPay), kind: "earning" },
        { label: "Overtime Pay", amount: fmt(entry.overtimePay), kind: "earning" },
        {
            label: `Bonuses${entry.bonusNotes ? ` (${entry.bonusNotes})` : ""}`,
            amount: fmt(entry.bonuses),
            kind: "earning",
        },
        { label: "Gross Pay", amount: fmt(entry.grossPay), kind: "subtotal" },
        { label: `Tax Amount (${entry.taxPercent || 0}%)`, amount: `-${fmt(entry.taxAmount)}`, kind: "deduction" },
        {
            label: `Other Deductions${entry.deductionNotes ? ` (${entry.deductionNotes})` : ""}`,
            amount: `-${fmt(entry.advanceOrOtherDeduction)}`,
            kind: "deduction",
        },
    ];

    if (Number(entry.unpaidLeaveDeduction || 0) > 0) {
        tableRows.splice(4, 0, {
            label: `Unpaid Leave Deduction (${entry.unpaidLeaveDays || 0})`,
            amount: `-${fmt(entry.unpaidLeaveDeduction)}`,
            kind: "deduction",
        });
    }

    tableRows.forEach((row, idx) => {
        if (row.kind === "subtotal") {
            setFill(softTintRgb);
        } else if (idx % 2 === 1) {
            setFill([248, 250, 252]);
        } else {
            setFill([255, 255, 255]);
        }
        setStroke([226, 232, 240]);
        drawRect(margin, y, contentW, rowH, "FD");

        const isSubtotal = row.kind === "subtotal";
        drawText(row.label, margin + 4, y + 5.6, {
            size: 9,
            bold: isSubtotal,
            color: isSubtotal ? primaryRgb : [30, 41, 59],
            maxWidth: contentW - 46,
        });

        let amtColor = [17, 24, 39];
        if (row.kind === "deduction") amtColor = [185, 28, 28];
        else if (isSubtotal) amtColor = primaryRgb;
        drawText(row.amount, pageW - margin - 4, y + 5.6, {
            size: 9,
            bold: isSubtotal,
            color: amtColor,
            align: "right",
        });
        y += rowH;
    });

    // Net Pay Highlight Row
    const netH = 11.5;
    setStroke(primaryRgb);
    setFill(softTintRgb);
    drawRect(margin, y, contentW, netH, "FD");
    drawText("Net Pay", margin + 4, y + 7.5, { size: 11.5, bold: true, color: primaryRgb });
    drawText(fmt(entry.netPay), pageW - margin - 4, y + 7.5, { size: 11.5, bold: true, color: primaryRgb, align: "right" });
    y += netH + 8;

    // --- 5. Bank Payout Details Card ---
    y = drawSectionHeading("Bank Payout Details", y);
    const bankH = 22;
    setStroke([215, 222, 230]);
    setFill([252, 253, 254]);
    drawRoundedRect(margin, y, contentW, bankH, 2, "FD");

    const colW = contentW / 3;
    const bankCols = [
        ["Account Holder Name", safeText(entry.bankAccountMeta?.accountHolder || entry.employeeName)],
        ["Bank Name", safeText(entry.bankAccountMeta?.bankName)],
        ["IBAN / Account Number", safeText(entry.bankAccountMeta?.ibanOrAccountNo)],
    ];
    bankCols.forEach(([lbl, val], idx) => {
        const bx = margin + 4 + idx * colW;
        drawText(lbl, bx, y + 7.5, { size: 7.8, bold: true, color: [100, 116, 139], maxWidth: colW - 6 });
        drawText(val, bx, y + 14.5, { size: 9, bold: true, color: [17, 24, 39], maxWidth: colW - 6 });
    });

    // --- 6. Footer ---
    const footerY = pageH - 11;
    setStroke([226, 232, 240]);
    drawLine(margin, footerY - 4, pageW - margin, footerY - 4);
    const todayFormatted = formatPayslipDate(new Date().toISOString().slice(0, 10), dateFormat);
    drawText(`Generated: ${todayFormatted}`, margin, footerY, { size: 8, color: [100, 116, 139] });
    drawText([softwareName, run.payrollRunId].filter(Boolean).join("  \u00B7  "), pageW - margin, footerY, {
        size: 8,
        color: [100, 116, 139],
        align: "right",
    });

    const streamContent = ops.join("\n");
    const streamLen = Buffer.byteLength(streamContent, "latin1");
    const objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n",
        `4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
        "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
        "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    ];

    const chunks = ["%PDF-1.4\n"];
    const offsets = [0];
    let byteOffset = Buffer.byteLength(chunks[0], "latin1");
    for (const obj of objects) {
        offsets.push(byteOffset);
        chunks.push(obj);
        byteOffset += Buffer.byteLength(obj, "latin1");
    }
    const xrefPos = byteOffset;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i += 1) {
        xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    }
    xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
    chunks.push(xref);

    return Buffer.concat(chunks.map((c) => Buffer.from(c, "latin1")));
};

module.exports = {
    PAYROLL_FREQUENCIES,
    generatePayrollRunId,
    enumerateDatesInRange,
    countOverlappingUnpaidLeaveDays,
    computePayrollEntry,
    recalculateEntryAdjustments,
    computePayrollRunTotals,
    buildPayslipPdfBuffer,
};
