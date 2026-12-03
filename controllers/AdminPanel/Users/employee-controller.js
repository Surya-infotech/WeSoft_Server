const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const Employee = require("../../../models/UserType/employee-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");

const get_employee_details = async (req, res) => {
    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const EmployeeModel = Employee(employeeDbConnection);

        const result = await paginateQuery(EmployeeModel, req.query, {
            searchFields: ['employeefirstname', 'employeelastname', 'email', 'phone', 'empid', 'cityname', 'statename', 'countryname', 'address'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json(result);
        }
        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching employee details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateemployee_status = async (req, res) => {
    try {
        const { employeeid } = req.params;
        const { status } = req.body;

        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const EmployeeModel = Employee(employeeDbConnection);

        const prevEmployee = await EmployeeModel.findById(employeeid);
        if (!prevEmployee) return res.status(404).json({ message: "Employee not found" });

        const oldStatus = prevEmployee.status;
        prevEmployee.status = status;
        prevEmployee.updatedAt = new Date().toISOString();
        await prevEmployee.save();
        const employee = prevEmployee;

        const empName = [employee.employeefirstname, employee.employeelastname].filter(Boolean).join(" ") || "Employee";
        await logAuditEvent(req, {
            action: "Employee Status Changed",
            category: "Users",
            description: `Changed status for employee "${empName}" (${employee.email}) to ${status ? "Active" : "Inactive"}`,
            targetResource: {
                resourceType: "Employee",
                resourceId: employee._id,
                resourceName: empName,
            },
            changes: {
                before: { status: Boolean(oldStatus) },
                after: { status: Boolean(status) },
            },
            metadata: { email: employee.email, empid: employee.empid },
        });

        return res.status(200).json(employee);
    } catch (error) {
        console.log("Error updating Employee status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_employee_details, updateemployee_status };