const mongoose = require("mongoose");

const contactusSchema = new mongoose.Schema({
    contactusid: {
        type: Number,
        require: true,
    },
    fullname: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        required: true,
    },
    message: {
        type: String,
        require: true,
    },
    createdAt: {
        type: String,
        require: true,
    }
});

const ContactUs = (db) => db.model("ContactUs", contactusSchema);

module.exports = ContactUs;