const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Employee = require("../../../models/Owner/HRMS/employee-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { multiuploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const get_branch_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) {
            return res.status(400).json({ message: "Owner ID and Branch ID are required" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const branch = await BranchModel.findOne({ _id: branchId, ownerid: owner.ownerid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);
        const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }) || await MiscSettingModel.findOne();
        const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
        const timeZone = miscSetting?.timeZone || "UTC";

        const EmployeeModel = ownerDbConnection.model("Employee", Employee);
        const employees = await EmployeeModel.find({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        }).select('_id employeeid profileurl employeefirstname employeelastname email phone role branchid branchname joiningdate status availabilitystatus').sort({ createdAt: 1 });

        const formattedEmployees = employees.map(emp => {
            const empObj = emp.toObject ? emp.toObject() : { ...emp };
            if (empObj.joiningdate) {
                const m = moment.tz(empObj.joiningdate, timeZone);
                if (m.isValid()) {
                    empObj.joiningdate = m.format(dateFormat);
                }
            }
            return empObj;
        });

        return res.status(200).json(formattedEmployees);
    } catch (error) {
        console.log("Error fetching branch employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branch_gallery_images = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!branchId) {
            return res.status(400).json({ message: "Branch ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        // Get specific branch by branchId
        const branch = await BranchModel.findOne({ ownerid: owner.ownerid, _id: branchId }).select('galleryimages');

        if (!branch) {
            return res.status(404).json({ message: "Branch not found" });
        }

        return res.status(200).json({ galleryimages: branch.galleryimages || [] });
    } catch (error) {
        console.log("Error fetching branch gallery images:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const upload_branch_gallery_images = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!branchId) {
            return res.status(400).json({ message: "Branch ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        multiuploadToS3("branch-gallery")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading images"));

            if (!req.files || req.files.length === 0) {
                return res.status(400).json({ message: "No images provided" });
            }

            // Connect to owner database
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BranchModel = ownerDbConnection.model("Branches", Branch);

            // Get specific branch by branchId
            const branch = await BranchModel.findOne({ ownerid: owner.ownerid, _id: branchId });

            if (!branch) {
                return res.status(404).json({ message: "Branch not found" });
            }

            // Extract image URLs from uploaded files
            const newGalleryImages = req.files.map(file => ({
                imageUrl: file.location
            }));

            // Add new images to existing gallery images
            const existingGalleryImages = branch.galleryimages || [];
            branch.galleryimages = [...existingGalleryImages, ...newGalleryImages];
            branch.updatedAt = new Date().toISOString();

            await branch.save();

            return res.status(200).json({
                message: "Gallery images uploaded successfully",
                galleryimages: branch.galleryimages
            });
        });
    } catch (error) {
        console.log("Error uploading branch gallery images:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_branch_gallery_image = async (req, res) => {
    try {
        const { ownerId, branchId, imageId } = req.params;

        if (!branchId) {
            return res.status(400).json({ message: "Branch ID is required" });
        }

        if (!imageId) {
            return res.status(400).json({ message: "Image ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        // Get specific branch by branchId
        const branch = await BranchModel.findOne({ ownerid: owner.ownerid, _id: branchId });

        if (!branch) {
            return res.status(404).json({ message: "Branch not found" });
        }

        // Check if image exists in gallery by imageId
        const existingGalleryImages = branch.galleryimages || [];
        const imageToDelete = existingGalleryImages.find(img => img._id && img._id.toString() === imageId.toString());

        if (!imageToDelete) {
            return res.status(404).json({ message: "Image not found in gallery" });
        }

        const imageUrlToDelete = imageToDelete.imageUrl;

        // Delete image from S3
        if (imageUrlToDelete) {
            try {
                await deleteImageFromS3(imageUrlToDelete, owner.dbName, "branch-gallery");
            } catch (s3Error) {
                console.log("Error deleting image from S3:", s3Error);
                // Continue with database deletion even if S3 deletion fails
            }
        }

        // Remove image from galleryimages array using imageId
        branch.galleryimages = existingGalleryImages.filter(img => !img._id || img._id.toString() !== imageId.toString());
        branch.updatedAt = new Date().toISOString();

        await branch.save();

        return res.status(200).json({
            message: "Gallery image deleted successfully",
            galleryimages: branch.galleryimages
        });
    } catch (error) {
        console.log("Error deleting branch gallery image:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_branch_gallery_images, upload_branch_gallery_images, delete_branch_gallery_image, get_branch_employees };