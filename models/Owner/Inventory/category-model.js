const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    categoryid: { type: Number, required: true },
    categoryname: { type: String, required: true },
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
});

module.exports = categorySchema;