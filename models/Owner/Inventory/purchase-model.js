const mongoose = require("mongoose");

const purchaseSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    fiscalyearid: { type: Number, required: true },
    purchaseid: { type: Number, required: true },
    invoicenumber: { type: String, required: true },
    supplierid: { type: Number, required: true },
    suppliername: { type: String, required: true },
    branchid: { type: Number, required: true },
    branchname: { type: String, required: true },
    purchasedate: { type: String, required: true },
    items: [
        {
            ingredientid: { type: Number, required: true },
            ingredientname: { type: String, required: true },
            purchaseunit: { type: String, required: true },
            purchaseqty: { type: Number, required: true },
            conversionfactor: { type: Number, required: true },
            baseunitqty: { type: Number, required: true },
            unitcost: { type: Number, required: true },
            totalcost: { type: Number, required: true }
        }
    ],
    totalamount: { type: Number, required: true },
    currency: { type: String, default: "" },
    currencysymbol: { type: String, default: "" },
    currencyposition: { type: String, default: "" },
    decimal: { type: Number, default: 2 },
    thousandseparator: { type: String, default: "," },
    decimalseparator: { type: String, default: "." },
    paymentstatus: { type: String, enum: ["Paid", "Pending", "Partial"], default: "Paid" },
    paymentmethod: { type: String, default: "Cash", enum: ["Cash", "UPI", "Cheque", "Bank Transfer"] },
    notes: { type: String, default: "" },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "inventorypurchases" });

module.exports = purchaseSchema;