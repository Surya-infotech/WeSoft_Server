const mongoose = require("mongoose");

const manageaddressSchema = new mongoose.Schema({
    customerid: {
        type: Number,
        require: true,
    },
    addressid: {
        type: Number,
        require: true,
    },
    address: {
        type: String,
        require: true,
    },
    addresstype: {
        type: String,
        require: true,
    },
    city: {
        type: String,
        require: true,
    },
    state: {
        type: String,
        require: true,
    },
    country: {
        type: String,
        require: true,
    },
    postalcode: {
        type: String,
        require: true,
    },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
});

module.exports = (db) => db.model("ManageAddress", manageaddressSchema);