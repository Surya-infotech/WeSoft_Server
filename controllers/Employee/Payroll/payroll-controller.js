const jwt = require("jsonwebtoken");
const Owner = require("../../../models/UserType/owner-model");
const EmployeeCentral = require("../../../models/UserType/employee-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const GeneralSetting = require("../../../models/AdminPanel/System/Setting/generalsetting-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const PayrollRun = require("../../../models/Owner/HRMS/payroll-run-model");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { extractEmployeeTokenFromCookieOrHeader } = require("../../../utils/cookieConfig");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { buildPayslipPdfBuffer } = require("../../../utils/payrollHelper");

const resolveAuthenticatedEmployeePayrollContext = async (req) => {
    const rawToken = extractEmployeeTokenFromCookieOrHeader(req);
    if (!rawToken) return { errorStatus: 401, errorMessage: "Authorization token required" };

    let decoded;
    try {
        decoded = jwt.verify(rawToken, process.env.JWT_KEY);
    } catch {
        return { errorStatus: 401, errorMessage: "Invalid or expired token" };
    }
    if (!decoded?.employeeId) {
        return { errorStatus: 403, errorMessage: "Employee account required" };
    }

    await connectEmployeeDB();
    const empDb = getEmployeeDBConnection();
    const centralEmployee = await EmployeeCentral(empDb)
        .findOne({ _id: decoded.employeeId, "tokens.token": rawToken })
        .select("-password");
    if (!centralEmployee) {
        return { errorStatus: 401, errorMessage: "Employee session not found" };
    }

    const activeJob = await JobHistory(empDb)
        .findOne({
            employeeid: centralEmployee.employeeid,
            status: true,
            availabilitystatus: "Active",
        })
        .lean();
    if (!activeJob) {
        return { errorStatus: 404, errorMessage: "No active branch assignment found" };
    }

    await connectAdminDB();
    const adminDb = getAdminDBConnection();
    const owner = await findOwnerSafely(Owner(adminDb), activeJob.ownerid);
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner workspace not found" };
    }

    const moduleError = await verifyHrmsModuleEnabled(adminDb, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, activeJob.branchid);
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };

    const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

    const [employee, miscSetting, generalSetting] = await Promise.all([
        EmployeeModel.findOne({
            employeeid: centralEmployee.employeeid,
            branchid: branch.branchid,
            status: true,
        }).lean(),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        GeneralSetting(adminDb).findOne({}, { softwarename: 1 }).lean(),
    ]);

    if (!employee) {
        return { errorStatus: 404, errorMessage: "Active branch employee profile not found" };
    }

    const currencyDetails = {
        currency: branch?.currency || "",
        currencysymbol: branch?.currencysymbol || "$",
        currencyposition: branch?.currencyposition || "left",
        decimal: branch?.decimal ?? 2,
        thousandseparator: branch?.thousandseparator || ",",
        decimalseparator: branch?.decimalseparator || ".",
    };

    return {
        owner,
        ownerDbConnection,
        branch,
        employee,
        currencyDetails,
        timeZone: miscSetting?.timeZone || "UTC",
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        softwareName: generalSetting?.softwarename || "SavoryOps",
    };
};

const my_payslips = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeePayrollContext(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const PayrollRunModel =
            ctx.ownerDbConnection.models.PayrollRun ||
            ctx.ownerDbConnection.model("PayrollRun", PayrollRun);

        const runs = await PayrollRunModel.find({
            ownerid: ctx.owner.ownerid,
            branchid: ctx.branch.branchid,
            status: { $in: ["finalized", "paid"] },
            "entries.employeeid": Number(ctx.employee.employeeid),
        })
            .sort({ periodEndDate: -1, createdAt: -1 })
            .lean();

        const payslips = runs
            .map((run) => {
                const entry = (run.entries || []).find(
                    (e) => Number(e.employeeid) === Number(ctx.employee.employeeid)
                );
                if (!entry) return null;
                return {
                    payrollRunId: run.payrollRunId,
                    periodName: run.periodName,
                    periodStartDate: run.periodStartDate,
                    periodEndDate: run.periodEndDate,
                    frequency: run.frequency,
                    status: run.status,
                    finalizedAtUtc: run.finalizedAtUtc,
                    paidAtUtc: run.paidAtUtc,
                    entry,
                };
            })
            .filter(Boolean);

        return res.status(200).json({
            payslips,
            branchName: ctx.branch.branchname,
            currencyDetails: ctx.currencyDetails,
            dateFormat: ctx.dateFormat,
            timeZone: ctx.timeZone,
        });
    } catch (error) {
        console.error("Error fetching employee payslips:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const download_my_payslip_pdf = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeePayrollContext(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const PayrollRunModel =
            ctx.ownerDbConnection.models.PayrollRun ||
            ctx.ownerDbConnection.model("PayrollRun", PayrollRun);

        const run = await PayrollRunModel.findOne({
            ownerid: ctx.owner.ownerid,
            branchid: ctx.branch.branchid,
            payrollRunId: req.params.payrollRunId,
            status: { $in: ["finalized", "paid"] },
        }).lean();

        if (!run) return res.status(404).json({ message: "Payslip not found" });

        const entry = (run.entries || []).find(
            (e) => Number(e.employeeid) === Number(ctx.employee.employeeid)
        );
        if (!entry) return res.status(404).json({ message: "Payslip entry not found" });

        const pdfBuffer = buildPayslipPdfBuffer({
            run,
            entry,
            branchName: ctx.branch?.branchname || "",
            businessName: ctx.branch?.businessname || "",
            currencyDetails: ctx.currencyDetails,
            dateFormat: ctx.dateFormat,
            softwareName: ctx.softwareName || "SavoryOps",
        });
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="payslip_${run.payrollRunId}.pdf"`);
        return res.status(200).send(pdfBuffer);
    } catch (error) {
        console.error("Error generating employee payslip PDF:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    my_payslips,
    download_my_payslip_pdf,
};
