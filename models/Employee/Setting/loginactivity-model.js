const mongoose = require('mongoose');

const employeeLoginActivitySchema = new mongoose.Schema({
    loginacitivityid: {
        type: Number,
        required: true
    },
    employeeid: {
        type: Number,
        required: true
    },
    ownerid: {
        type: Number,
        required: false
    },
    browserdetails: {
        type: String,
        required: true
    },
    ipaddress: {
        type: String,
        required: true
    },
    device: {
        type: String,
        required: true
    },
    location: {
        type: String,
        required: true
    },
    login: {
        type: String,
        required: true
    }
});

module.exports = employeeLoginActivitySchema;