const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const Business = require("../../../models/Owner/Main/business-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");
const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Employee = require("../../../models/Owner/HRMS/employee-model");
const TableReservation = require("../../../models/Owner/Home/tablereservation-model");
const Review = require("../../../models/Owner/Home/review-model");
const OrderModelSchema = require("../../../models/Owner/Home/Order-model");
const jobhistorySchema = require("../../../models/Employee/Profile/jobhistory-model-owner");
const EmployeePermission = require("../../../models/Owner/HRMS/employeepermission-model");
const Ingredient = require("../../../models/Owner/Inventory/ingredient-model");
const Supplier = require("../../../models/Owner/Inventory/supplier-model");
const Purchase = require("../../../models/Owner/Inventory/purchase-model");
const StockAdjustment = require("../../../models/Owner/Inventory/stockadjustment-model");
const StockTransfer = require("../../../models/Owner/Inventory/stocktransfer-model");
const StockLedger = require("../../../models/Owner/Inventory/stockledger-model");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { paginateQuery } = require("../../../utils/paginationHelper");

const getManagerActiveBranchIds = async (owner, req) => {
    const isManager =
        req.userType === "Manager" ||
        req.userRole === "employee" ||
        (req.user && req.user.role === "Manager") ||
        (req.user && req.user.employeeid && req.userType !== "Owner");

    if (!isManager || !req.user) {
        return null;
    }

    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return null;

        const JobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);

        let employeeIdNum = req.user.employeeid;
        if (!employeeIdNum && req.user._id) {
            const CentralEmp = Employee(employeeDbConnection);
            const empDoc = await CentralEmp.findById(req.user._id);
            if (empDoc && empDoc.employeeid) {
                employeeIdNum = empDoc.employeeid;
            }
        }

        if (!employeeIdNum) return [];

        const activeJobs = await JobHistoryModel.find({
            employeeid: employeeIdNum,
            ownerid: owner.ownerid,
            $and: [
                {
                    $or: [
                        { status: true },
                        { status: "true" }
                    ]
                },
                {
                    $or: [
                        { availabilitystatus: { $regex: /^active$/i } },
                        { availabilitystatus: { $exists: false } },
                        { availabilitystatus: null }
                    ]
                }
            ]
        });

        if (activeJobs && activeJobs.length > 0) {
            const branchIds = activeJobs
                .map((job) => job.branchid)
                .filter((id) => id !== undefined && id !== null);
            if (branchIds.length > 0) {
                return branchIds;
            }
        }

        return [];
    } catch (err) {
        console.log("Error finding manager active branch IDs:", err);
        return null;
    }
};

