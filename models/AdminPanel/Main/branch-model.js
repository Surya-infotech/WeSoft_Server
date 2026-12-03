const mongoose = require("mongoose");

const branchSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    currencyid: {
        type: Number,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    branchid: {
        type: Number,
        require: true,
    },
    imageUrl: {
        type: String,
        required: false,
    },
    businessname: {
        type: String,
        require: true,
    },
    branchname: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    address: {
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
    decimal: {
        type: Number,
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
    cityname: {
        type: String,
        require: true,
    },
    statename: {
        type: String,
        require: true,
    },
    countryname: {
        type: String,
        require: true,
    },
    postalcode: {
        type: String,
        require: true,
    },
    galleryimages: [
        {
            imageUrl: {
                type: String,
            },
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


const Branch = (db) => db.model("Branch", branchSchema);

module.exports = Branch;