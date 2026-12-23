const mongoose = require("mongoose");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const CentralEmployee = require("../models/UserType/employee-model");

const PAY_TYPES = ["hourly", "monthly_salary", "daily_wage"];
const PAY_FREQUENCIES = ["daily", "weekly", "biweekly", "monthly"];

const inferDefaultPayFrequency = (payType) => {
    if (payType === "monthly_salary") return "monthly";
    if (payType === "daily_wage") return "daily";
    return "weekly";
};

const resolveEmployeePayFrequency = (profile) => {
    const rawFreq = String(profile?.payFrequency || "").trim().toLowerCase();
    if (PAY_FREQUENCIES.includes(rawFreq)) return rawFreq;
    return inferDefaultPayFrequency(profile?.payType);
};

const DEFAULT_PAY_PROFILE = {
    payType: "hourly",
    payFrequency: "weekly",
    baseRate: 0,
    overtimeMultiplier: 1.5,
    standardDailyMinutes: 480,
    standardWeeklyMinutes: 2400,
    overtimeEligible: true,
    taxDeductionPercent: 0,
    bankAccountMeta: {
        accountHolder: "",
        ibanOrAccountNo: "",
        bankName: "",
    },
    hasClockPin: false,
    clockPinUpdatedAt: null,
    pinUpdatedAt: null,
};

const DEFAULT_LABOR_SETTINGS = {
    earlyClockInGraceMins: 10,
    lateClockInThresholdMins: 10,
    requireScheduleToClockIn: false,
    autoPaidBreakMinutes: 0,
    enableGpsGeofence: false,
    branchLat: null,
    branchLng: null,
    radiusMeters: 150,
};

const clampNumber = (val, fallback, min = -Infinity, max = Infinity, precision = 2) => {
    if (val === "" || val === null || val === undefined) return fallback;
    const parsed = Number(val);
    if (!Number.isFinite(parsed)) return fallback;
    const clamped = Math.min(max, Math.max(min, parsed));
    const factor = Math.pow(10, precision);
    return Math.round(clamped * factor) / factor;
};

const clampInt = (val, fallback, min = 0, max = Infinity) => {
    if (val === "" || val === null || val === undefined) return fallback;
    const parsed = Number(val);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
};

const toBool = (val, fallback = false) => {
    if (typeof val === "boolean") return val;
    if (val === "true") return true;
    if (val === "false") return false;
    return fallback;
};

const validateClockPin = (pin) => {
    const cleaned = String(pin ?? "").trim();
    if (!/^\d{4}$/.test(cleaned)) {
        return {
            valid: false,
            pin: cleaned,
            message: "Time-Clock PIN must be 4 numeric digits",
        };
    }
    return { valid: true, pin: cleaned };
};

