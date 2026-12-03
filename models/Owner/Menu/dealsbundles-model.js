const mongoose = require("mongoose");

const dealsbundlesSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    dealsbundlesid: {
        type: Number,
        require: true,
    },
    dealsbundlesname: {
        type: String,
        require: true,
    },
    imageUrl: {
        type: String,
        required: false,
    },
    bundletype: {
        type: String,
        require: true,
    },
    availability: {
        availabilityType: { type: String, enum: ["Always", "Custom Date", "Weekly"], default: "Always" },
        isLifetime: { type: Boolean, default: false },
        startDate: { type: String, required: false },
        endDate: { type: String, required: false },
        availableDays: {
            type: [Number],
            default: [0, 1, 2, 3, 4, 5, 6]
        }
    },
    preparationtime: {
        type: Number,
        require: true,
    },
    mealsessions: {
        type: [String],
        enum: ["Breakfast", "Lunch", "Dinner"],
        default: []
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
    items: [
        {
            itemid: {
                type: Number,
                required: true,
            },
            itemname: {
                type: String,
                required: true,
            },
            quantity: {
                type: Number,
                default: 1,
            },
            isunlimited: {
                type: Boolean,
                default: false,
            }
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

module.exports = dealsbundlesSchema;