const get_branch = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const baseQuery = managerBranchIds !== null ? { branchid: { $in: managerBranchIds } } : {};

        const result = await paginateQuery(BranchModel, req.query, {
            baseFilter: baseQuery,
            searchFields: ['branchname', 'businessname', 'phone', 'cityname', 'statename', 'countryname', 'address'],
            defaultSort: { updatedAt: -1 },
        });

        const rawBranches = result.data || [];
        let branchesWithBusiness = rawBranches;
        try {
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const businesses = await BusinessModel.find({});
            const businessMap = new Map(businesses.map(b => [String(b.businessid), b.imageUrl]));
            branchesWithBusiness = rawBranches.map(b => {
                const bObj = typeof b.toObject === 'function' ? b.toObject() : { ...b };
                const bImg = businessMap.get(String(b.businessid)) || "";
                bObj.businessimageUrl = bImg;
                bObj.businessImageUrl = bImg;
                return bObj;
            });
        } catch (bErr) {
            console.log("Error attaching business image in get_branch:", bErr);
        }

        if (result.isPaginated) {
            return res.status(200).json({
                data: branchesWithBusiness,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(branchesWithBusiness);
    } catch (error) {
        console.log("Error fetching Branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branch_with_businessid = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const query = { businessid: req.params.businessid };
        if (managerBranchIds !== null) {
            query.branchid = { $in: managerBranchIds };
        }

        const branch = await BranchModel.find(query);
        return res.status(200).json(branch);
    } catch (error) {
        console.log("Error fetching Branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branch_with_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const query = { status: true };
        if (managerBranchIds !== null) {
            query.branchid = { $in: managerBranchIds };
        }

        const branch = await BranchModel.find(query).sort({ branchname: 1 });

        let branchesWithBusiness = branch;
        try {
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const businesses = await BusinessModel.find({});
            const businessMap = new Map(businesses.map(b => [String(b.businessid), b.imageUrl]));
            branchesWithBusiness = branch.map(b => {
                const bObj = b.toObject();
                const bImg = businessMap.get(String(b.businessid)) || "";
                bObj.businessimageUrl = bImg;
                bObj.businessImageUrl = bImg;
                return bObj;
            });
        } catch (bErr) {
            console.log("Error attaching business image in get_branch_with_statustrue:", bErr);
        }

        return res.status(200).json(branchesWithBusiness);
    } catch (error) {
        console.log("Error fetching Branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const addbranch = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent adding branch
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        // Only check limits if planaccess is "limited"
        if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
            if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                // Find branch limit in planlimits
                const branchLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "branch");

                if (branchLimitConfig) {
                    const limitValue = parseInt(branchLimitConfig.limit) || 0;
                    const currentUsage = parseInt(branchLimitConfig.usagelimits) || 0;

                    // Check if current usage is less than limit
                    if (currentUsage >= limitValue) {
                        return res.status(403).json({ message: `Branch limit exceeded. You have reached the maximum limit of branches for your current plan.` });
                    }
                } else {
                    // Branch limit not found in planlimits
                    return res.status(400).json({ message: "Branch limit not found in your subscription plan." });
                }
            }
        }

        uploadToS3("branch")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { businessid, branchname, phone, address, countryname, statename, cityname, postalcode } = req.body;

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const BusinessModel = ownerDbConnection.model("Businesses", Business);
            const business = await BusinessModel.findOne({ businessid });

            let currencyDetails = null;
            if (countryname) {
                const currencyObj = await Currency(req.db).findOne({
                    countryname: { $regex: new RegExp(`^${countryname.trim()}$`, "i") }
                });
                if (currencyObj) {
                    currencyDetails = {
                        currencyid: currencyObj.currencyid,
                        currency: currencyObj.currency,
                        currencysymbol: currencyObj.currencysymbol,
                        currencyposition: currencyObj.currencyposition,
                        thousandseparator: currencyObj.thousandseparator,
                        decimalseparator: currencyObj.decimalseparator,
                        decimal: currencyObj.decimal
                    };
                }
            }

            if (!business) return res.status(400).json({ message: "Please Select Business Details" });
            if (!currencyDetails) return res.status(400).json({ message: "Currency details not found for the selected country" });

            const existingBranch = await BranchModel.findOne({ branchname, businessid });
            if (existingBranch) return res.status(400).json({ message: "Branch name already exists for this Business" });

            const existingPhone = await BranchModel.findOne({ phone });
            if (existingPhone) return res.status(400).json({ message: "Phone No. Already Exists" });

            const maxBranchId = await BranchModel.findOne().sort({ branchid: -1 });
            const nextBranchId = maxBranchId ? parseInt(maxBranchId.branchid) + 1 : 1;

            const imageUrl = req.file.location;

            const newBranch = new BranchModel({
                branchid: nextBranchId,
                ownerid: owner.ownerid,
                businessid,
                currencyid: currencyDetails.currencyid,
                imageUrl,
                branchname,
                businessname: business.businessname,
                phone,
                address,
                postalcode,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                decimal: currencyDetails.decimal,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                cityname: cityname,
                statename: statename,
                countryname: countryname,
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });
            await newBranch.save();

            const BranchAdminModel = Branch_Admin(req.db);
            const newBranchAdmin = new BranchAdminModel({
                ownerid: owner.ownerid,
                businessid,
                currencyid: currencyDetails.currencyid,
                imageUrl,
                businessname: business.businessname,
                branchid: nextBranchId,
                branchname,
                phone,
                address,
                postalcode,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                decimal: currencyDetails.decimal,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                cityname: cityname,
                statename: statename,
                countryname: countryname,
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newBranchAdmin.save();

            // Create default branch hours
            const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
            const daysOfWeek = [
                { dayid: 1, dayname: "Monday" },
                { dayid: 2, dayname: "Tuesday" },
                { dayid: 3, dayname: "Wednesday" },
                { dayid: 4, dayname: "Thursday" },
                { dayid: 5, dayname: "Friday" },
                { dayid: 6, dayname: "Saturday" },
                { dayid: 7, dayname: "Sunday" }
            ];

            const defaultWorkingHours = daysOfWeek.map(day => ({
                dayid: day.dayid,
                dayname: day.dayname,
                openingtime: {
                    openingtimeHour: 9,
                    openingtimeMinute: 0,
                    openingperiod: "AM"
                },
                closingtime: {
                    closeingtimeHour: 5,
                    closeingtimeMinute: 0,
                    closeingperiod: "PM"
                },
                breaktimes: [],
                dayoff: false
            }));

            const defaultBranchHours = new BranchHoursModel({
                ownerid: owner.ownerid,
                businessid,
                branchid: nextBranchId,
                timezone: 'Asia/Kolkata',
                workinghours: defaultWorkingHours,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await defaultBranchHours.save();

            const orderTypeMapping = [
                { name: 'Delivery', id: 1 },
                { name: 'Pickup', id: 2 },
                { name: 'Takeaway', id: 3 },
                { name: 'Dine-in', id: 4 }
            ];

            const parsedOrderTypes = orderTypeMapping.map(type => ({
                ordertypeid: type.id,
                ordertypename: type.name,
                isEnabled: false,
                taxes: []
            }));

            const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
            const defaultBranchSetting = new BranchSettingModel({
                ownerid: owner.ownerid,
                businessid,
                branchid: nextBranchId,
                pos: false,
                taxes: [],
                ordertypes: parsedOrderTypes,
                taxApplicationMode: "apply_all",
                itemTaxOverridesBranch: false,
                itemTaxOverridesOrderType: false,
                orderTypeTaxOverridesBranch: false,
                tablereservation: false,
                assigntochef: false,
                showbranchonuserside: true,
                roundoff: {
                    status: false
                },
                afterHoursOrdering: {
                    status: false,
                    allowedOrderTypes: ["Delivery", "Pickup", "Takeaway"]
                }
            });
            await defaultBranchSetting.save();

            // Increment usage limits in subscription history after branch is added successfully (only if planaccess is "limited")
            try {
                const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
                const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

                // Only update usage limits if planaccess is "limited"
                if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                    if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                        // Find branch limit in planlimits and increment usagelimits
                        const branchLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "branch");

                        if (branchLimitIndex !== -1) {
                            // Increment usagelimits
                            const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits) || 0;
                            activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = (currentUsage + 1).toString();
                            await activeSubscriptionForUpdate.save();
                        } else {
                            // Branch limit not found in planlimits
                            return res.status(400).json({ message: "Branch limit not found in your subscription plan. Branch was created but usage limits could not be updated." });
                        }
                    }
                }
            } catch (usageLimitError) {
                console.log("Error updating usage limits after branch creation:", usageLimitError);
                return res.status(500).json({ message: "Error updating usage limits. Branch was created but usage limits could not be updated." });
            }

            return res.status(201).json(newBranch);
        });
    } catch (error) {
        console.log("Error adding owner", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const edit_branch = async (req, res) => {
    const { branchid } = req.params;
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid
        });

        const combinedBranch = branch.toObject();

        try {
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const businessDoc = await BusinessModel.findOne({ businessid: branch.businessid });
            if (businessDoc) {
                combinedBranch.businessimageUrl = businessDoc.imageUrl || "";
                if (businessDoc.businessname) {
                    combinedBranch.businessname = businessDoc.businessname;
                }
            }
        } catch (bErr) {
            console.log("Error fetching Business for Branch:", bErr);
        }

        if (branchSetting) {
            combinedBranch.taxes = branchSetting.taxes || [];
            combinedBranch.ordertypes = branchSetting.ordertypes || [];
            combinedBranch.taxApplicationMode = branchSetting.taxApplicationMode;
            combinedBranch.itemTaxOverridesBranch = branchSetting.itemTaxOverridesBranch;
            combinedBranch.itemTaxOverridesOrderType = branchSetting.itemTaxOverridesOrderType;
            combinedBranch.orderTypeTaxOverridesBranch = branchSetting.orderTypeTaxOverridesBranch;
            combinedBranch.inclusiveTaxIncreasesPrice = branchSetting.inclusiveTaxIncreasesPrice;
            combinedBranch.tablereservation = branchSetting.tablereservation;
        } else {
            combinedBranch.taxes = [];
            combinedBranch.ordertypes = [];
            combinedBranch.taxApplicationMode = "apply_all";
            combinedBranch.itemTaxOverridesBranch = false;
            combinedBranch.itemTaxOverridesOrderType = false;
            combinedBranch.orderTypeTaxOverridesBranch = false;
            combinedBranch.inclusiveTaxIncreasesPrice = false;
            combinedBranch.tablereservation = false;
        }

        return res.status(200).json(combinedBranch);
    } catch (error) {
        console.log("Error fetching Branch by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatebranch_status = async (req, res) => {
    try {
        const { branchid } = req.params;
        const { status } = req.body;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent updating branch
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        // Check active subscription and branch limits when activating branch (status = true) (only if planaccess is "limited")
        // Convert status to boolean for comparison
        const statusBoolean = status === true || status === "true" || status === 1;
        const oldStatusBoolean = branch.status === true || branch.status === "true" || branch.status === 1;

        if (statusBoolean && !oldStatusBoolean) {
            // Only check limits if planaccess is "limited"
            if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
                if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                    // Find branch limit in planlimits
                    const branchLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "branch");

                    if (branchLimitConfig) {
                        const limitValue = parseInt(branchLimitConfig.limit) || 0;
                        const currentUsage = parseInt(branchLimitConfig.usagelimits) || 0;

                        // Check if current usage is less than limit
                        if (currentUsage >= limitValue) {
                            return res.status(403).json({ message: `Branch limit exceeded. You have reached the maximum limit of branches for your current plan.` });
                        }
                    } else {
                        // Branch limit not found in planlimits
                        return res.status(400).json({ message: "Branch limit not found in your subscription plan." });
                    }
                }
            }
        }

        const updatedBranch = await BranchModel.findByIdAndUpdate(branchid, { status, updatedAt: new Date().toISOString() }, { new: true });

        const BranchAdminModel = Branch_Admin(req.db);
        const updatedBranchAdmin = await BranchAdminModel.findOneAndUpdate(
            { branchid: branch.branchid, ownerid: branch.ownerid },
            { status, updatedAt: new Date().toISOString() },
            { new: true }
        );

        if (!updatedBranchAdmin) console.log("Branch not found in Branch_Admin table");

        // Update usage limits in subscription history after branch status is updated (only if planaccess is "limited")
        try {
            const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
            const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

            // Only update usage limits if planaccess is "limited"
            if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                    // Find branch limit in planlimits
                    const branchLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "branch");

                    if (branchLimitIndex !== -1) {
                        const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits) || 0;

                        // Convert status to boolean for comparison
                        const newStatusBoolean = status === true || status === "true" || status === 1;
                        const oldStatusBoolean = branch.status === true || branch.status === "true" || branch.status === 1;

                        // Increment if activating (false -> true), decrement if deactivating (true -> false)
                        if (!oldStatusBoolean && newStatusBoolean) {
                            // Activating: increment
                            activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = (currentUsage + 1).toString();
                            await activeSubscriptionForUpdate.save();
                        } else if (oldStatusBoolean && !newStatusBoolean) {
                            // Deactivating: decrement (but not below 0)
                            activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                            await activeSubscriptionForUpdate.save();
                        }
                    } else {
                        // Branch limit not found in planlimits
                        return res.status(400).json({ message: "Branch limit not found in your subscription plan. Branch status was updated but usage limits could not be updated." });
                    }
                }
            }
        } catch (usageLimitError) {
            console.log("Error updating usage limits after branch status update:", usageLimitError);
            return res.status(500).json({ message: "Error updating usage limits. Branch status was updated but usage limits could not be updated." });
        }

        if (status === false || status === "false" || status === 0) {
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            const dealsToUpdate = await DealsBundlesModel.find({ "branches.branchid": updatedBranch.branchid });
            for (const dealDoc of dealsToUpdate) {
                const updatedBranches = (dealDoc.branches || []).filter(b => b.branchid !== updatedBranch.branchid);
                await DealsBundlesModel.updateOne(
                    { _id: dealDoc._id },
                    { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
                );
            }
        }

        return res.status(200).json(updatedBranch);
    } catch (error) {
        console.log("Error updating Branch status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateBranch = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        // Check if owner has any active subscription
        const SubscriptionHistoryModel = SubscriptionHistory(req.db);
        const activeSubscription = await SubscriptionHistoryModel.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

        // If no active subscription found, prevent updating branch
        if (!activeSubscription) {
            return res.status(403).json({ message: "You do not have an active subscription. Please subscribe to a plan first." });
        }

        uploadToS3("branch")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { branchid } = req.params;
            const { businessid, branchname, phone, address, countryname, statename, cityname, status, postalcode } = req.body;

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const BusinessModel = ownerDbConnection.model("Businesses", Business);
            const business = await BusinessModel.findOne({ businessid });

            let currencyDetails = null;
            if (countryname) {
                const currencyObj = await Currency(req.db).findOne({
                    countryname: { $regex: new RegExp(`^${countryname.trim()}$`, "i") }
                });
                if (currencyObj) {
                    currencyDetails = {
                        currencyid: currencyObj.currencyid,
                        currency: currencyObj.currency,
                        currencysymbol: currencyObj.currencysymbol,
                        currencyposition: currencyObj.currencyposition,
                        thousandseparator: currencyObj.thousandseparator,
                        decimalseparator: currencyObj.decimalseparator,
                        decimal: currencyObj.decimal
                    };
                }
            }

            if (!business) return res.status(400).json({ message: "Please Select Business Details" });
            if (!currencyDetails) return res.status(400).json({ message: "Currency details not found for the selected country" });

            const branchexisting = await BranchModel.findOne({ _id: branchid });
            if (!branchexisting) return res.status(404).json({ message: "Branch not found" });

            // Save the old status before modifying
            const oldStatus = branchexisting.status;

            // Check active subscription and branch limits when activating branch (status = true) (only if planaccess is "limited")
            // Convert status to boolean if it's a string
            const statusBoolean = status === true || status === "true" || status === 1;
            if (statusBoolean && oldStatus === false) {
                // Only check limits if planaccess is "limited"
                if (activeSubscription.planaccess && activeSubscription.planaccess.toLowerCase() === "limited") {
                    if (activeSubscription.planlimits && activeSubscription.planlimits.length > 0) {
                        // Find branch limit in planlimits
                        const branchLimitConfig = activeSubscription.planlimits.find(limit => limit.page && limit.page.toLowerCase() === "branch");

                        if (branchLimitConfig) {
                            const limitValue = parseInt(branchLimitConfig.limit) || 0;
                            const currentUsage = parseInt(branchLimitConfig.usagelimits) || 0;

                            // Check if current usage is less than limit
                            if (currentUsage >= limitValue) {
                                return res.status(403).json({ message: `Branch limit exceeded. You have reached the maximum limit of branches for your current plan.` });
                            }
                        } else {
                            // Branch limit not found in planlimits
                            return res.status(400).json({ message: "Branch limit not found in your subscription plan." });
                        }
                    }
                }
            }

            const existingBranch = await BranchModel.findOne({ branchname, businessid, _id: { $ne: branchid } });
            if (existingBranch) return res.status(400).json({ message: "Branch name already exists for this Business" });

            const existingphone = await BranchModel.findOne({ phone, _id: { $ne: branchid } });
            if (existingphone) return res.status(400).json({ message: "Phone No. Already Exists" });


            let newImageUrl = branchexisting.imageUrl;
            if (req.file && branchexisting.imageUrl) {
                await deleteImageFromS3(branchexisting.imageUrl, owner.dbName, "branch");
                newImageUrl = req.file.location;
            } else if (req.file && !branchexisting.imageUrl) {
                newImageUrl = req.file.location;
            }

            const updatedBranch = await BranchModel.findByIdAndUpdate(
                { _id: branchid },
                {
                    businessid,
                    branchname,
                    businessname: business.businessname,
                    phone,
                    address,
                    postalcode,
                    currencyid: currencyDetails.currencyid,
                    imageUrl: newImageUrl,
                    currency: currencyDetails.currency,
                    currencysymbol: currencyDetails.currencysymbol,
                    currencyposition: currencyDetails.currencyposition,
                    decimal: currencyDetails.decimal,
                    thousandseparator: currencyDetails.thousandseparator,
                    decimalseparator: currencyDetails.decimalseparator,
                    cityname: cityname,
                    statename: statename,
                    countryname: countryname,
                    status,
                    updatedAt: new Date().toISOString()
                },
                { new: true }
            );

            if (!updatedBranch) return res.status(404).json({ message: "Branch not found" });

            const BranchAdminModel = Branch_Admin(req.db);
            const existingBranchAdmin = await BranchAdminModel.findOne({ branchid: updatedBranch.branchid, ownerid: owner.ownerid });

            const branchAdminUpdateData = {
                businessid: updatedBranch.businessid,
                businessname: updatedBranch.businessname,
                branchname: updatedBranch.branchname,
                phone: updatedBranch.phone,
                address: updatedBranch.address,
                postalcode: updatedBranch.postalcode,
                currencyid: updatedBranch.currencyid,
                imageUrl: updatedBranch.imageUrl,
                currency: updatedBranch.currency,
                currencysymbol: updatedBranch.currencysymbol,
                currencyposition: updatedBranch.currencyposition,
                decimal: updatedBranch.decimal,
                thousandseparator: updatedBranch.thousandseparator,
                decimalseparator: updatedBranch.decimalseparator,
                cityname: updatedBranch.cityname,
                statename: updatedBranch.statename,
                countryname: updatedBranch.countryname,
                status: updatedBranch.status,
                updatedAt: new Date().toISOString()
            };

            if (!existingBranchAdmin) {
                const newBranchAdmin = new BranchAdminModel({
                    ownerid: owner.ownerid,
                    branchid: updatedBranch.branchid,
                    ...branchAdminUpdateData,
                    createdAt: new Date().toISOString(),
                });
                await newBranchAdmin.save();
                console.log("Branch added to Branch_Admin table.");
            } else {
                await BranchAdminModel.findOneAndUpdate(
                    { branchid: updatedBranch.branchid, ownerid: owner.ownerid },
                    branchAdminUpdateData,
                    { new: true }
                );
            }

            // Update branch details (branchname, currency, etc.) in Item, Addon, DealsBundles, Table, Employee, TableReservation, Review, Order models for this branch
            const ItemModel = ownerDbConnection.model("Item", Item);
            const AddonModel = ownerDbConnection.model("Addon", Addon);
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            const TableModel = ownerDbConnection.model("Table", Table);
            const EmployeeModel = ownerDbConnection.model("Employee", Employee);
            const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);
            const ReviewModel = ownerDbConnection.model("OwnerReview", Review);
            const OrderModel = ownerDbConnection.model("Order", OrderModelSchema);
            const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
            const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

            await ItemModel.updateMany(
                { "branches.branchid": updatedBranch.branchid },
                {
                    $set: {
                        "branches.$[elem].businessid": updatedBranch.businessid,
                        "branches.$[elem].branchname": updatedBranch.branchname,
                        "branches.$[elem].currency": updatedBranch.currency,
                        "branches.$[elem].currencysymbol": updatedBranch.currencysymbol,
                        "branches.$[elem].currencyposition": updatedBranch.currencyposition,
                        "branches.$[elem].decimal": updatedBranch.decimal,
                        "branches.$[elem].thousandseparator": updatedBranch.thousandseparator,
                        "branches.$[elem].decimalseparator": updatedBranch.decimalseparator
                    }
                },
                {
                    arrayFilters: [{ "elem.branchid": updatedBranch.branchid }]
                }
            );

            await AddonModel.updateMany(
                { "branches.branchid": updatedBranch.branchid },
                {
                    $set: {
                        "branches.$[elem].businessid": updatedBranch.businessid,
                        "branches.$[elem].branchname": updatedBranch.branchname,
                        "branches.$[elem].currency": updatedBranch.currency,
                        "branches.$[elem].currencysymbol": updatedBranch.currencysymbol,
                        "branches.$[elem].currencyposition": updatedBranch.currencyposition,
                        "branches.$[elem].decimal": updatedBranch.decimal,
                        "branches.$[elem].thousandseparator": updatedBranch.thousandseparator,
                        "branches.$[elem].decimalseparator": updatedBranch.decimalseparator
                    }
                },
                {
                    arrayFilters: [{ "elem.branchid": updatedBranch.branchid }]
                }
            );

            if (updatedBranch.status === false || updatedBranch.status === "false") {
                const dealsToUpdate = await DealsBundlesModel.find({ "branches.branchid": updatedBranch.branchid });
                for (const dealDoc of dealsToUpdate) {
                    const updatedBranches = (dealDoc.branches || []).filter(b => b.branchid !== updatedBranch.branchid);
                    await DealsBundlesModel.updateOne(
                        { _id: dealDoc._id },
                        { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
                    );
                }
            } else {
                await DealsBundlesModel.updateMany(
                    { "branches.branchid": updatedBranch.branchid },
                    {
                        $set: {
                            "branches.$[elem].businessid": updatedBranch.businessid,
                            "branches.$[elem].branchname": updatedBranch.branchname,
                            "branches.$[elem].currency": updatedBranch.currency,
                            "branches.$[elem].currencysymbol": updatedBranch.currencysymbol,
                            "branches.$[elem].currencyposition": updatedBranch.currencyposition,
                            "branches.$[elem].decimal": updatedBranch.decimal,
                            "branches.$[elem].thousandseparator": updatedBranch.thousandseparator,
                            "branches.$[elem].decimalseparator": updatedBranch.decimalseparator
                        }
                    },
                    {
                        arrayFilters: [{ "elem.branchid": updatedBranch.branchid }]
                    }
                );
            }

            await TableModel.updateMany(
                { branchid: updatedBranch.branchid },
                { branchname: updatedBranch.branchname, businessname: updatedBranch.businessname, businessid: updatedBranch.businessid }
            );

            await EmployeeModel.updateMany(
                { branchid: updatedBranch.branchid },
                { branchname: updatedBranch.branchname, businessname: updatedBranch.businessname, businessid: updatedBranch.businessid }
            );

            await TableReservationModel.updateMany(
                { branchid: updatedBranch.branchid },
                { branchname: updatedBranch.branchname, businessname: updatedBranch.businessname, businessid: updatedBranch.businessid }
            );

            await ReviewModel.updateMany(
                { branchid: updatedBranch.branchid },
                { branchname: updatedBranch.branchname, businessname: updatedBranch.businessname, businessid: updatedBranch.businessid }
            );

            await OrderModel.updateMany(
                { branchid: updatedBranch.branchid },
                { branchname: updatedBranch.branchname, businessname: updatedBranch.businessname, businessid: updatedBranch.businessid }
            );

            await BranchHoursModel.updateMany(
                { branchid: updatedBranch.branchid },
                { businessid: updatedBranch.businessid }
            );

            await BranchSettingModel.updateMany(
                { branchid: updatedBranch.branchid },
                { businessid: updatedBranch.businessid }
            );

            const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission);
            await EmployeePermissionModel.updateMany(
                { branchid: updatedBranch.branchid },
                { businessid: updatedBranch.businessid }
            );

            try {
                await connectEmployeeDB();
                const employeeDbConnection = getEmployeeDBConnection();
                if (employeeDbConnection) {
                    const CentralJobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
                    await CentralJobHistoryModel.updateMany(
                        { branchid: updatedBranch.branchid, ownerid: owner.ownerid },
                        {
                            branchname: updatedBranch.branchname,
                            businessname: updatedBranch.businessname,
                            businessid: updatedBranch.businessid
                        }
                    );
                }
            } catch (jobHistoryErr) {
                console.log("Error updating JobHistory in employee DB on branch update:", jobHistoryErr);
            }

            const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
            await IngredientModel.updateMany(
                { "branchstocks.branchid": updatedBranch.branchid },
                {
                    $set: {
                        "branchstocks.$[elem].businessid": updatedBranch.businessid,
                        "branchstocks.$[elem].branchname": updatedBranch.branchname,
                        "branchstocks.$[elem].businessname": updatedBranch.businessname,
                        "branchstocks.$[elem].currency": updatedBranch.currency,
                        "branchstocks.$[elem].currencysymbol": updatedBranch.currencysymbol,
                        "branchstocks.$[elem].currencyposition": updatedBranch.currencyposition,
                        "branchstocks.$[elem].decimal": updatedBranch.decimal,
                        "branchstocks.$[elem].thousandseparator": updatedBranch.thousandseparator,
                        "branchstocks.$[elem].decimalseparator": updatedBranch.decimalseparator
                    }
                },
                {
                    arrayFilters: [{ "elem.branchid": updatedBranch.branchid }]
                }
            );

            const PurchaseModel = ownerDbConnection.model("Purchase", Purchase);
            await PurchaseModel.updateMany(
                { branchid: updatedBranch.branchid },
                {
                    $set: {
                        branchname: updatedBranch.branchname,
                        currency: updatedBranch.currency,
                        currencysymbol: updatedBranch.currencysymbol,
                        currencyposition: updatedBranch.currencyposition,
                        decimal: updatedBranch.decimal,
                        thousandseparator: updatedBranch.thousandseparator,
                        decimalseparator: updatedBranch.decimalseparator
                    }
                }
            );

            const StockAdjustmentModel = ownerDbConnection.model("StockAdjustment", StockAdjustment);
            await StockAdjustmentModel.updateMany(
                { branchid: updatedBranch.branchid },
                {
                    $set: {
                        branchname: updatedBranch.branchname
                    }
                }
            );

            const StockTransferModel = ownerDbConnection.model("StockTransfer", StockTransfer);
            await StockTransferModel.updateMany(
                { frombranchid: updatedBranch.branchid },
                {
                    $set: {
                        frombranchname: updatedBranch.branchname
                    }
                }
            );
            await StockTransferModel.updateMany(
                { tobranchid: updatedBranch.branchid },
                {
                    $set: {
                        tobranchname: updatedBranch.branchname
                    }
                }
            );

            // Update usage limits in subscription history after branch is updated (only if planaccess is "limited")
            try {
                const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
                const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

                // Only update usage limits if planaccess is "limited"
                if (activeSubscriptionForUpdate && activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                    if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                        // Find branch limit in planlimits
                        const branchLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "branch");

                        if (branchLimitIndex !== -1) {
                            const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits) || 0;

                            // Convert status to boolean for comparison
                            const newStatusBoolean = status === true || status === "true" || status === 1;
                            const oldStatusBoolean = oldStatus === true || oldStatus === "true" || oldStatus === 1;

                            // Increment if activating (false -> true), decrement if deactivating (true -> false)
                            if (!oldStatusBoolean && newStatusBoolean) {
                                // Activating: increment
                                activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = (currentUsage + 1).toString();
                                await activeSubscriptionForUpdate.save();
                            } else if (oldStatusBoolean && !newStatusBoolean) {
                                // Deactivating: decrement (but not below 0)
                                activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                                await activeSubscriptionForUpdate.save();
                            }
                        } else {
                            // Branch limit not found in planlimits
                            return res.status(400).json({ message: "Branch limit not found in your subscription plan. Branch was updated but usage limits could not be updated." });
                        }
                    }
                }
            } catch (usageLimitError) {
                console.log("Error updating usage limits after branch update:", usageLimitError);
                return res.status(500).json({ message: "Error updating usage limits. Branch was updated but usage limits could not be updated." });
            }

            return res.status(200).json(updatedBranch);
        });
    } catch (error) {
        console.log("Error updating Branch status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const deletebranch = async (req, res) => {
    const { branchId } = req.params;
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const branch = await BranchModel.findOne({ _id: branchId });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        if (branch.imageUrl) await deleteImageFromS3(branch.imageUrl, owner.dbName, "branch");

        await BranchModel.deleteOne({ _id: branchId });

        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        await BranchHoursModel.deleteMany({ branchid: branch.branchid });

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        await BranchSettingModel.deleteMany({ branchid: branch.branchid });

        const BranchAdminModel = Branch_Admin(req.db);
        await BranchAdminModel.deleteOne({ branchid: branch.branchid, ownerid: owner.ownerid });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const TableModel = ownerDbConnection.model("Table", Table);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee);
        const ReviewModel = ownerDbConnection.model("OwnerReview", Review);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);
        const EmployeePermissionModel = ownerDbConnection.model("EmployeePermission", EmployeePermission);
        const IngredientModel = ownerDbConnection.model("Ingredient", Ingredient, "ingredients");
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier);
        const PurchaseModel = ownerDbConnection.model("Purchase", Purchase);
        const StockAdjustmentModel = ownerDbConnection.model("StockAdjustment", StockAdjustment);
        const StockTransferModel = ownerDbConnection.model("StockTransfer", StockTransfer);
        const StockLedgerModel = ownerDbConnection.model("StockLedger", StockLedger);
        const OrderModel = ownerDbConnection.model("Order", OrderModelSchema);

        const itemsToUpdate = await ItemModel.find({ "branches.branchid": branch.branchid });
        for (const itemDoc of itemsToUpdate) {
            const updatedBranches = (itemDoc.branches || []).filter(b => b.branchid !== branch.branchid);
            await ItemModel.updateOne(
                { _id: itemDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        const addonsToUpdate = await AddonModel.find({ "branches.branchid": branch.branchid });
        for (const addonDoc of addonsToUpdate) {
            const updatedBranches = (addonDoc.branches || []).filter(b => b.branchid !== branch.branchid);
            await AddonModel.updateOne(
                { _id: addonDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        const dealsToUpdate = await DealsBundlesModel.find({ "branches.branchid": branch.branchid });
        for (const dealDoc of dealsToUpdate) {
            const updatedBranches = (dealDoc.branches || []).filter(b => b.branchid !== branch.branchid);
            await DealsBundlesModel.updateOne(
                { _id: dealDoc._id },
                { $set: { branches: updatedBranches, branchcount: updatedBranches.length } }
            );
        }

        await IngredientModel.updateMany(
            { "branchstocks.branchid": branch.branchid },
            { $pull: { branchstocks: { branchid: branch.branchid } } }
        );

        await SupplierModel.updateMany(
            { branches: branch.branchid },
            { $pull: { branches: branch.branchid } }
        );

        await TableModel.deleteMany({ branchid: branch.branchid });
        await ReviewModel.deleteMany({ branchid: branch.branchid });
        await TableReservationModel.deleteMany({ branchid: branch.branchid });
        await EmployeePermissionModel.deleteMany({ branchid: branch.branchid });

        await EmployeeModel.updateMany(
            { branchid: branch.branchid },
            { $set: { availabilitystatus: "Inactive" } }
        );

        try {
            await connectEmployeeDB();
            const employeeDbConnection = getEmployeeDBConnection();
            if (employeeDbConnection) {
                const CentralJobHistoryModel = employeeDbConnection.model("JobHistory", jobhistorySchema);
                await CentralJobHistoryModel.updateMany(
                    { branchid: branch.branchid, ownerid: owner.ownerid },
                    { $set: { availabilitystatus: "Inactive", status: false } }
                );
            }
        } catch (jobHistoryErr) {
            console.log("Error updating JobHistory in employee DB on branch deletion:", jobHistoryErr);
        }

        await PurchaseModel.deleteMany({ branchid: branch.branchid });
        await StockAdjustmentModel.deleteMany({ branchid: branch.branchid });
        await StockTransferModel.deleteMany({
            $or: [
                { frombranchid: branch.branchid },
                { tobranchid: branch.branchid }
            ]
        });
        await StockLedgerModel.deleteMany({ branchid: branch.branchid });
        await OrderModel.deleteMany({ branchid: branch.branchid });

        // Decrement usage limits in subscription history after branch is deleted (if branch was active) (only if active subscription exists and planaccess is "limited")
        try {
            if (branch.status === true) {
                const SubscriptionHistoryModelForUpdate = SubscriptionHistory(req.db);
                const activeSubscriptionForUpdate = await SubscriptionHistoryModelForUpdate.findOne({ ownerid: owner.ownerid, status: "active" }).sort({ purchasedAt: -1 });

                // Only update usage limits if active subscription exists and planaccess is "limited"
                // If no active subscription found, do not decrease limits
                if (activeSubscriptionForUpdate) {
                    if (activeSubscriptionForUpdate.planaccess && activeSubscriptionForUpdate.planaccess.toLowerCase() === "limited") {
                        if (activeSubscriptionForUpdate.planlimits && activeSubscriptionForUpdate.planlimits.length > 0) {
                            // Find branch limit in planlimits
                            const branchLimitIndex = activeSubscriptionForUpdate.planlimits.findIndex(limit => limit.page && limit.page.toLowerCase() === "branch");

                            if (branchLimitIndex !== -1) {
                                // Decrement usagelimits (but not below 0)
                                const currentUsage = parseInt(activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits) || 0;
                                activeSubscriptionForUpdate.planlimits[branchLimitIndex].usagelimits = Math.max(0, currentUsage - 1).toString();
                                await activeSubscriptionForUpdate.save();
                            }
                        }
                    }
                }
                // If no active subscription found, limits are not decreased (branch is still deleted)
            }
        } catch (usageLimitError) {
            console.log("Error updating usage limits after branch deletion:", usageLimitError);
            return res.status(500).json({ message: "Error updating usage limits. Branch was deleted but usage limits could not be updated." });
        }

        return res.status(200).json({ message: "Branch deleted successfully" });
    } catch (error) {
        console.log("Error deleting Branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_branch, get_branch_with_statustrue, get_branch_with_businessid, addbranch, edit_branch, updatebranch_status, updateBranch, deletebranch, getManagerActiveBranchIds };