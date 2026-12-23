const mongoose = require("mongoose");

const taxSchema = new mongoose.Schema({
    taxid: {
        type: Number,
        required: true,
    },
    taxname: {
        type: String,
        required: true,
    },
    taxtype: {
        type: String,
        enum: ["fixed", "percentage"],
        required: true,
    },
    taxcomputation: {
        type: String,
        enum: ["inclusive", "exclusive"],
        default: "exclusive",
    },
    price: {
        type: Number,
        required: true,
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

const Tax = (db) => db.model("Tax", taxSchema);

module.exports = Tax;