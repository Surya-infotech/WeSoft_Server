const mongoose = require("mongoose");

const itemSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    itemid: {
        type: Number,
        require: true,
    },
    itemname: {
        type: String,
        require: true,
    },
    sku: {
        type: String,
        default: "",
        trim: true,
    },
    barcode: {
        type: String,
        default: "",
        trim: true,
    },
    secondaryBarcodes: [
        {
            code: {
                type: String,
                required: true,
                trim: true,
            },
            label: {
                type: String,
                default: "",
                trim: true,
            },
            packQty: {
                type: Number,
                default: 1,
                min: 1,
            },
        },
    ],
    pricingMode: {
        type: String,
        enum: ["fixed", "weight"],
        default: "fixed",
    },
    weightUnit: {
        type: String,
        enum: ["kg", "g", "lb"],
        default: "kg",
    },
    scalePluCode: {
        type: String,
        default: "",
        trim: true,
    },
    allowManualWeightEntry: {
        type: Boolean,
        default: true,
    },
    menuid: {
        type: Number,
        require: true,
    },
    menuname: {
        type: String,
        require: true,
    },
    itemcategoryid: {
        type: Number,
        require: true,
    },
    itemcategoryname: {
        type: String,
        require: true,
    },
    imageUrl: {
        type: String,
        required: false,
    },
    preparationtime: {
        type: Number,
        require: true,
    },
    branchcount: {
        type: Number,
        require: true,
    },
    branches: [
        {
            branchid: {
                type: Number,
                required: true,
            },
            businessid: {
                type: Number,
                require: true,
            },
            branchname: {
                type: String,
                required: true,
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
            price: {
                type: Number,
                required: true,
            },
            taxes: [
                {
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
                    price: {
                        type: Number,
                        require: true,
                    },
                    taxcomputation: {
                        type: String,
                        enum: ["inclusive", "exclusive"],
                        default: "exclusive",
                    },
                    country: {
                        type: String,
                        required: false,
                    }
                }
            ]
        }
    ],
    addons: [
        {
            addonid: {
                type: Number,
                required: true,
            },
            addonname: {
                type: String,
                required: true,
            }
        }
    ],
    description: {
        type: String,
        require: true,
    },
    itemtype: {
        type: String,
        enum: ["Veg", "Non-Veg"],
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

itemSchema.index({ ownerid: 1, barcode: 1 });
itemSchema.index({ ownerid: 1, "secondaryBarcodes.code": 1 });
itemSchema.index({ ownerid: 1, scalePluCode: 1 });

module.exports = itemSchema;