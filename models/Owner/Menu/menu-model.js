const mongoose = require("mongoose");

const menuSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    menuid: {
        type: Number,
        required: true,
    },
    menuname: {
        type: String,
        required: true,
    },
    imageUrl: {
        type: String,
        required: false,
    },
    status: {
        type: Boolean,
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

module.exports = menuSchema;