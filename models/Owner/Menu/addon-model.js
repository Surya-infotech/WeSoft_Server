const mongoose = require("mongoose");

const addonSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    addonid: {
        type: Number,
        require: true,
    },
    addonname: {
        type: String,
        require: true,
    },
    branchcount: {
        type: Number,
        require: false,
    },
    branches: [
        {
            branchid: {
                type: Number,
                required: true,
            },
            businessid: {
                type: Number,
                require: false,
            },
            branchname: {
                type: String,
                required: true,
            },
            currency: {
                type: String,
                require: false,
            },
            currencysymbol: {
                type: String,
                require: false,
            },
            currencyposition: {
                type: String,
                require: false,
            },
            decimal: {
                type: Number,
                require: false,
            },
            thousandseparator: {
                type: String,
                require: false,
            },
            decimalseparator: {
                type: String,
                require: false,
            },
            price: {
                type: Number,
                required: true,
            }
        }
    ],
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

module.exports = addonSchema;