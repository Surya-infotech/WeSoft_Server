const mongoose = require("mongoose");

const fiscalyearSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    fiscalyearid: {
        type: Number,
        required: true,
    },
    fiscalyear: {
        type: String,
        required: true,
    },
    startdate: {
        type: String,
        required: true,
    },
    enddate: {
        type: String,
        required: true,
    },
    status: {
        type: String,
        required: true,
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        required: true
    }
});

module.exports = fiscalyearSchema;