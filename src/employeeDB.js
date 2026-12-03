const mongoose = require("mongoose");
require("dotenv").config();

let employeeDBConnection = null;

const connectEmployeeDB = async () => {
    if (!employeeDBConnection) {
        try {
            employeeDBConnection = await mongoose.createConnection(process.env.MONGODB_EMPLOYEE_URI, {});
            const origModel = employeeDBConnection.model.bind(employeeDBConnection);
            employeeDBConnection.model = function (name, schema, collection) {
                if (this.models[name]) {
                    return this.models[name];
                }
                return origModel(name, schema, collection);
            };
            console.log("✅ Employee Database (EmployeeDB) Connected");
        } catch (error) {
           console.log("❌ Employee Database Connection Failed:", error);
            throw error;
        }
    }
    return employeeDBConnection;
};

const getEmployeeDBConnection = () => employeeDBConnection;

module.exports = { connectEmployeeDB, getEmployeeDBConnection };