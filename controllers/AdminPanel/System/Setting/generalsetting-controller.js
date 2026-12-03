const GeneralSetting = require("../../../../models/AdminPanel/System/Setting/generalsetting-model");
const SocialMedia = require("../../../../models/AdminPanel/System/Setting/socialmedia-model");

const cleanPhone = (val) => {
    if (!val || typeof val !== 'string') return val;
    const trimmed = val.trim();
    return trimmed.startsWith('+')
        ? '+' + trimmed.slice(1).replace(/[\s\-().]/g, '')
        : trimmed.replace(/[\s\-().]/g, '');
};

const get_general_setting = async (req, res) => {
    try {
        const GeneralSettingModel = GeneralSetting(req.db);
        const generalSetting = await GeneralSettingModel.findOne();

        if (!generalSetting) {
            return res.status(404).json({ message: 'General setting not found' });
        }

        const settingObj = generalSetting.toObject ? generalSetting.toObject() : { ...generalSetting };
        if (settingObj.phone) settingObj.phone = cleanPhone(settingObj.phone);

        return res.status(200).json(settingObj);
    } catch (error) {
        console.log('Error retrieving general setting:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const mongoose = require('mongoose');

let adminDbConn = null;
const getAdminDbConnection = () => {
    if (!adminDbConn) {
        adminDbConn = mongoose.createConnection(process.env.ADMIN_DB_URL, {});
    }
    return adminDbConn;
};

const get_general_setting_for_landingpage = async (req, res) => {
    try {
        const adminConn = getAdminDbConnection();
        const GeneralSettingModel = GeneralSetting(adminConn);
        const SocialMediaModel = SocialMedia(adminConn);

        const generalSetting = await GeneralSettingModel.findOne();
        const socialMedia = await SocialMediaModel.findOne();

        if (!generalSetting) {
            return res.status(404).json({ message: 'General setting not found' });
        }

        // Prepare response with general settings and social media details
        const response = {
            generalSetting: generalSetting,
            socialMedia: socialMedia ? socialMedia.socialmedia : []
        };
        return res.status(200).json(response);
    } catch (error) {
        console.log('Error retrieving general setting for landing page:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_general_setting = async (req, res) => {
    try {
        const { softwarename, copyright, maintainedby, version, address, cityname, statename, countryname, postalcode, description, phone, email } = req.body;

        const GeneralSettingModel = GeneralSetting(req.db);

        // Find existing general setting or create new one
        let generalSetting = await GeneralSettingModel.findOne();

        if (generalSetting) {
            // Update existing setting
            const updateData = {};
            if (softwarename !== undefined) updateData.softwarename = softwarename;
            if (copyright !== undefined) updateData.copyright = copyright;
            if (maintainedby !== undefined) updateData.maintainedby = maintainedby;
            if (version !== undefined) updateData.version = version;
            if (address !== undefined) updateData.address = address;
            if (cityname !== undefined) updateData.cityname = cityname;
            if (statename !== undefined) updateData.statename = statename;
            if (countryname !== undefined) updateData.countryname = countryname;
            if (postalcode !== undefined) updateData.postalcode = postalcode;
            if (description !== undefined) updateData.description = description;
            if (phone !== undefined) updateData.phone = cleanPhone(phone);
            if (email !== undefined) updateData.email = email;

            generalSetting = await GeneralSettingModel.findOneAndUpdate(
                { _id: generalSetting._id },
                updateData,
                { new: true }
            );
        } else {
            // Create new setting if none exists
            if (!softwarename || !copyright || !maintainedby || !version || !cityname || !statename || !countryname || !description || !phone || !email) {
                return res.status(400).json({ message: "All fields are required" });
            }

            generalSetting = new GeneralSettingModel({
                softwarename,
                copyright,
                maintainedby,
                version,
                address,
                cityname,
                statename,
                countryname,
                postalcode,
                description,
                phone: cleanPhone(phone),
                email
            });

            await generalSetting.save();
        }

        if (!generalSetting) {
            return res.status(404).json({ message: 'General setting not found' });
        }

        return res.status(200).json(generalSetting);
    } catch (error) {
        console.log('Error updating general setting:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_general_setting, get_general_setting_for_landingpage, update_general_setting };