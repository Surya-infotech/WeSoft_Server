const mongoose = require("mongoose");

const fiscalyearSchema = new mongoose.Schema({
    fiscalyearid: {
        type: Number,
        require: true,
    },
    fiscalyear: {
        type: String,
        require: true,
    },
    startdate: {
        type: String,
        require: true,
    },
    enddate: {
        type: String,
        require: true,
    },
    status: {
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

const FiscalYearSetting = (db) => db.model("FiscalYearSetting", fiscalyearSchema);

module.exports = FiscalYearSetting;