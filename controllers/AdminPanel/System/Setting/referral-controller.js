const Referral = require("../../../../models/AdminPanel/System/Setting/referral-model");

const get_referral_setting = async (req, res) => {
    try {
        const ReferralModel = Referral(req.db);
        const referralSetting = await ReferralModel.findOne();

        if (!referralSetting) {
            return res.status(404).json({ message: "Referral setting not found" });
        }

        return res.status(200).json(referralSetting);
    } catch (error) {
        console.log("Error retrieving referral setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_referral_setting = async (req, res) => {
    try {
        const { referralpoint, conversionrate } = req.body;

        const ReferralModel = Referral(req.db);
        let referralSetting = await ReferralModel.findOne();

        if (referralSetting) {
            const updateData = {};
            if (referralpoint !== undefined) updateData.referralpoint = referralpoint;
            if (conversionrate !== undefined) updateData.conversionrate = conversionrate;

            referralSetting = await ReferralModel.findOneAndUpdate(
                { _id: referralSetting._id },
                updateData,
                { new: true }
            );
        } else {
            if (
                referralpoint === undefined ||
                conversionrate === undefined
            ) {
                return res.status(400).json({ message: "All fields are required" });
            }

            referralSetting = new ReferralModel({
                referralpoint,
                conversionrate,
            });

            await referralSetting.save();
        }

        if (!referralSetting) {
            return res.status(404).json({ message: "Referral setting not found" });
        }

        return res.status(200).json(referralSetting);
    } catch (error) {
        console.log("Error updating referral setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_referral_setting, update_referral_setting };