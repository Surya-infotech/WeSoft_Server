const mongoose = require('mongoose');

const loginActivitySchema = new mongoose.Schema({
    loginacitivityid: {
        type: Number,
        required: true
    },
    adminid: {
        type: Number,
        required: true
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
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString()
    }
});

module.exports = loginActivitySchema;