const mongoose = require("mongoose");

const datetimeSchema = new mongoose.Schema({
    employeeid: {
        type: Number,
        require: true,
    },
    dateformat: {
        type: String,
        require: true,
    },
    timeformat: {
        type: String,
        require: true,
    },
    timezone: {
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
});

const DateTime = (db) => db.model("DateTime", datetimeSchema);

module.exports = DateTime;