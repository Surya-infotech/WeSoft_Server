const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const get_miscsetting = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);
        const miscsetting = await MiscSettingModel.findOne();
        if (!miscsetting) return res.status(404).json({ message: 'Misc setting not found' });
        return res.status(200).json(miscsetting);
    } catch (error) {
        console.log('Error retrieving misc setting:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_miscsetting = async (req, res) => {
    const { timeZone, dateFormat, timeFormat } = req.body;
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const miscsetting = await MiscSettingModel.findOneAndUpdate(
            { ownerid: owner.ownerid },
            { ownerid: owner.ownerid, timeZone, dateFormat, timeFormat },
            { new: true, upsert: true }
        );

        if (!miscsetting) return res.status(404).json({ message: 'Misc setting not found' });
        return res.status(200).json(miscsetting);
    } catch (error) {
        console.log('Error saving misc settings:', error);
        return res.status(500).json({ message: "Server error" });
    }
}

module.exports = { update_miscsetting, get_miscsetting };