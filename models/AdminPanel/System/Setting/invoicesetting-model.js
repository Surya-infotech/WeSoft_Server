const mongoose = require("mongoose");

const invoicesettingSchema = new mongoose.Schema({
    invoiceprefix: {
        type: String,
        require: true,
    },
    notes: {
        type: String,
        require: true,
    },
});

const InvoiceSetting = (db) => db.model("InvoiceSetting", invoicesettingSchema);

module.exports = InvoiceSetting;