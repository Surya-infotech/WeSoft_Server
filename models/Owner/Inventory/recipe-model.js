const mongoose = require("mongoose");

const recipeSchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    recipeid: { type: Number, required: true },
    itemid: { type: Number, required: true },
    itemname: { type: String, required: true },
    ingredients: [
        {
            ingredientid: { type: Number, required: true },
            ingredientname: { type: String, required: true },
            quantity: { type: Number, required: true },
            baseunit: { type: String, default: "" }
        }
    ],
    addonrecipes: [
        {
            addonid: { type: Number, required: true },
            addonname: { type: String, required: true },
            ingredients: [
                {
                    ingredientid: { type: Number, required: true },
                    ingredientname: { type: String },
                    quantity: { type: Number, required: true },
                    baseunit: { type: String, default: "" }
                }
            ]
        }
    ],
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "inventoryrecipes" });

module.exports = recipeSchema;