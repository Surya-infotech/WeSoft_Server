const mongoose = require("mongoose");

const businessSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    ownername: {
        type: String,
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
    email: {
        type: String,
        require: true,
    },
    subdomain: {
        type: String,
        require: true,
        trim: true,
        lowercase: true,
        default: "",
    },
    customDomain: {
        type: String,
        default: "",
        trim: true,
        lowercase: true,
    },
    aboutus: {
        type: String,
        required: false,
        default: "",
    },
    socialmedia: [
        {
            platform: {
                type: String,
            },
            url: {
                type: String,
            },
        }
    ],
    status: {
        type: Boolean,
        require: true,
    },
    lifecycleStage: {
        type: String,
        enum: ["Trial", "Active", "Grace Period", "Suspended", "Cancelled", "Archived"],
        default: "Active",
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

const Business = (db) => db.model("Business", businessSchema);

module.exports = Business;