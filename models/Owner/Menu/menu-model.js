const mongoose = require("mongoose");

const menuSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    menuid: {
        type: Number,
        require: true,
    },
    menuname: {
        type: String,
        require: true,
    },
    imageUrl: {
        type: String,
        required: false,
    },
    status: {
        type: Boolean,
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

module.exports = menuSchema;