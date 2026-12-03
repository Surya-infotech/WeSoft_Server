const mongoose = require("mongoose");

const taxSchema = new mongoose.Schema({
    taxid: {
        type: Number,
        require: true,
    },
    taxname: {
        type: String,
        require: true,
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
        require: true,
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

const Tax = (db) => db.model("Tax", taxSchema);

module.exports = Tax;