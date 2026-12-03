const mongoose = require("mongoose");

const jobhistorySchema = new mongoose.Schema({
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
        require: false,
    },
});

const JobHistory = (db) => db.model("JobHistory", jobhistorySchema);

module.exports = JobHistory;