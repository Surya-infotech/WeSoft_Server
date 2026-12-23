const Business = require("../../../models/Owner/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const Order = require("../../../models/Owner/Home/Order-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { multiuploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const get_business_overview = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const OrderModel = ownerDbConnection.model("Order", Order);

        // Get specific business by businessId
        const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        // Get branch count
        const branchCount = await BranchModel.countDocuments({ ownerid: owner.ownerid, businessid: business.businessid });
        const employeeCount = await EmployeeModel.countDocuments({ ownerid: owner.ownerid, businessid: business.businessid, status: true, availabilitystatus: "Active" });

        // Get total completed orders count
        const completedOrdersCount = await OrderModel.countDocuments({
            ownerid: owner.ownerid,
            businessid: business.businessid,
            orderstatus: "Completed",
            paymentstatus: "Paid"
        });

        const businessOverview = {
            businessname: business.businessname,
            email: business.email,
            subdomain: business.subdomain || "",
            imageUrl: business.imageUrl,
            status: business.status,
            aboutus: business.aboutus || "",
            socialmedia: business.socialmedia || [],
            branchCount: branchCount,
            employeeCount: employeeCount,
            totalCompletedOrders: completedOrdersCount
        };

        return res.status(200).json(businessOverview);
    } catch (error) {
        console.log("Error fetching business overview:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_business_branches = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        // Get specific business by businessId
        const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        // Get all branches for the business
        const branches = await BranchModel.find({
            ownerid: owner.ownerid,
            businessid: business.businessid,
            status: true
        }).select('_id imageUrl branchname phone currency currencysymbol address cityname statename countryname postalcode').sort({ branchname: 1 });

        const branchDetails = branches.map(branch => ({
            _id: branch._id,
            imageUrl: branch.imageUrl,
            branchname: branch.branchname,
            phone: branch.phone,
            currency: branch.currency,
            currencysymbol: branch.currencysymbol,
            address: branch.address,
            country: branch.countryname,
            city: branch.cityname,
            state: branch.statename,
            postalcode: branch.postalcode
        }));

        return res.status(200).json(branchDetails);
    } catch (error) {
        console.log("Error fetching business branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_business_employees = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        // Get specific business by businessId
        const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);
        const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }) || await MiscSettingModel.findOne();
        const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
        const timeZone = miscSetting?.timeZone || "UTC";

        // Get all employees for the business
        const employees = await EmployeeModel.find({
            ownerid: owner.ownerid,
            businessid: business.businessid
        }).select('_id employeeid profileurl employeefirstname employeelastname email phone role branchid branchname joiningdate status availabilitystatus').sort({ createdAt: 1 });

        // Map all employees to a flat array
        const employeeDetails = employees.map(employee => {
            let formattedJoiningDate = employee.joiningdate;
            if (employee.joiningdate) {
                const m = moment.tz(employee.joiningdate, timeZone);
                if (m.isValid()) {
                    formattedJoiningDate = m.format(dateFormat);
                }
            }
            return {
                _id: employee._id,
                employeeid: employee.employeeid,
                imageUrl: employee.profileurl,
                employeename: `${employee.employeefirstname} ${employee.employeelastname}`,
                email: employee.email,
                phone: employee.phone,
                role: employee.role,
                branchid: employee.branchid,
                branchname: employee.branchname,
                joiningdate: formattedJoiningDate,
                status: employee.status,
                availabilitystatus: employee.availabilitystatus
            };
        });

        return res.status(200).json({ employees: employeeDetails });
    } catch (error) {
        console.log("Error fetching business employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_business_gallery_images = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);

        // Get specific business by businessId
        const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId }).select('galleryimages');

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        return res.status(200).json({ galleryimages: business.galleryimages || [] });
    } catch (error) {
        console.log("Error fetching business gallery images:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const upload_business_gallery_images = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        multiuploadToS3("business-gallery")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading images"));

            if (!req.files || req.files.length === 0) {
                return res.status(400).json({ message: "No images provided" });
            }

            // Connect to owner database
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BusinessModel = ownerDbConnection.model("Business", Business);

            // Get specific business by businessId
            const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });

            if (!business) {
                return res.status(404).json({ message: "Business not found" });
            }

            // Extract image URLs from uploaded files
            const newGalleryImages = req.files.map(file => ({
                imageUrl: file.location
            }));

            // Add new images to existing gallery images
            const existingGalleryImages = business.galleryimages || [];
            business.galleryimages = [...existingGalleryImages, ...newGalleryImages];
            business.updatedAt = new Date().toISOString();

            await business.save();

            return res.status(200).json({
                message: "Gallery images uploaded successfully",
                galleryimages: business.galleryimages
            });
        });
    } catch (error) {
        console.log("Error uploading business gallery images:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_business_gallery_image = async (req, res) => {
    try {
        const { ownerId, businessId, imageId } = req.params;

        if (!businessId) {
            return res.status(400).json({ message: "Business ID is required" });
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
        const BusinessModel = ownerDbConnection.model("Business", Business);

        // Get specific business by businessId
        const business = await BusinessModel.findOne({ ownerid: owner.ownerid, _id: businessId });

        if (!business) {
            return res.status(404).json({ message: "Business not found" });
        }

        // Check if image exists in gallery by imageId
        const existingGalleryImages = business.galleryimages || [];
        const imageToDelete = existingGalleryImages.find(img => img._id && img._id.toString() === imageId.toString());

        if (!imageToDelete) {
            return res.status(404).json({ message: "Image not found in gallery" });
        }

        const imageUrlToDelete = imageToDelete.imageUrl;

        // Delete image from S3
        if (imageUrlToDelete) {
            try {
                await deleteImageFromS3(imageUrlToDelete, owner.dbName, "business-gallery");
            } catch (s3Error) {
                console.log("Error deleting image from S3:", s3Error);
                // Continue with database deletion even if S3 deletion fails
            }
        }

        // Remove image from galleryimages array using imageId
        business.galleryimages = existingGalleryImages.filter(img => !img._id || img._id.toString() !== imageId.toString());
        business.updatedAt = new Date().toISOString();

        await business.save();

        return res.status(200).json({
            message: "Gallery image deleted successfully",
            galleryimages: business.galleryimages
        });
    } catch (error) {
        console.log("Error deleting business gallery image:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_business_overview, get_business_branches, get_business_employees, get_business_gallery_images, upload_business_gallery_images, delete_business_gallery_image };