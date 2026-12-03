const Employee = require("../../../models/UserType/employee-model");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");

const getEmployee = async (req, res) => {
    try {
        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection() || req.db;
        const employee = await Employee(empDb).findOne({ _id: req.params.employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found" });
        return res.status(200).json(employee);
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

const getEmployeeByEmpId = async (req, res) => {
    try {
        const rawId = req.params.empId;
        if (!rawId) {
            return res.status(400).json({ message: "Employee identifier is required" });
        }

        const clean = String(rawId).trim();
        const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        const searchConditions = [
            { empid: { $regex: new RegExp(`^${escaped}$`, "i") } }
        ];

        // Match numeric employeeid if digits
        if (/^\d+$/.test(clean)) {
            searchConditions.push({ employeeid: Number(clean) });
        }

        // Match email
        if (clean.includes("@")) {
            searchConditions.push({ email: { $regex: new RegExp(`^${escaped}$`, "i") } });
        }

        // Match phone (exact or suffix match on last digits)
        const phoneDigits = clean.replace(/\D/g, "");
        if (phoneDigits.length >= 7) {
            searchConditions.push({ phone: { $regex: new RegExp(phoneDigits + "$") } });
        }

        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection() || req.db;
        const employee = await Employee(empDb).findOne({ $or: searchConditions });
        if (!employee) {
            return res.status(404).json({ message: "Employee not found" });
        }
        return res.status(200).json(employee);
    } catch (error) {
        console.log("Error fetching employee:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateEmployee = async (req, res) => {
    try {
        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection() || req.db;
        const employee = await Employee(empDb).findOne({ _id: req.params.employeeId });
        uploadToS3("employee/profile")(req, res, async () => {

            const { firstName, lastName, email, mobileNumber, address, countryname, statename, cityname, gender } = req.body;
            if (!employee) return res.status(404).json({ message: "Employee not found" });

            if (req.file) {
                if (employee.profileurl) {
                    await deleteImageFromS3(employee.profileurl, "employee/profile");
                    employee.profileurl = req.file.location;
                }
                else employee.profileurl = req.file.location;
            }

            if (email && email !== employee.email) {
                const existingEmployee = await Employee(empDb).findOne({ email });
                if (existingEmployee) return res.status(400).json({ message: "Email already registered" });
            }

            employee.employeefirstname = firstName;
            employee.employeelastname = lastName;
            employee.email = email;
            employee.phone = mobileNumber;
            employee.address = address;
            employee.countryname = countryname;
            employee.statename = statename;
            employee.cityname = cityname;
            employee.gender = gender;

            await employee.save();
            return res.status(200).json({ message: "Employee updated successfully", employee });
        });
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getEmployee, getEmployeeByEmpId, updateEmployee };