const DateTime = require("../../../models/Employee/Setting/datetime-model");
const Employee = require("../../../models/UserType/employee-model");
const { resolveEmployeeConnection } = require("../../../utils/dbConnectionResolvers");

const get_datetime = async (req, res) => {
    try {
        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable." });
        const employee = await Employee(empDb).findOne({ _id: req.params.employeeId });
        if (!employee) return res.status(404).json({ message: "Employee not found." });
        const DateTimeModel = DateTime(empDb);
        const datetime = await DateTimeModel.findOne({ employeeid: employee.employeeid });
        return res.status(200).json(datetime);
    } catch (error) {
        console.log('Error fetching DateTime:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_datetime = async (req, res) => {
    try {
        const { dateformat, timeformat, timezone } = req.body;
        const employeeId = req.params.employeeId;

        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) return res.status(500).json({ message: "Employee database unavailable." });
        const employee = await Employee(empDb).findOne({ _id: employeeId });
        if (!employee) return res.status(404).json({ message: 'Employee not found.' });

        const DateTimeModel = DateTime(empDb);
        const existingDateTime = await DateTimeModel.findOne({ employeeid: employee.employeeid });

        if (!existingDateTime) {
            const newDateTime = new DateTimeModel({
                employeeid: employee.employeeid,
                dateformat,
                timeformat,
                timezone,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            const updatedDateTime = await newDateTime.save();
            return res.status(201).json({ message: 'Date & Time settings created successfully!', updatedDateTime });
        }

        existingDateTime.dateformat = dateformat;
        existingDateTime.timeformat = timeformat;
        existingDateTime.timezone = timezone;
        existingDateTime.updatedAt = new Date().toISOString();

        const updatedDateTime = await existingDateTime.save();
        return res.status(200).json({ message: 'Date & Time settings updated successfully!', updatedDateTime });
    } catch (error) {
        console.log('Error updating DateTime:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_datetime, edit_datetime }; 