const normalizePayProfilePayload = (rawInput = {}, existing = null) => {
    const raw = rawInput && typeof rawInput === "object" ? rawInput : {};
    const prev = existing && typeof existing === "object" ? existing : {};

    const rawPayType = raw.payType !== undefined ? String(raw.payType).trim() : (prev.payType || DEFAULT_PAY_PROFILE.payType);
    const payType = PAY_TYPES.includes(rawPayType) ? rawPayType : DEFAULT_PAY_PROFILE.payType;

    const rawFreq = raw.payFrequency !== undefined
        ? String(raw.payFrequency).trim().toLowerCase()
        : (prev.payFrequency ? String(prev.payFrequency).trim().toLowerCase() : "");
    const payFrequency = PAY_FREQUENCIES.includes(rawFreq) ? rawFreq : inferDefaultPayFrequency(payType);

    const rawBank = raw.bankAccountMeta && typeof raw.bankAccountMeta === "object" ? raw.bankAccountMeta : {};
    const prevBank = prev.bankAccountMeta && typeof prev.bankAccountMeta === "object" ? prev.bankAccountMeta : {};

    return {
        payType,
        payFrequency,
        baseRate: clampNumber(raw.baseRate !== undefined ? raw.baseRate : prev.baseRate, DEFAULT_PAY_PROFILE.baseRate, 0, 10000000, 2),
        overtimeMultiplier: clampNumber(raw.overtimeMultiplier !== undefined ? raw.overtimeMultiplier : prev.overtimeMultiplier, DEFAULT_PAY_PROFILE.overtimeMultiplier, 1, 5, 2),
        standardDailyMinutes: clampInt(raw.standardDailyMinutes !== undefined ? raw.standardDailyMinutes : prev.standardDailyMinutes, DEFAULT_PAY_PROFILE.standardDailyMinutes, 60, 1440),
        standardWeeklyMinutes: clampInt(raw.standardWeeklyMinutes !== undefined ? raw.standardWeeklyMinutes : prev.standardWeeklyMinutes, DEFAULT_PAY_PROFILE.standardWeeklyMinutes, 60, 10080),
        overtimeEligible: raw.overtimeEligible !== undefined ? toBool(raw.overtimeEligible, payType === "hourly") : (prev.overtimeEligible !== undefined ? Boolean(prev.overtimeEligible) : payType === "hourly"),
        taxDeductionPercent: clampNumber(raw.taxDeductionPercent !== undefined ? raw.taxDeductionPercent : prev.taxDeductionPercent, DEFAULT_PAY_PROFILE.taxDeductionPercent, 0, 100, 2),
        bankAccountMeta: {
            accountHolder: String(rawBank.accountHolder !== undefined ? rawBank.accountHolder : (prevBank.accountHolder || "")).trim(),
            ibanOrAccountNo: String(rawBank.ibanOrAccountNo !== undefined ? rawBank.ibanOrAccountNo : (prevBank.ibanOrAccountNo || "")).trim(),
            bankName: String(rawBank.bankName !== undefined ? rawBank.bankName : (prevBank.bankName || "")).trim(),
        },
    };
};

const sanitizePayProfileResponse = (doc) => {
    if (!doc) {
        return {
            ...DEFAULT_PAY_PROFILE,
            bankAccountMeta: { ...DEFAULT_PAY_PROFILE.bankAccountMeta },
        };
    }
    const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
    return {
        _id: obj._id,
        ownerid: obj.ownerid,
        businessid: obj.businessid,
        branchid: obj.branchid,
        employeeid: obj.employeeid,
        payType: PAY_TYPES.includes(obj.payType) ? obj.payType : DEFAULT_PAY_PROFILE.payType,
        payFrequency: resolveEmployeePayFrequency(obj),
        baseRate: typeof obj.baseRate === "number" ? obj.baseRate : DEFAULT_PAY_PROFILE.baseRate,
        overtimeMultiplier: typeof obj.overtimeMultiplier === "number" ? obj.overtimeMultiplier : DEFAULT_PAY_PROFILE.overtimeMultiplier,
        standardDailyMinutes: typeof obj.standardDailyMinutes === "number" ? obj.standardDailyMinutes : DEFAULT_PAY_PROFILE.standardDailyMinutes,
        standardWeeklyMinutes: typeof obj.standardWeeklyMinutes === "number" ? obj.standardWeeklyMinutes : DEFAULT_PAY_PROFILE.standardWeeklyMinutes,
        overtimeEligible: typeof obj.overtimeEligible === "boolean" ? obj.overtimeEligible : DEFAULT_PAY_PROFILE.overtimeEligible,
        taxDeductionPercent: typeof obj.taxDeductionPercent === "number" ? obj.taxDeductionPercent : DEFAULT_PAY_PROFILE.taxDeductionPercent,
        bankAccountMeta: {
            accountHolder: obj.bankAccountMeta?.accountHolder || "",
            ibanOrAccountNo: obj.bankAccountMeta?.ibanOrAccountNo || "",
            bankName: obj.bankAccountMeta?.bankName || "",
        },
        hasClockPin: Boolean(obj.clockPinHash),
        clockPinUpdatedAt: obj.clockPinUpdatedAt || obj.pinUpdatedAt || null,
        pinUpdatedAt: obj.clockPinUpdatedAt || obj.pinUpdatedAt || null,
        createdAt: obj.createdAt || null,
        updatedAt: obj.updatedAt || null,
    };
};

