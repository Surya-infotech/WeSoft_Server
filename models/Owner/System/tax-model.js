const mongoose = require("mongoose");

const taxSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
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
    country: {
        type: String,
        required: true,
    },
    currencyid: {
        type: Number,
        required: false,
    },
    currency: {
        type: String,
        required: false,
    },
    currencysymbol: {
        type: String,
        required: false,
    },
    currencyposition: {
        type: String,
        required: false,
    },
    thousandseparator: {
        type: String,
        required: false,
    },
    decimalseparator: {
        type: String,
        required: false,
    },
    decimal: {
        type: Number,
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

module.exports = taxSchema;