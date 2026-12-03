const mongoose = require("mongoose");

const socialmediaSchema = new mongoose.Schema({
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
});

const SocialMedia = (db) => db.model("SocialMedia", socialmediaSchema);

module.exports = SocialMedia;