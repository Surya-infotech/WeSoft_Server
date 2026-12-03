const mongoose = require("mongoose");

const assetCategorySchema = new mongoose.Schema({
    ownerid: { type: Number, required: true },
    categoryid: { type: Number, required: true },
    categoryname: { type: String, required: true },
    status: { type: Boolean, default: true },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true }
}, { collection: "asset_categories" });

module.exports = assetCategorySchema;