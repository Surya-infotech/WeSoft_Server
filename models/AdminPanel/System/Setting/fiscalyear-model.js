const mongoose = require("mongoose");

const fiscalyearSchema = new mongoose.Schema({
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

const FiscalYearSetting = (db) => db.model("FiscalYearSetting", fiscalyearSchema);

module.exports = FiscalYearSetting;