const mongoose = require("mongoose");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const EmployeePermission_Owner = require("../../../models/Owner/HRMS/employeepermission-model");
const EmployeePayProfile = require("../../../models/Owner/HRMS/employee-pay-profile-model");
const { sanitizePayProfileResponse } = require("../../../utils/staffPayHelper");
const { normalizePermissionsWithGranularFlags } = require("../../../utils/hrmsPermissionHelper");
const Branch = require("../../../models/Owner/Main/branch-model");
const jobhistorySchema = require("../../../models/Employee/Profile/jobhistory-model-owner");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const Employee = require("../../../models/UserType/employee-model");
const DateTime = require("../../../models/Employee/Setting/datetime-model");
const jwt = require("jsonwebtoken");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { findOwnerSafely } = require("../../../utils/attendanceHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");

const resolveHrmsEmployeeOwner = async (req, requiredPermission = null) => {
    const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    if (requiredPermission) {
        const permError = await verifyManagerPermission(req, ownerDbConnection, requiredPermission);
        if (permError) return permError;
    }

    return { owner, ownerDbConnection };
};

function generateRandomString(length) {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    return result;
}

const get_employee = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, [
            "view_employee",
            "view_timesheets",
            "view_shift_roster",
            "view_payroll",
        ]);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const baseFilter = { ownerid: owner.ownerid };
        const selectedBranch = req.params.selectedBranch;
        if (selectedBranch && selectedBranch !== "all") {
            const numericBranch = Number(selectedBranch);
            if (!Number.isFinite(numericBranch)) {
                return res.status(400).json({ message: "Invalid selectedBranch" });
            }
            baseFilter.branchid = numericBranch;
        }

        const result = await paginateQuery(EmployeeModel, req.query, {
            baseFilter,
            searchFields: ['employeefirstname', 'employeelastname', 'empid', 'email', 'phone', 'role'],
            defaultSort: { createdAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json({
                data: result.data,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching Employee:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_employee = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "add_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const { employeeid, empid, branchid, branchname, joiningdate, profileurl, employeefirstname, employeelastname, role, email, phone } = req.body;

        const existingActiveEmployee = await EmployeeModel.findOne({ employeeid: employeeid, status: true, availabilitystatus: "Active" });

        if (existingActiveEmployee) {
            return res.status(409).json({ message: `Employee is already in the system and has an Active status.` });
        }

        const branch = await BranchModel.findOne({ branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const newEmployee = new EmployeeModel({
            ownerid: owner.ownerid,
            employeeid,
            empid: empid || "",
            profileurl,
            branchid,
            branchname,
            businessid: branch.businessid,
            businessname: branch.businessname,
            employeefirstname,
            employeelastname,
            joiningdate,
            role,
            email,
            phone,
            status: true,
            availabilitystatus: "Active",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const savedEmployee = await newEmployee.save();

        try {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (!employeeDbConnection) {
                return res.status(201).json({
                    message: 'Employee added successfully to your organization, but failed to record job history.',
                    employee: savedEmployee
                });
            }

            const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);

            // Mark any previous job history records as Inactive and status: false
            await JobHistoryModel.updateMany(
                {
                    employeeid: savedEmployee.employeeid,
                    ownerid: savedEmployee.ownerid
                },
                {
                    availabilitystatus: "Inactive",
                    status: false
                }
            );

            const newJobHistory = new JobHistoryModel({
                ownerid: savedEmployee.ownerid,
                businessid: savedEmployee.businessid,
                businessname: savedEmployee.businessname,
                branchid: savedEmployee.branchid,
                branchname: savedEmployee.branchname,
                employeeid: savedEmployee.employeeid,
                role: savedEmployee.role,
                joiningdate: savedEmployee.joiningdate,
                status: savedEmployee.status !== undefined ? savedEmployee.status : true,
                availabilitystatus: savedEmployee.availabilitystatus || "Active",
            });

            await newJobHistory.save();

        } catch (jobHistoryError) {
            console.error("Job history save error:", jobHistoryError);
            return res.status(201).json({
                message: 'Employee added successfully to your organization, but failed to record job history.',
                employee: savedEmployee
            });
        }

        return res.status(201).json({ message: 'Employee added successfully to your organization.', employee: savedEmployee });

    } catch (error) {
        console.log('Error adding employee to owner database:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_employee = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "add_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;

        const { firstName, lastName, email, phone, branchid, role, joiningdate } = req.body;

        if (!firstName || !lastName || !email || !phone || !branchid || !role || !joiningdate) {
            return res.status(400).json({ message: "All required fields must be provided" });
        }

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const branch = await BranchModel.findOne({ branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const Emp = Employee(employeeDbConnection);
        const DateTimeModel = DateTime(employeeDbConnection);

        const existingEmployee = await Emp.findOne({ email: email.trim().toLowerCase() });
        if (existingEmployee) return res.status(400).json({ message: "Email already registered" });

        const existingEmployeeByPhone = await Emp.findOne({ phone: phone.trim() });
        if (existingEmployeeByPhone) return res.status(400).json({ message: "Phone number already registered" });

        const maxEmployeeId = await Emp.findOne().sort({ employeeid: -1 });
        const nextEmployeeId = maxEmployeeId ? parseInt(maxEmployeeId.employeeid) + 1 : 1;
        let empid;
        let empidExists;

        do {
            empid = generateRandomString(10);
            empidExists = await Emp.findOne({ empid: empid });
        } while (empidExists);

        const newCentralEmployee = new Emp({
            employeeid: nextEmployeeId,
            empid,
            employeefirstname: firstName.trim(),
            employeelastname: lastName.trim(),
            email: email.trim().toLowerCase(),
            phone: phone.trim(),
            profileurl: "",
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        const token = jwt.sign(
            { employeeId: newCentralEmployee._id.toString() },
            process.env.JWT_KEY
        );
        newCentralEmployee.tokens = [
            {
                token: token,
                device: "System",
                browser: "Admin",
                ipaddress: "Unknown",
                createdAt: new Date().toISOString(),
            }
        ];
        await newCentralEmployee.save();

        const defaultDateTimeSettings = new DateTimeModel({
            employeeid: newCentralEmployee.employeeid,
            dateformat: 'DD/MM/YYYY',
            timeformat: 'hh:mm A',
            timezone: 'Asia/Kolkata',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });
        await defaultDateTimeSettings.save();

        const newOwnerEmployee = new EmployeeModel({
            ownerid: owner.ownerid,
            employeeid: newCentralEmployee.employeeid,
            empid: newCentralEmployee.empid,
            profileurl: "",
            branchid,
            branchname: branch.branchname,
            businessid: branch.businessid,
            businessname: branch.businessname,
            employeefirstname: firstName.trim(),
            employeelastname: lastName.trim(),
            joiningdate,
            role,
            email: email.trim().toLowerCase(),
            phone: phone.trim(),
            status: true,
            availabilitystatus: "Active",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const savedEmployee = await newOwnerEmployee.save();

        try {
            const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
            const newJobHistory = new JobHistoryModel({
                ownerid: savedEmployee.ownerid,
                businessid: savedEmployee.businessid,
                businessname: savedEmployee.businessname,
                branchid: savedEmployee.branchid,
                branchname: savedEmployee.branchname,
                employeeid: savedEmployee.employeeid,
                role: savedEmployee.role,
                joiningdate: savedEmployee.joiningdate,
                status: savedEmployee.status,
                availabilitystatus: savedEmployee.availabilitystatus,
            });
            await newJobHistory.save();
        } catch (jobHistoryError) {
            console.log('Error recording job history:', jobHistoryError);
        }

        return res.status(201).json({
            message: "Employee account created and added successfully",
            employee: savedEmployee,
            empid: newCentralEmployee.empid
        });
    } catch (error) {
        console.log("Error creating employee:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const findEmployeeSafely = async (EmployeeModel, employeeParam) => {
    if (!employeeParam) return null;
    const str = String(employeeParam).trim();

    // 1. Try finding by Tenant _id if valid ObjectId
    if (mongoose.Types.ObjectId.isValid(str)) {
        try {
            const emp = await EmployeeModel.findOne({ _id: str });
            if (emp) return emp;
        } catch {
            // Ignore format errors
        }
    }

    // 2. If valid ObjectId and not found in Tenant DB, check Central DB (in case central _id was passed)
    if (mongoose.Types.ObjectId.isValid(str)) {
        try {
            await connectEmployeeDB();
            const centralConn = getEmployeeDBConnection();
            if (centralConn) {
                const CentralEmp = Employee(centralConn);
                const centralDoc = await CentralEmp.findOne({ _id: str });
                if (centralDoc && centralDoc.employeeid !== undefined) {
                    const emp = await EmployeeModel.findOne({ employeeid: centralDoc.employeeid });
                    if (emp) return emp;
                }
            }
        } catch (centralErr) {
            console.log("Error querying Central DB by ObjectId in findEmployeeSafely:", centralErr);
        }
    }

    // 3. Try finding by numeric employeeid ONLY if str is purely digits
    if (/^\d+$/.test(str)) {
        try {
            const emp = await EmployeeModel.findOne({ employeeid: Number(str) });
            if (emp) return emp;
        } catch {
            // Ignore format errors
        }
    }

    // 4. Try finding by string empid (e.g. "EMP001")
    try {
        const empByEmpId = await EmployeeModel.findOne({ empid: str });
        if (empByEmpId) return empByEmpId;
    } catch {
        // Ignore format errors
    }

    return null;
};

const updateemployee_status = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "manage_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const isStatusActive = req.body.status === "Active" || req.body.status === true;

        const updatedEmployee = await EmployeeModel.findByIdAndUpdate(
            employee._id,
            {
                status: isStatusActive,
                availabilitystatus: isStatusActive ? "Active" : "Inactive"
            },
            { new: true }
        );

        // Update job history in employee database - target only the latest/current job record
        try {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (employeeDbConnection) {
                const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);

                const latestJob = await JobHistoryModel.findOne({
                    employeeid: employee.employeeid,
                    ownerid: owner.ownerid
                }).sort({ joiningdate: -1, _id: -1 });

                if (latestJob) {
                    latestJob.status = isStatusActive;
                    latestJob.availabilitystatus = isStatusActive ? "Active" : "Inactive";
                    await latestJob.save();
                }
            }
        } catch (jobHistoryError) {
            console.log('Error updating employee job history:', jobHistoryError);
            // Continue even if job history update fails
        }

        return res.status(200).json(updatedEmployee);
    } catch (error) {
        console.log("Error updating Employee status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deleteemployee = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "delete_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        await EmployeeModel.deleteOne({ _id: employee._id });

        return res.status(200).json({ message: "Employee deleted successfully" });
    } catch (error) {
        console.log("Error deleting Employee:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_employee_by_id = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, ["view_employee", "view_timesheets", "view_payroll"]);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const employeeObj = employee.toObject();

        try {
            const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
            let payProfileDoc = await PayProfileModel.findOne({
                branchid: employee.branchid,
                employeeid: employee.employeeid,
            });
            if (!payProfileDoc) {
                payProfileDoc = await PayProfileModel.findOne({ employeeid: employee.employeeid });
            }
            employeeObj.payProfile = sanitizePayProfileResponse(payProfileDoc);
        } catch (payErr) {
            console.log("Error fetching employee pay profile:", payErr);
        }

        try {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (employeeDbConnection) {
                const EmpModel = Employee(employeeDbConnection);
                const centralEmp = await EmpModel.findOne({ employeeid: employee.employeeid });
                if (centralEmp && centralEmp.empid) {
                    employeeObj.empid = centralEmp.empid;
                }
            }
        } catch (e) {
            console.log("Error checking central employee empid:", e);
        }

        return res.status(200).json(employeeObj);
    } catch (error) {
        console.log("Error fetching employee details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_employee_job_history = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "view_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) {
            return res.status(500).json({ message: "Failed to connect to employee database" });
        }

        const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
        const jobHistory = await JobHistoryModel.find({
            employeeid: employee.employeeid
        }).sort({ joiningdate: -1, _id: -1 });

        return res.status(200).json(jobHistory || []);
    } catch (error) {
        console.log("Error fetching employee job history:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_employee = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "manage_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const { branchid, role } = req.body;
        if (!branchid || !role) {
            return res.status(400).json({ message: "Branch and Role are required" });
        }

        const branch = await BranchModel.findOne({ branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const isBranchChanged = String(employee.branchid) !== String(branch.branchid);
        const isRoleChanged = String(employee.role).trim() !== String(role).trim();

        employee.branchid = branch.branchid;
        employee.branchname = branch.branchname;
        employee.businessid = branch.businessid;
        employee.businessname = branch.businessname;
        employee.role = role.trim();
        employee.updatedAt = new Date().toISOString();

        const updatedEmployee = await employee.save();

        if (isBranchChanged) {
            try {
                const PayProfileModel = ownerDbConnection.model("EmployeePayProfile", EmployeePayProfile);
                await PayProfileModel.updateMany(
                    { employeeid: employee.employeeid },
                    {
                        branchid: branch.branchid,
                        businessid: branch.businessid,
                        updatedAt: new Date().toISOString(),
                    }
                );
            } catch (paySyncErr) {
                console.log("Error syncing employee pay profile branch:", paySyncErr);
            }
        }

        if (isBranchChanged || isRoleChanged) {
            try {
                await connectEmployeeDB();
                const employeeDbConnection = getEmployeeDBConnection();
                if (employeeDbConnection) {
                    const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);

                    // Mark all previous job history records as Inactive and status: false
                    await JobHistoryModel.updateMany(
                        {
                            employeeid: employee.employeeid,
                            ownerid: owner.ownerid
                        },
                        {
                            availabilitystatus: "Inactive",
                            status: false
                        }
                    );

                    const newJobHistory = new JobHistoryModel({
                        ownerid: owner.ownerid,
                        businessid: branch.businessid,
                        businessname: branch.businessname,
                        branchid: branch.branchid,
                        branchname: branch.branchname,
                        employeeid: employee.employeeid,
                        role: role.trim(),
                        joiningdate: new Date().toISOString().split('T')[0],
                        status: true,
                        availabilitystatus: "Active",
                    });
                    await newJobHistory.save();
                }
            } catch (jobHistoryError) {
                console.log('Error recording updated job history:', jobHistoryError);
            }
        }

        return res.status(200).json({ message: "Employee updated successfully", employee: updatedEmployee });
    } catch (error) {
        console.log("Error updating Employee:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_employee_permissions = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        // Allow a logged-in Manager to fetch their own permissions; reading others requires view_employee
        const isSelfFetch =
            req.user?.employeeid && Number(req.user.employeeid) === Number(employee.employeeid);
        if (!isSelfFetch) {
            const permError = await verifyManagerPermission(req, ownerDbConnection, "view_employee");
            if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });
        }

        const permissionRecord = await EmployeePermissionModel.findOne({
            employeeid: employee.employeeid
        });

        if (permissionRecord && permissionRecord.permissions) {
            return res.status(200).json({
                employeeid: employee.employeeid,
                permissions: normalizePermissionsWithGranularFlags(permissionRecord.permissions),
                updatedAt: permissionRecord.updatedAt
            });
        }

        // Return empty or default permissions object
        return res.status(200).json({
            employeeid: employee.employeeid,
            permissions: {},
            updatedAt: null
        });
    } catch (error) {
        console.log("Error fetching employee permissions:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_employee_permissions = async (req, res) => {
    try {
        const ctx = await resolveHrmsEmployeeOwner(req, "manage_employee");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        const { owner, ownerDbConnection } = ctx;

        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission_Owner);

        const employee = await findEmployeeSafely(EmployeeModel, req.params.employeeId);
        if (!employee) return res.status(404).json({ message: "Employee not found" });

        const { permissions } = req.body;
        if (!permissions || typeof permissions !== 'object') {
            return res.status(400).json({ message: "Invalid permissions data" });
        }
        const normalizedPermissions = normalizePermissionsWithGranularFlags(permissions);

        let permissionRecord = await EmployeePermissionModel.findOne({
            employeeid: employee.employeeid
        });

        const now = new Date().toISOString();

        if (permissionRecord) {
            permissionRecord.permissions = normalizedPermissions;
            permissionRecord.ownerid = owner.ownerid;
            permissionRecord.businessid = employee.businessid;
            permissionRecord.branchid = employee.branchid;
            permissionRecord.employeeid = employee.employeeid;
            permissionRecord.updatedAt = now;
            await permissionRecord.save();
        } else {
            permissionRecord = new EmployeePermissionModel({
                ownerid: owner.ownerid,
                businessid: employee.businessid,
                branchid: employee.branchid,
                employeeid: employee.employeeid,
                permissions: normalizedPermissions,
                createdAt: now,
                updatedAt: now
            });
            await permissionRecord.save();
        }

        return res.status(200).json({
            message: "Permissions updated successfully",
            permissions: permissionRecord.permissions,
            updatedAt: permissionRecord.updatedAt
        });
    } catch (error) {
        console.log("Error updating employee permissions:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_employee,
    add_employee,
    create_employee,
    updateemployee_status,
    deleteemployee,
    get_employee_by_id,
    get_employee_job_history,
    update_employee,
    get_employee_permissions,
    update_employee_permissions
};