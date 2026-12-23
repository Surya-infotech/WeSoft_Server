const mongoose = require("mongoose");

const employeeSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    joiningdate: {
        type: String,
        require: true,
    },
    employeeid: {
        type: Number,
        require: true,
    },
    profileurl: {
        type: String,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    branchid: {
        type: Number,
        require: true,
    },
    businessname: {
        type: String,
        require: true,
    },
    branchname: {
        type: String,
        require: true,
    },
    employeefirstname: {
        type: String,
        require: true,
    },
    employeelastname: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    role: {
        type: String,
        require: true,
    },
    status: {
        type: Boolean,
        require: true,
    },
    availabilitystatus: {
        type: String,
        require: true,
    },
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    }
}, { collection: "employees" });

module.exports = employeeSchema;    