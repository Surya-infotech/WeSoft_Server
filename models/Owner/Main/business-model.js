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
}, { collection: "businesses" });

module.exports = businessSchema;