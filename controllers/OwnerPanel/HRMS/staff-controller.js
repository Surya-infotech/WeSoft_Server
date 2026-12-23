const bcrypt = require("bcryptjs");
const Owner = require("../../../models/UserType/owner-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { findOwnerSafely } = require("../../../utils/attendanceHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const {
    validateClockPin,
    normalizePayProfilePayload,
    sanitizePayProfileResponse,
    findEmployeeSafely,
} = require("../../../utils/staffPayHelper");

const resolveTenantEmployee = async (req, { requireEdit = false } = {}) => {
    const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(req, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const permKey = requireEdit ? "run_payroll" : "view_timesheets";
    const permError = await verifyManagerPermission(req, ownerDbConnection, permKey);
    if (permError) {
        // Also allow managers with employee/payroll access cleanly
        const secondaryKey = requireEdit ? "edit_timesheets" : "view_payroll";
        const secondaryError = await verifyManagerPermission(req, ownerDbConnection, secondaryKey);
        if (secondaryError) return permError;
    }

    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
    const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
    if (!employee) return { errorStatus: 404, errorMessage: "Employee not found" };

    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const [branch, miscSetting] = await Promise.all([
        BranchModel.findOne({ branchid: employee.branchid }),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
    ]);

    return {
        owner,
        ownerDbConnection,
        employee,
        branch,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
    };
};

const findOrFallbackPayProfile = async (PayProfileModel, employee) => {
    let profile = await PayProfileModel.findOne({
        branchid: employee.branchid,
        employeeid: employee.employeeid,
    });
    if (!profile) {
        profile = await PayProfileModel.findOne({ employeeid: employee.employeeid });
    }
    return profile;
};

const get_pay_profile = async (req, res) => {
    try {
        const ctx = await resolveTenantEmployee(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, employee, branch, dateFormat } = ctx;
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const profile = await findOrFallbackPayProfile(PayProfileModel, employee);

        return res.status(200).json({
            employeeid: employee.employeeid,
            branchid: employee.branchid,
            branchname: branch?.branchname || employee.branchname || "",
            dateFormat,
            currencysymbol: branch?.currencysymbol || "",
            currencyposition: branch?.currencyposition || "left",
            decimal: branch?.decimal !== undefined ? branch.decimal : 2,
            thousandseparator: branch?.thousandseparator !== undefined ? branch.thousandseparator : ",",
            decimalseparator: branch?.decimalseparator !== undefined ? branch.decimalseparator : ".",
            payProfile: sanitizePayProfileResponse(profile),
        });
    } catch (error) {
        console.log("Error fetching pay profile:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_pay_profile = async (req, res) => {
    try {
        const ctx = await resolveTenantEmployee(req, { requireEdit: true });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, employee } = ctx;
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const existing = await findOrFallbackPayProfile(PayProfileModel, employee);
        const normalized = normalizePayProfilePayload(req.body, existing);
        const now = new Date().toISOString();

        let savedProfile;
        if (existing) {
            existing.ownerid = owner.ownerid;
            existing.businessid = employee.businessid;
            existing.branchid = employee.branchid;
            existing.payType = normalized.payType;
            existing.payFrequency = normalized.payFrequency;
            existing.baseRate = normalized.baseRate;
            existing.overtimeMultiplier = normalized.overtimeMultiplier;
            existing.standardDailyMinutes = normalized.standardDailyMinutes;
            existing.standardWeeklyMinutes = normalized.standardWeeklyMinutes;
            existing.overtimeEligible = normalized.overtimeEligible;
            existing.taxDeductionPercent = normalized.taxDeductionPercent;
            existing.bankAccountMeta = normalized.bankAccountMeta;
            existing.updatedAt = now;
            savedProfile = await existing.save();
        } else {
            savedProfile = await PayProfileModel.create({
                ownerid: owner.ownerid,
                businessid: employee.businessid,
                branchid: employee.branchid,
                employeeid: employee.employeeid,
                clockPinHash: "",
                clockPinUpdatedAt: null,
                ...normalized,
                createdAt: now,
                updatedAt: now,
            });
        }

        return res.status(200).json({
            message: "Pay profile updated successfully",
            payProfile: sanitizePayProfileResponse(savedProfile),
        });
    } catch (error) {
        console.log("Error updating pay profile:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const set_clock_pin = async (req, res) => {
    try {
        const ctx = await resolveTenantEmployee(req, { requireEdit: true });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const rawPin = req.body?.clockPin !== undefined ? req.body.clockPin : req.body?.pin;
        const check = validateClockPin(rawPin);
        if (!check.valid) {
            return res.status(400).json({ message: check.message });
        }

        const { owner, ownerDbConnection, employee } = ctx;
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);

        // Enforce per-branch PIN uniqueness across all other staff in this branch
        const branchPeers = await PayProfileModel.find({
            branchid: employee.branchid,
            employeeid: { $ne: employee.employeeid },
            clockPinHash: { $exists: true, $nin: ["", null] },
        }).select("employeeid clockPinHash");

        for (const peer of branchPeers) {
            const isMatch = await bcrypt.compare(check.pin, peer.clockPinHash);
            if (isMatch) {
                return res.status(409).json({
                    message: "This Time-Clock PIN is already assigned to another staff member in this branch",
                });
            }
        }

        const hash = await bcrypt.hash(check.pin, 10);
        const now = new Date().toISOString();
        let profile = await findOrFallbackPayProfile(PayProfileModel, employee);

        if (profile) {
            profile.ownerid = owner.ownerid;
            profile.businessid = employee.businessid;
            profile.branchid = employee.branchid;
            profile.clockPinHash = hash;
            profile.clockPinUpdatedAt = now;
            profile.updatedAt = now;
            profile = await profile.save();
        } else {
            const defaults = normalizePayProfilePayload({}, null);
            profile = await PayProfileModel.create({
                ownerid: owner.ownerid,
                businessid: employee.businessid,
                branchid: employee.branchid,
                employeeid: employee.employeeid,
                clockPinHash: hash,
                clockPinUpdatedAt: now,
                ...defaults,
                createdAt: now,
                updatedAt: now,
            });
        }

        return res.status(200).json({
            message: "Time-Clock PIN updated successfully",
            payProfile: sanitizePayProfileResponse(profile),
        });
    } catch (error) {
        console.log("Error setting clock PIN:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const clear_clock_pin = async (req, res) => {
    try {
        const ctx = await resolveTenantEmployee(req, { requireEdit: true });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, employee } = ctx;
        const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
        const profile = await findOrFallbackPayProfile(PayProfileModel, employee);

        if (profile) {
            profile.clockPinHash = "";
            profile.clockPinUpdatedAt = null;
            profile.updatedAt = new Date().toISOString();
            await profile.save();
        }

        return res.status(200).json({
            message: "Time-Clock PIN cleared successfully",
            payProfile: sanitizePayProfileResponse(profile),
        });
    } catch (error) {
        console.log("Error clearing clock PIN:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_pay_profile,
    update_pay_profile,
    set_clock_pin,
    clear_clock_pin,
};