const mongoose = require("mongoose");

const currencySchema = new mongoose.Schema({

    currencyid: {
        type: Number,
        require: true,
    },
    countryname: {
        type: String,
        require: true,
    },
    currency: {
        type: String,
        require: true,
    },
    currencysymbol: {
        type: String,
        require: true,
    },
    currencyposition: {
        type: String,
        require: true,
    },
    thousandseparator: {
        type: String,
        require: true,
    },
    decimalseparator: {
        type: String,
        require: true,
    },
    decimal: {
        type: Number,
        require: true,
    },
    status: {
        type: Boolean,
        require: true,
    }
});

const Currency = (db) => db.model("Currency", currencySchema);

module.exports = Currency;