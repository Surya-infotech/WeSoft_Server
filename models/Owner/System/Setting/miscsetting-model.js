const mongoose = require('mongoose');

const miscsettingSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    timeZone: { type: String, required: true },
    dateFormat: { type: String, required: true },
    timeFormat: { type: String, required: true }
});

module.exports = miscsettingSchema;