const normalizeLaborSettings = (rawInput = {}, existing = null) => {
    const raw = rawInput && typeof rawInput === "object" ? rawInput : {};
    const prev = existing && typeof existing === "object" ? existing : {};

    const parseCoord = (val, prevVal, min, max) => {
        const candidate = val !== undefined ? val : prevVal;
        if (candidate === "" || candidate === null || candidate === undefined) return null;
        const n = Number(candidate);
        if (!Number.isFinite(n) || n < min || n > max) return null;
        return Math.round(n * 1000000) / 1000000;
    };

    return {
        earlyClockInGraceMins: clampInt(raw.earlyClockInGraceMins !== undefined ? raw.earlyClockInGraceMins : prev.earlyClockInGraceMins, DEFAULT_LABOR_SETTINGS.earlyClockInGraceMins, 0, 120),
        lateClockInThresholdMins: clampInt(raw.lateClockInThresholdMins !== undefined ? raw.lateClockInThresholdMins : prev.lateClockInThresholdMins, DEFAULT_LABOR_SETTINGS.lateClockInThresholdMins, 0, 120),
        requireScheduleToClockIn: raw.requireScheduleToClockIn !== undefined ? toBool(raw.requireScheduleToClockIn, DEFAULT_LABOR_SETTINGS.requireScheduleToClockIn) : Boolean(prev.requireScheduleToClockIn),
        autoPaidBreakMinutes: clampInt(raw.autoPaidBreakMinutes !== undefined ? raw.autoPaidBreakMinutes : prev.autoPaidBreakMinutes, DEFAULT_LABOR_SETTINGS.autoPaidBreakMinutes, 0, 180),
        enableGpsGeofence: raw.enableGpsGeofence !== undefined ? toBool(raw.enableGpsGeofence, DEFAULT_LABOR_SETTINGS.enableGpsGeofence) : Boolean(prev.enableGpsGeofence),
        branchLat: parseCoord(raw.branchLat, prev.branchLat, -90, 90),
        branchLng: parseCoord(raw.branchLng, prev.branchLng, -180, 180),
        radiusMeters: clampInt(raw.radiusMeters !== undefined ? raw.radiusMeters : prev.radiusMeters, DEFAULT_LABOR_SETTINGS.radiusMeters, 25, 5000),
    };
};

const findEmployeeSafely = async (EmployeeModel, employeeParam) => {
    if (!employeeParam) return null;
    const str = String(employeeParam).trim();

    if (mongoose.Types.ObjectId.isValid(str)) {
        try {
            const emp = await EmployeeModel.findOne({ _id: str });
            if (emp) return emp;
        } catch {
            // ignore format errors
        }
        try {
            await connectEmployeeDB();
            const centralConn = getEmployeeDBConnection();
            if (centralConn) {
                const CentralEmp = CentralEmployee(centralConn);
                const centralDoc = await CentralEmp.findOne({ _id: str });
                if (centralDoc && centralDoc.employeeid !== undefined) {
                    const emp = await EmployeeModel.findOne({ employeeid: centralDoc.employeeid });
                    if (emp) return emp;
                }
            }
        } catch {
            // ignore central lookup errors
        }
    }

    if (/^\d+$/.test(str)) {
        try {
            const emp = await EmployeeModel.findOne({ employeeid: Number(str) });
            if (emp) return emp;
        } catch {
            // ignore format errors
        }
    }

    try {
        const empByEmpId = await EmployeeModel.findOne({ empid: str });
        if (empByEmpId) return empByEmpId;
    } catch {
        // ignore format errors
    }

    return null;
};

module.exports = {
    resolveEmployeePayFrequency,
    validateClockPin,
    normalizePayProfilePayload,
    sanitizePayProfileResponse,
    normalizeLaborSettings,
    findEmployeeSafely,
};
