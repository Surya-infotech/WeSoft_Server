const SocialMedia = require("../../../../models/AdminPanel/System/Setting/socialmedia-model");

const get_social_media = async (req, res) => {
    try {
        const SocialMediaModel = SocialMedia(req.db);
        const socialMedia = await SocialMediaModel.findOne();

        if (!socialMedia) {
            return res.status(404).json({ message: 'Social media setting not found' });
        }

        return res.status(200).json(socialMedia);
    } catch (error) {
        console.log('Error retrieving social media setting:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_social_media = async (req, res) => {
    try {
        const { socialmedia } = req.body;

        if (!socialmedia || !Array.isArray(socialmedia)) {
            return res.status(400).json({ message: "Social media array is required" });
        }

        // Validate each social media entry
        for (const item of socialmedia) {
            if (!item.platform || !item.url) {
                return res.status(400).json({ message: "Each social media entry must have platform and url" });
            }
        }

        const SocialMediaModel = SocialMedia(req.db);

        // Find existing social media setting or create new one
        let socialMediaSetting = await SocialMediaModel.findOne();

        if (socialMediaSetting) {
            // Update existing setting
            socialMediaSetting = await SocialMediaModel.findOneAndUpdate(
                { _id: socialMediaSetting._id },
                { socialmedia },
                { new: true }
            );
        } else {
            // Create new setting if none exists
            socialMediaSetting = new SocialMediaModel({
                socialmedia
            });

            await socialMediaSetting.save();
        }

        if (!socialMediaSetting) {
            return res.status(404).json({ message: 'Social media setting not found' });
        }

        return res.status(200).json(socialMediaSetting);
    } catch (error) {
        console.log('Error updating social media setting:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_social_media, update_social_media };