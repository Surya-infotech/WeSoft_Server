const mongoose = require("mongoose");

const supplierSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    supplierid: { type: Number, required: true },
    suppliername: { type: String, required: true },
    contactperson: { type: String, default: "" },
    phone: { type: String, required: true },
    email: { type: String, default: "" },
    taxnumber: { type: String, default: "" },
    address: { type: String, default: "" },
    country: { type: String, default: "" },
    countryname: { type: String, default: "" },
    countrycode: { type: String, default: "" },
    state: { type: String, default: "" },
    statename: { type: String, default: "" },
    city: { type: String, default: "" },
    cityname: { type: String, default: "" },
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "suppliers" });

module.exports = supplierSchema;