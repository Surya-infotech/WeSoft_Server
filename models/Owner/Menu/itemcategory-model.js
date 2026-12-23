const mongoose = require("mongoose");

const itemcategorySchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    itemcategoryid: {
        type: Number,
        required: true,
    },
    itemcategoryname: {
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

module.exports = itemcategorySchema;