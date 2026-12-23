const Employee = require("../../../models/UserType/employee-model");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/s3Config-admin");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const getEmployee = async (req, res) => {
    try {
        await connectEmployeeDB();
        const empDb = getEmployeeDBConnection() || req.db;
        const employee = await Employee(empDb)
            .findOne({ _id: req.params.employeeId })
            .select("-password -tokens -fcmTokens -__v");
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
        const employee = await Employee(empDb)
            .findOne({ $or: searchConditions })
            .select("-password -tokens -fcmTokens -__v");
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
        const empDoc = await Employee(empDb).findOne({ _id: req.params.employeeId });
        if (!empDoc) return res.status(404).json({ message: "Employee not found" });

        uploadToS3("employee/profile")(req, res, async (uploadErr) => {
            if (uploadErr) {
                return res.status(400).json(getPublicErrorPayload(uploadErr, "Error uploading image"));
            }

            try {
                const { firstName, lastName, email, mobileNumber, address, countryname, statename, cityname, gender } = req.body;

                if (req.file) {
                    if (empDoc.profileurl) {
                        await deleteImageFromS3(empDoc.profileurl, "employee/profile");
                        empDoc.profileurl = req.file.location;
                    }
                    else empDoc.profileurl = req.file.location;
                }

                if (email && email !== empDoc.email) {
                    const existingEmployee = await Employee(empDb).findOne({ email });
                    if (existingEmployee) return res.status(400).json({ message: "Email already registered" });
                }

                empDoc.employeefirstname = firstName;
                empDoc.employeelastname = lastName;
                empDoc.email = email;
                empDoc.phone = mobileNumber;
                empDoc.address = address;
                empDoc.countryname = countryname;
                empDoc.statename = statename;
                empDoc.cityname = cityname;
                empDoc.gender = gender;

                await empDoc.save();
                const safeEmployee = empDoc.toObject();
                delete safeEmployee.password;
                delete safeEmployee.tokens;
                delete safeEmployee.fcmTokens;
                delete safeEmployee.__v;
                return res.status(200).json({ message: "Employee updated successfully", employee: safeEmployee });
            } catch (saveErr) {
                console.log(saveErr.message);
                return res.status(500).json({ message: "Server error" });
            }
        });
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getEmployee, getEmployeeByEmpId, updateEmployee };