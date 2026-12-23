const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee = require("../../../models/UserType/employee-model");
const { resolveEmployeeConnection } = require("../../../utils/dbConnectionResolvers");

const getJobHistoryByEmployeeId = async (req, res) => {
    try {
        const { employeeId } = req.params;
        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) {
            return res.status(500).json({ message: "Employee database unavailable." });
        }
        const employee = await Employee(empDb).findOne({ _id: employeeId });
        if (!employee) {
            return res.status(404).json({ message: "Employee not found." });
        }
        const jobHistory = await JobHistory(empDb).find({ employeeid: employee.employeeid }).sort({ joiningdate: -1 });
        if (!jobHistory) {
            return res.status(404).json({ message: "No job history found for this employee." });
        }
        return res.status(200).json(jobHistory);
    } catch (error) {
        console.log("Error fetching job history:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getJobHistoryByEmployeeId };