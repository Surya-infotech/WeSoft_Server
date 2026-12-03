const mongoose = require("mongoose");

const itemcategorySchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    itemcategoryid: {
        type: Number,
        require: true,
    },
    itemcategoryname: {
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

module.exports = itemcategorySchema;