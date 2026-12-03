const Business = require("../../../models/Owner/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const { createWebsiteFrontendCname, deleteWebsiteFrontendCname } = require("../../../utils/route53WebsiteDns");
const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Employee = require("../../../models/Owner/Main/employee-model");
const TableReservation = require("../../../models/Owner/Home/tablereservation-model");
const Review = require("../../../models/Owner/Home/review-model");
const OrderModelSchema = require("../../../models/Owner/Home/Order-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const EmployeePermission = require("../../../models/Owner/Main/employeepermission-model");
const jobhistorySchema = require("../../../models/Employee/Profile/jobhistory-model-owner");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Supplier = require("../../../models/Owner/Inventory/supplier-model");
const Purchase = require("../../../models/Owner/Inventory/purchase-model");
const StockAdjustment = require("../../../models/Owner/Inventory/stockadjustment-model");
const StockTransfer = require("../../../models/Owner/Inventory/stocktransfer-model");
const StockLedger = require("../../../models/Owner/Inventory/stockledger-model");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_business = async (req, res) => {
    const { ownerId } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const result = await paginateQuery(BusinessModel, req.query, {
            searchFields: ['businessname', 'email', 'phone', 'website', 'address', 'cityname', 'statename', 'countryname'],
            defaultSort: { updatedAt: -1 },
        });

        const rawBusinesses = result.data || [];
        const businessesWithBranches = await Promise.all(
            rawBusinesses.map(async (business) => {
                const bObj = typeof business.toObject === 'function' ? business.toObject() : { ...business };
                const branches = await BranchModel.find({ businessid: bObj.businessid }).lean();
                return {
                    ...bObj,
                    branchCount: branches.length,
                    branchDetails: branches
                };
            })
        );

        if (result.isPaginated) {
            return res.status(200).json({
                data: businessesWithBranches,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(businessesWithBranches);
    } catch (error) {
        console.log("Error fetching businesses businesses:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_business_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);

        const businesses = await BusinessModel.find({ status: true }).sort({ businessname: 1 });
        return res.status(200).json(businesses);
    } catch (error) {
        console.log("Error fetching businesses_status true:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_business = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent adding business
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        // Only check limits if planaccess is "limited"
        if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
            if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                // Find business limit in planlimits
                const businessLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "business");

                if (businessLimitConfig) {
                    const limitValue = parseInt(businessLimitConfig.limit) || 0;
                    const currentUsage = parseInt(businessLimitConfig.usagelimits) || 0;

                    // Check if current usage is less than limit
                    if (currentUsage >= limitValue) {
                        return res.status(403).json({ message: `Business limit exceeded. You have reached the maximum limit of the businesses for your current plan.` });
                    }
                }
            }
        }

        uploadToS3("business")(req, res, async function (err) {
            if (err) return res.status(500).json({ message: "Error uploading image", error: err });

            const { businessname, email, subdomain, aboutus, socialmedia } = req.body;
            const cleanSubdomain = subdomain ? subdomain.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") : "";
            if (!businessname || !email || !cleanSubdomain) return res.status(400).json({ message: "All fields are required" });

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BusinessModel = ownerDbConnection.model("Business", Business);

            const [existingBusiness, existingEmail, existingSubdomain] = await Promise.all([
                BusinessModel.findOne({ businessname }),
                BusinessModel.findOne({ email }),
                cleanSubdomain ? BusinessModel.findOne({ subdomain: cleanSubdomain }) : null
            ]);
            if (existingBusiness) return res.status(400).json({ message: "Business Name Already Exists" });
            if (existingEmail) return res.status(400).json({ message: "Email ID Already Exists" });
            if (cleanSubdomain && existingSubdomain) return res.status(400).json({ message: "Website Subdomain Already Exists" });

            if (cleanSubdomain) {
                const AdminBusinessModel = Business_Admin(req.db);
                const existingAdminSubdomain = await AdminBusinessModel.findOne({ subdomain: cleanSubdomain });
                if (existingAdminSubdomain) return res.status(400).json({ message: "Website Subdomain Already Exists" });
            }

            const maxBusinessId = await BusinessModel.findOne().sort({ businessid: -1 });
            const nextBusinessId = maxBusinessId ? parseInt(maxBusinessId.businessid) + 1 : 1;

            const imageUrl = req.file.location;

            // Parse social media if it's a string
            let parsedSocialMedia = [];
            if (socialmedia) {
                try {
                    parsedSocialMedia = typeof socialmedia === 'string' ? JSON.parse(socialmedia) : socialmedia;
                    if (!Array.isArray(parsedSocialMedia)) {
                        parsedSocialMedia = [];
                    }
                } catch (parseError) {
                    console.log("Error parsing socialmedia:", parseError);
                    parsedSocialMedia = [];
                }
            }

            const newBusiness = new BusinessModel({
                businessid: nextBusinessId,
                ownerid: owner.ownerid,
                imageUrl,
                businessname,
                ownername: `${owner.ownerfirstname} ${owner.ownerlastname}`,
                email,
                subdomain: cleanSubdomain,
                aboutus: aboutus || "",
                socialmedia: parsedSocialMedia,
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            const isLocal = process.env.IS_LOCAL === "true" || process.env.IS_LOCAL === true;
            if (!isLocal && cleanSubdomain) {
                try {
                    await createWebsiteFrontendCname(cleanSubdomain);
                } catch (dnsErr) {
                    console.warn("Warning: Could not create website Route53 record:", dnsErr.message || dnsErr);
                }
            }

            const savedOwnerBusiness = await newBusiness.save();

            // Increment usage limits in subscription history after business is added successfully (only if planaccess is "limited")
            try {
                const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
                const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

                // Only update usage limits if planaccess is "limited"
                if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                    if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                        // Find business limit in planlimits and increment usagelimits
                        const businessLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "business");

                        if (businessLimitIndex !== -1) {
                            // Increment usagelimits
                            const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits) || 0;
                            activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = (currentUsage + 1).toString();
                            await activeSubscriptionForUpdate.save();
                        }
                    }
                }
            } catch (usageLimitError) {
                console.log("Error updating usage limits after business creation:", usageLimitError);
                return res.status(500).json({ message: "Error updating usage limits. Business was created but usage limits could not be updated." });
            }

            try {
                const AdminBusinessModel = Business_Admin(req.db);
                const newAdminBusiness = new AdminBusinessModel({
                    businessid: savedOwnerBusiness.businessid,
                    ownerid: owner.ownerid,
                    imageUrl: savedOwnerBusiness.imageUrl,
                    businessname: savedOwnerBusiness.businessname,
                    ownername: savedOwnerBusiness.ownername,
                    email: savedOwnerBusiness.email,
                    subdomain: savedOwnerBusiness.subdomain,
                    aboutus: savedOwnerBusiness.aboutus,
                    socialmedia: savedOwnerBusiness.socialmedia,
                    status: true,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });
                await newAdminBusiness.save();
            } catch (adminDbError) {
                console.error("Failed to sync business to admin database:", adminDbError);
                return res.status(500).json({ message: "Business created for owner, but failed to sync to admin panel. Please check admin logs." });
            }

            // Initialize WebsiteSetting in Owner DB
            try {
                const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
                const WebsiteSettingModel = ownerDbConnection.model("WebsiteSetting", WebsiteSetting);

                const websiteSettingData = {
                    ownerid: owner.ownerid,
                    businessid: savedOwnerBusiness.businessid,
                    showwebsite: true,
                    announcement: {
                        showAnnouncement: true,
                        announcementText: ""
                    },
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                };

                const newOwnerWebsiteSetting = new WebsiteSettingModel(websiteSettingData);
                await newOwnerWebsiteSetting.save();
            } catch (wsErr) {
                console.error("Failed to initialize website settings:", wsErr);
            }

            return res.status(201).json({ message: "Business added successfully" });
        });
    } catch (error) {
        console.error("Error adding business:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_business = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);

        const business = await BusinessModel.findOne({ _id: req.params.businessid });
        if (!business) return res.status(404).json({ message: "Business not found" });
        return res.status(200).json(business);
    } catch (error) {
        console.log("Error fetching Business by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatebusiness_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent updating business
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const business = await BusinessModel.findOne({ _id: req.params.businessid });
        if (!business) return res.status(404).json({ message: "Business not found" });

        // Check active subscription and business limits when activating business (status = true) (only if planaccess is "limited")
        if (req.body.status === true && business.status === false) {
            // Only check limits if planaccess is "limited"
            if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
                if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                    // Find business limit in planlimits
                    const businessLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "business");

                    if (businessLimitConfig) {
                        const limitValue = parseInt(businessLimitConfig.limit) || 0;
                        const currentUsage = parseInt(businessLimitConfig.usagelimits) || 0;

                        // Check if current usage is less than limit
                        if (currentUsage >= limitValue) {
                            return res.status(403).json({ message: `Business limit exceeded. You have reached the maximum limit of businesses for your current plan.` });
                        }
                    }
                }
            }
        }

        const businessstatus = await BusinessModel.findByIdAndUpdate(
            req.params.businessid,
            { status: req.body.status },
            { new: true }
        );
        if (req.body.status === false) await BranchModel.updateMany({ businessid: business.businessid }, { status: false });

        const AdminBusinessModel = Business_Admin(req.db);
        const business_admin = await AdminBusinessModel.findOne({ ownerid: owner.ownerid, businessid: business.businessid });
        const businessstatus_admin = await AdminBusinessModel.findByIdAndUpdate(business_admin._id, { status: req.body.status }, { new: true });
        if (!business_admin) return res.status(404).json({ message: "Business not found" });
        if (req.body.status === false) {
            await AdminBusinessModel.updateMany({ businessid: business_admin.businessid }, { status: false });
            const AdminBranchModel = Branch_Admin(req.db);
            await AdminBranchModel.updateMany({ ownerid: owner.ownerid, businessid: business.businessid }, { status: false });
        }

        // Update usage limits in subscription history after business status is updated (only if planaccess is "limited")
        try {
            const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
            const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

            // Only update usage limits if planaccess is "limited"
            if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                    // Find business limit in planlimits
                    const businessLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "business");

                    if (businessLimitIndex !== -1) {
                        const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits) || 0;

                        // Convert status to boolean for comparison
                        const newStatusBoolean = req.body.status === true || req.body.status === "true" || req.body.status === 1;
                        const oldStatusBoolean = business.status === true || business.status === "true" || business.status === 1;

                        // Increment if activating (false -> true), decrement if deactivating (true -> false)
                        if (!oldStatusBoolean && newStatusBoolean) {
                            // Activating: increment
                            activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = (currentUsage + 1).toString();
                            await activeSubscriptionForUpdate.save();
                        } else if (oldStatusBoolean && !newStatusBoolean) {
                            // Deactivating: decrement (but not below 0)
                            activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                            await activeSubscriptionForUpdate.save();
                        }
                    }
                }
            }
        } catch (usageLimitError) {
            console.log("Error updating usage limits after business status update:", usageLimitError);
            return res.status(500).json({ message: "Error updating usage limits. Business status was updated but usage limits could not be updated." });
        }

        return res.status(200).json({ businessstatus, businessstatus_admin });

    } catch (error) {
        console.log("Error updating Business status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatebusiness = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent updating business
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        uploadToS3("business")(req, res, async function (err) {
            if (err) return res.status(500).json({ message: "Error uploading image", error: err });

            const { businessname, email, subdomain, status, aboutus, socialmedia } = req.body;
            const cleanSubdomain = subdomain ? subdomain.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") : "";
            if (!businessname || !email || !cleanSubdomain) return res.status(400).json({ message: "All fields are required" });

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const BranchModel = ownerDbConnection.model("Branches", Branch);

            const businessid = req.params.businessid;
            const business = await BusinessModel.findById(businessid);
            if (!business) return res.status(404).json({ message: "Business not found" });

            // Save the old status and subdomain before modifying
            const oldStatus = business.status;
            const oldSubdomain = business.subdomain;

            // Check active subscription and business limits when activating business (status = true) (only if planaccess is "limited")
            // Convert status to boolean if it's a string
            const statusBoolean = status === true || status === "true" || status === 1;
            if (statusBoolean && oldStatus === false) {
                // Only check limits if planaccess is "limited"
                if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
                    if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                        // Find business limit in planlimits
                        const businessLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "business");

                        if (businessLimitConfig) {
                            const limitValue = parseInt(businessLimitConfig.limit) || 0;
                            const currentUsage = parseInt(businessLimitConfig.usagelimits) || 0;

                            // Check if current usage is less than limit
                            if (currentUsage >= limitValue) {
                                return res.status(403).json({ message: `Business limit exceeded. You have reached the maximum limit of businesses for your current plan.` });
                            }
                        }
                    }
                }
            }

            const [existingBusiness, existingEmail, existingSubdomain] = await Promise.all([
                BusinessModel.findOne({ businessname, _id: { $ne: businessid } }),
                BusinessModel.findOne({ email, _id: { $ne: businessid } }),
                cleanSubdomain ? BusinessModel.findOne({ subdomain: cleanSubdomain, _id: { $ne: businessid } }) : null
            ]);
            if (existingBusiness) return res.status(400).json({ message: "Business Name Already Exists" });
            if (existingEmail) return res.status(400).json({ message: "Email ID Already Exists" });
            if (cleanSubdomain && existingSubdomain) return res.status(400).json({ message: "Website Subdomain Already Exists" });

            if (cleanSubdomain) {
                const AdminBusinessModel = Business_Admin(req.db);
                const existingAdminSubdomain = await AdminBusinessModel.findOne({
                    subdomain: cleanSubdomain,
                    $or: [
                        { ownerid: { $ne: owner.ownerid } },
                        { businessid: { $ne: business.businessid } }
                    ]
                });
                if (existingAdminSubdomain) return res.status(400).json({ message: "Website Subdomain Already Exists" });
            }

            if (req.file && business.imageUrl) {
                await deleteImageFromS3(business.imageUrl, owner.dbName, "business");
                business.imageUrl = req.file.location;
            } else if (req.file && !business.imageUrl) {
                business.imageUrl = req.file.location;
            }

            // Parse social media if it's a string
            let parsedSocialMedia = business.socialmedia || [];
            if (socialmedia !== undefined) {
                try {
                    parsedSocialMedia = typeof socialmedia === 'string' ? JSON.parse(socialmedia) : socialmedia;
                    if (!Array.isArray(parsedSocialMedia)) {
                        parsedSocialMedia = [];
                    }
                } catch (parseError) {
                    console.log("Error parsing socialmedia:", parseError);
                    parsedSocialMedia = business.socialmedia || [];
                }
            }

            business.businessname = businessname;
            business.email = email;
            if (cleanSubdomain !== undefined) business.subdomain = cleanSubdomain;
            business.status = status;
            business.aboutus = aboutus !== undefined ? aboutus : business.aboutus;
            business.socialmedia = parsedSocialMedia;
            business.updatedAt = new Date().toISOString();

            const isLocal = process.env.IS_LOCAL === "true" || process.env.IS_LOCAL === true;
            if (!isLocal && cleanSubdomain !== undefined && cleanSubdomain !== oldSubdomain) {
                if (oldSubdomain) {
                    try {
                        await deleteWebsiteFrontendCname(oldSubdomain);
                    } catch (dnsErr) {
                        console.warn("Warning: Could not delete old website Route53 record:", dnsErr.message || dnsErr);
                    }
                }
                if (cleanSubdomain) {
                    try {
                        await createWebsiteFrontendCname(cleanSubdomain);
                    } catch (dnsErr) {
                        console.warn("Warning: Could not create website Route53 record:", dnsErr.message || dnsErr);
                    }
                }
            }

            const updatedBusiness = await business.save();

            await BranchModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            const AdminBusinessModel = Business_Admin(req.db);
            const existingAdminBusiness = await AdminBusinessModel.findOne({ ownerid: owner.ownerid, businessid: updatedBusiness.businessid });

            if (!existingAdminBusiness) {
                const newAdminBusiness = new AdminBusinessModel({
                    businessid: updatedBusiness.businessid,
                    ownerid: owner.ownerid,
                    businessname: updatedBusiness.businessname,
                    ownername: `${owner.ownerfirstname} ${owner.ownerlastname}`,
                    email: updatedBusiness.email,
                    subdomain: updatedBusiness.subdomain,
                    imageUrl: updatedBusiness.imageUrl,
                    aboutus: updatedBusiness.aboutus,
                    socialmedia: updatedBusiness.socialmedia,
                    status: updatedBusiness.status,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });
                await newAdminBusiness.save();
                console.log("Business added to Business_Admin table.");
            } else {
                await AdminBusinessModel.findOneAndUpdate(
                    { ownerid: owner.ownerid, businessid: updatedBusiness.businessid },
                    {
                        businessname: updatedBusiness.businessname,
                        email: updatedBusiness.email,
                        subdomain: updatedBusiness.subdomain,
                        imageUrl: updatedBusiness.imageUrl,
                        aboutus: updatedBusiness.aboutus,
                        socialmedia: updatedBusiness.socialmedia,
                        status: updatedBusiness.status,
                        updatedAt: new Date().toISOString()
                    },
                    { new: true }
                );
            }

            const AdminBranchModel = Branch_Admin(req.db);
            await AdminBranchModel.updateMany(
                { ownerid: owner.ownerid, businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            // Update businessname across Table, Employee, TableReservation, Review, Order models
            const TableModel = ownerDbConnection.model("Table", Table);
            const EmployeeModel = ownerDbConnection.model("Employee", Employee);
            const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);
            const ReviewModel = ownerDbConnection.model("OwnerReview", Review);
            const OrderModel = ownerDbConnection.model("Order", OrderModelSchema);

            await TableModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            await EmployeeModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            await TableReservationModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            await ReviewModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            await OrderModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            // Update JobHistory in tenant DB
            const JobHistoryModel = ownerDbConnection.model("JobHistory", jobhistorySchema);
            await JobHistoryModel.updateMany(
                { businessid: updatedBusiness.businessid },
                { businessname: updatedBusiness.businessname }
            );

            // Update JobHistory in employee central DB
            try {
                await connectEmployeeDB();
                const employeeDbConnection = getEmployeeDBConnection();
                if (employeeDbConnection) {
                    const CentralJobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
                    await CentralJobHistoryModel.updateMany(
                        { businessid: updatedBusiness.businessid, ownerid: owner.ownerid },
                        { businessname: updatedBusiness.businessname }
                    );
                }
            } catch (jobErr) {
                console.log("Error updating JobHistory in employee DB:", jobErr);
            }

            // Update Ingredient branchstocks businessname
            const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
            await IngredientModel.updateMany(
                { "branchstocks.businessid": updatedBusiness.businessid },
                {
                    $set: {
                        "branchstocks.$[elem].businessname": updatedBusiness.businessname
                    }
                },
                {
                    arrayFilters: [{ "elem.businessid": updatedBusiness.businessid }]
                }
            );

            // Update usage limits in subscription history after business is updated (only if planaccess is "limited")
            try {
                const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
                const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

                // Only update usage limits if planaccess is "limited"
                if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                    if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                        // Find business limit in planlimits
                        const businessLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "business");

                        if (businessLimitIndex !== -1) {
                            const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits) || 0;

                            // Convert status to boolean for comparison
                            const newStatusBoolean = status === true || status === "true" || status === 1;
                            const oldStatusBoolean = oldStatus === true || oldStatus === "true" || oldStatus === 1;

                            // Increment if activating (false -> true), decrement if deactivating (true -> false)
                            if (!oldStatusBoolean && newStatusBoolean) {
                                // Activating: increment
                                activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = (currentUsage + 1).toString();
                                await activeSubscriptionForUpdate.save();
                            } else if (oldStatusBoolean && !newStatusBoolean) {
                                // Deactivating: decrement (but not below 0)
                                activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                                await activeSubscriptionForUpdate.save();
                            }
                        }
                    }
                }
            } catch (usageLimitError) {
                console.log("Error updating usage limits after business update:", usageLimitError);
                return res.status(500).json({ message: "Error updating usage limits. Business was updated but usage limits could not be updated." });
            }

            return res.status(200).json(updatedBusiness);
        });
    } catch (error) {
        console.log("Error updating Business:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deletebusiness = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const business = await BusinessModel.findOne({ _id: req.params.businessId });
        if (!business) return res.status(404).json({ message: "Business not found" });

        const isLocal = process.env.IS_LOCAL === "true" || process.env.IS_LOCAL === true;
        if (!isLocal && business.subdomain) {
            try {
                await deleteWebsiteFrontendCname(business.subdomain);
            } catch (dnsErr) {
                console.warn("Warning: Could not delete website Route53 record:", dnsErr.message || dnsErr);
            }
        }

        // Find all branches belonging to this business
        const branches = await BranchModel.find({ businessid: business.businessid });
        const branchIds = branches.map(b => b.branchid);

        // Delete business image from S3
        if (business.imageUrl) await deleteImageFromS3(business.imageUrl, owner.dbName, "business");

        // Delete branch images from S3
        for (const b of branches) {
            if (b.imageUrl) {
                await deleteImageFromS3(b.imageUrl, owner.dbName, "branch");
            }
        }

        // Delete business from owner and admin databases
        await BusinessModel.deleteOne({ _id: req.params.businessId });

        const AdminBusinessModel = Business_Admin(req.db);
        await AdminBusinessModel.deleteOne({ ownerid: owner.ownerid, businessid: business.businessid });

        // Delete branches from admin database
        const AdminBranchModel = Branch_Admin(req.db);
        await AdminBranchModel.deleteMany({ ownerid: owner.ownerid, businessid: business.businessid });

        // Delete branches from owner database
        await BranchModel.deleteMany({ businessid: business.businessid });

        // Instantiate tenant models
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission);
        const TableModel = ownerDbConnection.model("Table", Table);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee);
        const ReviewModel = ownerDbConnection.model("OwnerReview", Review);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);
        const OrderModel = ownerDbConnection.model("Order", OrderModelSchema);
        const JobHistoryModel = ownerDbConnection.model("JobHistory", jobhistorySchema);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase);
        const StockAdjustmentModel = ownerDbConnection.model("StockAdjustment", StockAdjustment);
        const StockTransferModel = ownerDbConnection.model("StockTransfer", StockTransfer);
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger);

        // Conditions to match either businessid or any of its branchids
        const businessOrBranchFilter = branchIds.length > 0
            ? { $or: [{ businessid: business.businessid }, { branchid: { $in: branchIds } }] }
            : { businessid: business.businessid };

        // Delete branch hours and settings
        await BranchHoursModel.deleteMany(businessOrBranchFilter);
        await BranchSettingModel.deleteMany(businessOrBranchFilter);
        await EmployeePermissionModel.deleteMany(businessOrBranchFilter);

        // Delete tables, reviews, reservations, orders
        await TableModel.deleteMany(businessOrBranchFilter);
        await ReviewModel.deleteMany(businessOrBranchFilter);
        await TableReservationModel.deleteMany(businessOrBranchFilter);
        await OrderModel.deleteMany(businessOrBranchFilter);

        // Set employees to inactive
        await EmployeeModel.updateMany(
            businessOrBranchFilter,
            { $set: { availabilitystatus: "Inactive", status: false } }
        );

        // Update JobHistory in tenant DB
        await JobHistoryModel.updateMany(
            businessOrBranchFilter,
            { $set: { availabilitystatus: "Inactive", status: false } }
        );

        // Update JobHistory in central employee DB
        try {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (employeeDbConnection) {
                const CentralJobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
                await CentralJobHistoryModel.updateMany(
                    {
                        ownerid: owner.ownerid,
                        ...(branchIds.length > 0
                            ? { $or: [{ businessid: business.businessid }, { branchid: { $in: branchIds } }] }
                            : { businessid: business.businessid })
                    },
                    { $set: { availabilitystatus: "Inactive", status: false } }
                );
            }
        } catch (jobHistoryErr) {
            console.log("Error updating job history in employee DB on business deletion:", jobHistoryErr);
        }

        // Clean up Item branches
        const itemFilter = branchIds.length > 0
            ? { $or: [{ "branches.businessid": business.businessid }, { "branches.branchid": { $in: branchIds } }] }
            : { "branches.businessid": business.businessid };
        const itemsToUpdate = await ItemModel.find(itemFilter);
        for (const itemDoc of itemsToUpdate) {
            const updatedBranches = (itemDoc.branches || []).filter(
                b => b.businessid !== business.businessid && !branchIds.includes(b.branchid)
            );
            await ItemModel.updateOne(
                { _id: itemDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        // Clean up Addon branches
        const addonFilter = branchIds.length > 0
            ? { $or: [{ "branches.businessid": business.businessid }, { "branches.branchid": { $in: branchIds } }] }
            : { "branches.businessid": business.businessid };
        const addonsToUpdate = await AddonModel.find(addonFilter);
        for (const addonDoc of addonsToUpdate) {
            const updatedBranches = (addonDoc.branches || []).filter(
                b => b.businessid !== business.businessid && !branchIds.includes(b.branchid)
            );
            await AddonModel.updateOne(
                { _id: addonDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        // Clean up DealsBundles branches
        const dealsFilter = branchIds.length > 0
            ? { $or: [{ "branches.businessid": business.businessid }, { "branches.branchid": { $in: branchIds } }] }
            : { "branches.businessid": business.businessid };
        const dealsToUpdate = await DealsBundlesModel.find(dealsFilter);
        for (const dealDoc of dealsToUpdate) {
            const updatedBranches = (dealDoc.branches || []).filter(
                b => b.businessid !== business.businessid && !branchIds.includes(b.branchid)
            );
            await DealsBundlesModel.updateOne(
                { _id: dealDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        // Clean up Ingredient branchstocks
        if (branchIds.length > 0) {
            await IngredientModel.updateMany(
                {
                    $or: [
                        { "branchstocks.businessid": business.businessid },
                        { "branchstocks.branchid": { $in: branchIds } }
                    ]
                },
                {
                    $pull: {
                        branchstocks: {
                            $or: [
                                { businessid: business.businessid },
                                { branchid: { $in: branchIds } }
                            ]
                        }
                    }
                }
            );
        } else {
            await IngredientModel.updateMany(
                { "branchstocks.businessid": business.businessid },
                { $pull: { branchstocks: { businessid: business.businessid } } }
            );
        }

        // Clean up Supplier branches and inventory transactions
        if (branchIds.length > 0) {
            await SupplierModel.updateMany(
                { branches: { $in: branchIds } },
                { $pull: { branches: { $in: branchIds } } }
            );

            await PurchaseModel.deleteMany({ branchid: { $in: branchIds } });
            await StockAdjustmentModel.deleteMany({ branchid: { $in: branchIds } });
            await StockTransferModel.deleteMany({
                $or: [
                    { frombranchid: { $in: branchIds } },
                    { tobranchid: { $in: branchIds } }
                ]
            });
            await StockLedgerModel.deleteMany({ branchid: { $in: branchIds } });
        }

        // Clean up WebsiteSetting for this business in Owner DB
        try {
            const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
            const WebsiteSettingModel = ownerDbConnection.model("WebsiteSetting", WebsiteSetting);
            await WebsiteSettingModel.deleteMany({ businessid: business.businessid });
        } catch (wsDeleteErr) {
            console.log("Error deleting website settings for business:", wsDeleteErr);
        }

        // Decrement usage limits in subscription history after business is deleted (only if active subscription exists and planaccess is "limited")
        try {
            const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
            const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

            if (activeSubscriptionForUpdate) {
                if (activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                    if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                        // Decrement business usage limits if business was active
                        if (business.status === true) {
                            const businessLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "business");
                            if (businessLimitIndex !== -1) {
                                const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits) || 0;
                                activeSubscriptionForUpdate.planlimits[businessLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                            }
                        }

                        // Decrement branch usage limits for active branches that were deleted
                        const activeBranchesCount = branches.filter(b => b.status === true).length;
                        if (activeBranchesCount > 0) {
                            const branchLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "branch");
                            if (branchLimitIndex !== -1) {
                                const currentBranchUsage = parseInt(activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits) || 0;
                                activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = Math.max(0, currentBranchUsage - activeBranchesCount).toString();
                            }
                        }

                        await activeSubscriptionForUpdate.save();
                    }
                }
            }
        } catch (usageLimitError) {
            console.log("Error updating usage limits after business deletion:", usageLimitError);
            return res.status(500).json({ message: "Error updating usage limits. Business was deleted but usage limits could not be updated." });
        }

        return res.status(200).json({ message: "Business deleted successfully" });
    } catch (error) {
        console.log("Error deleting Business:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_business, get_business_statustrue, add_business, edit_business, updatebusiness_status, updatebusiness, deletebusiness };