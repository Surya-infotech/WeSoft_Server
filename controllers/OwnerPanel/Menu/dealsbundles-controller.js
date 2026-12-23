const Owner = require("../../../models/UserType/owner-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { getManagerActiveBranchIds } = require("../Main/branch-controller");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

// Map day names (from frontend) to JS day numbers: Sunday=0, Monday=1, ..., Saturday=6
const DAY_NAME_TO_NUMBER = {
    Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6
};

function parseWeeklyDays(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const result = [];
    for (const d of raw) {
        if (typeof d === "number" && d >= 0 && d <= 6) {
            result.push(d);
        } else if (typeof d === "string") {
            const num = parseInt(d, 10);
            if (!isNaN(num) && num >= 0 && num <= 6) {
                result.push(num);
            } else {
                const dayNum = DAY_NAME_TO_NUMBER[d];
                if (dayNum !== undefined) result.push(dayNum);
            }
        }
    }
    return result.length ? result : null;
}

async function parseItems(reqBody, ItemModel, bundletype) {
    let rawItems = [];
    if (reqBody.items) {
        if (typeof reqBody.items === "string") {
            try {
                rawItems = JSON.parse(reqBody.items);
            } catch {
                rawItems = [];
            }
        } else if (Array.isArray(reqBody.items)) {
            rawItems = reqBody.items;
        }
    }

    if (Array.isArray(rawItems) && rawItems.length > 0) {
        const itemIdsNum = rawItems
            .map((item) => parseInt(item.itemid ?? item.value ?? item.id, 10))
            .filter((n) => !isNaN(n));
        const uniqueItemIds = [...new Set(itemIdsNum)];
        const foundItems = await ItemModel.find({ itemid: { $in: uniqueItemIds } }).lean();
        if (foundItems.length !== uniqueItemIds.length) {
            return { error: "One or more item are invalid or not found" };
        }
        const itemsArray = rawItems.map((raw) => {
            const idNum = parseInt(raw.itemid ?? raw.value ?? raw.id, 10);
            const item = foundItems.find((f) => f.itemid === idNum);
            if (!item) return null;
            const isUnlim = bundletype === "Unlimited" ? Boolean(raw.isunlimited ?? raw.isUnlimited) : false;
            const qty = isUnlim ? 1 : Math.max(1, parseInt(raw.quantity, 10) || 1);
            return {
                itemid: item.itemid,
                itemname: item.itemname,
                quantity: qty,
                isunlimited: isUnlim
            };
        }).filter(Boolean);
        return { itemsArray };
    }

    // Fallback to legacy itemids
    const itemids = reqBody.itemids;
    if (Array.isArray(itemids) && itemids.length > 0) {
        const itemIdsNum = itemids.map((id) => parseInt(id, 10)).filter((n) => !isNaN(n));
        const uniqueItemIds = [...new Set(itemIdsNum)];
        const foundItems = await ItemModel.find({ itemid: { $in: uniqueItemIds } }).lean();
        if (foundItems.length !== uniqueItemIds.length) {
            return { error: "One or more item are invalid or not found" };
        }
        const itemsArray = itemids.map((id) => {
            const itemIdNum = parseInt(id, 10);
            const item = foundItems.find((f) => f.itemid === itemIdNum);
            return item ? {
                itemid: item.itemid,
                itemname: item.itemname,
                quantity: 1,
                isunlimited: bundletype === "Unlimited"
            } : null;
        }).filter(Boolean);
        return { itemsArray };
    }

    return { itemsArray: [] };
}

const get_dealsbundles = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        let query = {};
        if (managerBranchIds !== null) {
            query = { "branches.branchid": { $in: managerBranchIds } };
        }

        const transformFn = managerBranchIds !== null ? (deal) => {
            const dealObj = deal && deal.toObject ? deal.toObject() : { ...deal };
            dealObj.branches = (dealObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            dealObj.branchcount = dealObj.branches.length;
            return dealObj;
        } : null;

        const result = await paginateQuery(DealsBundlesModel, req.query, {
            baseFilter: query,
            searchFields: ["dealsbundlesname", "bundletype", "description"],
            defaultSort: { updatedAt: -1 },
            transform: transformFn
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching Deals/Bundles:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_dealsbundles = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("dealsbundles")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { dealsbundlesname, bundletype, preparationtime, description, itemtype, availability, startdate, enddate, weeklydays, addonids, mealsessions } = req.body;

            if (!dealsbundlesname || !preparationtime) {
                return res.status(400).json({ message: "Deals & bundles name and Preparation Time are required" });
            }

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            const ItemModel = ownerDbConnection.model("Item", Item);
            const AddonModel = ownerDbConnection.model("Addon", Addon);

            const existingDealsBundles = await DealsBundlesModel.findOne({ dealsbundlesname, bundletype });
            if (existingDealsBundles) {
                return res.status(400).json({ message: "Deals & Bundles name already exists for this bundle type" });
            }

            const itemsParsed = await parseItems(req.body, ItemModel, bundletype);
            if (itemsParsed.error) {
                return res.status(400).json({ message: itemsParsed.error });
            }
            const itemsArray = itemsParsed.itemsArray;

            let addonsArray = [];
            if (Array.isArray(addonids) && addonids.length > 0) {
                const addonIdsNum = addonids.map((id) => parseInt(id, 10)).filter((n) => !isNaN(n));
                const foundAddons = await AddonModel.find({ addonid: { $in: addonIdsNum } }).lean();
                if (foundAddons.length !== addonIdsNum.length) {
                    return res.status(400).json({ message: "One or more addon are invalid or not found" });
                }
                addonsArray = foundAddons.map((addon) => ({
                    addonid: addon.addonid,
                    addonname: addon.addonname
                }));
            }

            const maxDealsBundlesId = await DealsBundlesModel.findOne().sort({ dealsbundlesid: -1 });
            const nextDealsBundlesId = maxDealsBundlesId ? parseInt(maxDealsBundlesId.dealsbundlesid) + 1 : 1;
            const imageUrl = req.file ? req.file.location : "";
            const currentDateTime = new Date().toISOString();

            // Branches are managed separately via update_dealsbundles_branches
            const branchesArray = [];
            const validMealSessions = ["Breakfast", "Lunch", "Dinner"];
            const mealSessionsArray = Array.isArray(mealsessions)
                ? mealsessions.filter((s) => validMealSessions.includes(s))
                : [];
            const defaultDays = [0, 1, 2, 3, 4, 5, 6];
            let availabilityObj = availability && typeof availability === "object"
                ? availability
                : { availabilityType: "Always", isLifetime: true, startDate: "", endDate: "", availableDays: defaultDays };

            const availabilityStr = typeof availability === "string" ? availability.toLowerCase() : "";
            if (availabilityStr === "always") {
                availabilityObj = {
                    availabilityType: "Always",
                    isLifetime: true,
                    startDate: "",
                    endDate: "",
                    availableDays: defaultDays
                };
            } else if (availabilityStr === "custom date") {
                const customStart = req.body.startdate ?? req.body.startDate ?? startdate ?? "";
                const customEnd = req.body.enddate ?? req.body.endDate ?? enddate ?? "";
                availabilityObj = {
                    availabilityType: "Custom Date",
                    isLifetime: false,
                    startDate: customStart,
                    endDate: customEnd,
                    availableDays: defaultDays
                };
            } else if (availabilityStr === "weekly") {
                const weekdaysRaw = req.body.weeklydays ?? req.body.weekdays ?? weeklydays;
                const weekdaysArray = parseWeeklyDays(weekdaysRaw) ?? defaultDays;
                availabilityObj = {
                    availabilityType: "Weekly",
                    isLifetime: false,
                    startDate: "",
                    endDate: "",
                    availableDays: weekdaysArray
                };
            }

            const newDealsBundles = new DealsBundlesModel({
                ownerid: owner.ownerid,
                dealsbundlesid: nextDealsBundlesId,
                dealsbundlesname,
                imageUrl,
                bundletype,
                availability: availabilityObj,
                preparationtime: parseInt(preparationtime, 10) || 0,
                mealsessions: mealSessionsArray,
                branchcount: branchesArray.length,
                branches: branchesArray,
                items: itemsArray,
                addons: addonsArray,
                description: description || "",
                itemtype,
                status: true,
                createdAt: currentDateTime,
                updatedAt: currentDateTime
            });

            await newDealsBundles.save();

            return res.status(201).json({ message: "Deals & Bundles added successfully", newDealsBundles });
        });
    } catch (error) {
        console.log("Error adding Deals & Bundles:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_dealsbundles_branches = async (req, res) => {
    const { dealsbundleId } = req.params;
    const { branches } = req.body;

    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        let finalBranches = branches;

        if (managerBranchIds !== null) {
            const existingDeal = await DealsBundlesModel.findOne({ _id: dealsbundleId });
            if (!existingDeal) return res.status(404).json({ message: "Deals & Bundles not found" });

            const otherBranches = (existingDeal.branches || []).filter(
                b => !managerBranchIds.includes(b.branchid)
            );
            finalBranches = [...otherBranches, ...(branches || [])];
        }

        const updatedDealsBundles = await DealsBundlesModel.findOneAndUpdate(
            { _id: dealsbundleId },
            { $set: { branches: finalBranches, branchcount: finalBranches.length, updatedAt: new Date().toISOString() } },
            { new: true }
        );

        if (!updatedDealsBundles) return res.status(404).json({ message: "Deals & Bundles not found" });

        if (managerBranchIds !== null) {
            const dealObj = updatedDealsBundles.toObject();
            dealObj.branches = (dealObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            dealObj.branchcount = dealObj.branches.length;
            return res.status(200).json({ message: "Branches updated successfully", dealsbundle: dealObj });
        }

        return res.status(200).json({ message: "Branches updated successfully", dealsbundle: updatedDealsBundles });
    } catch (error) {
        console.log("Error updating Deals/Bundles branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_dealsbundle = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const dealsbundle = await DealsBundlesModel.findOne({ _id: req.params.dealsbundleId });
        if (!dealsbundle) return res.status(404).json({ message: "Deals/Bundles not found" });

        if (managerBranchIds !== null) {
            const dealObj = dealsbundle.toObject();
            dealObj.branches = (dealObj.branches || []).filter(b => managerBranchIds.includes(b.branchid));
            dealObj.branchcount = dealObj.branches.length;
            return res.status(200).json(dealObj);
        }

        return res.status(200).json(dealsbundle);
    } catch (error) {
        console.log("Error fetching Deals/Bundles by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_dealsbundles_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const dealsbundle = await DealsBundlesModel.findOne({ _id: req.params.dealsbundleId });
        if (!dealsbundle) return res.status(404).json({ message: "Deals & Bundles not found" });

        const updatedDealsBundles = await DealsBundlesModel.findByIdAndUpdate(
            req.params.dealsbundleId,
            { status: req.body.status, updatedAt: new Date().toISOString() },
            { new: true }
        );

        return res.status(200).json(updatedDealsBundles);
    } catch (error) {
        console.log("Error updating Deals/Bundles status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_dealsbundle = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        req.params.ownerDbName = owner.dbName;

        uploadToS3("dealsbundles")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const { dealsbundlesname, bundletype, preparationtime, description, itemtype, availability, startdate, enddate, weeklydays, addonids, mealsessions, status } = req.body;

            if (!dealsbundlesname || !preparationtime) {
                return res.status(400).json({ message: "Deals & bundles name and Preparation Time are required" });
            }

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
            const ItemModel = ownerDbConnection.model("Item", Item);
            const AddonModel = ownerDbConnection.model("Addon", Addon);

            const existingDealsBundles = await DealsBundlesModel.findOne({ dealsbundlesname, bundletype: bundletype, _id: { $ne: req.params.dealsbundleId } });
            if (existingDealsBundles) {
                return res.status(400).json({ message: "Deals & Bundles name already exists for this bundle type" });
            }

            const itemsParsed = await parseItems(req.body, ItemModel, bundletype);
            if (itemsParsed.error) {
                return res.status(400).json({ message: itemsParsed.error });
            }
            const itemsArray = itemsParsed.itemsArray;

            const rawAddonIds = Array.isArray(addonids) ? addonids : (typeof addonids === "string" ? addonids.split(",").map((s) => String(s).trim()).filter(Boolean) : []);
            let addonsArray = [];
            if (rawAddonIds.length > 0) {
                const addonIdsNum = rawAddonIds.map((id) => parseInt(id, 10)).filter((n) => !isNaN(n));
                const uniqueAddonIds = [...new Set(addonIdsNum)];
                const foundAddons = await AddonModel.find({ addonid: { $in: uniqueAddonIds } }).lean();
                if (foundAddons.length !== uniqueAddonIds.length) {
                    return res.status(400).json({ message: "One or more addon are invalid or not found" });
                }
                addonsArray = foundAddons.map((addon) => ({
                    addonid: addon.addonid,
                    addonname: addon.addonname
                }));
            }

            const dealsbundle = await DealsBundlesModel.findById(req.params.dealsbundleId);
            if (!dealsbundle) return res.status(404).json({ message: "Deals & Bundles not found" });

            if (req.file && dealsbundle.imageUrl) {
                await deleteImageFromS3(dealsbundle.imageUrl, owner.dbName, "dealsbundles");
            }

            // Branches are managed separately via update_dealsbundles_branches; keep existing here
            const branchesArray = dealsbundle.branches || [];
            const validMealSessions = ["Breakfast", "Lunch", "Dinner"];
            const rawMealsessions = Array.isArray(mealsessions) ? mealsessions : (typeof mealsessions === "string" ? mealsessions.split(",").map((s) => String(s).trim()).filter(Boolean) : []);
            const mealSessionsArray = rawMealsessions.filter((s) => validMealSessions.includes(s));
            const defaultDays = [0, 1, 2, 3, 4, 5, 6];
            let availabilityObj = availability && typeof availability === "object"
                ? availability
                : { availabilityType: "Always", isLifetime: true, startDate: "", endDate: "", availableDays: defaultDays };

            const availabilityStr = typeof availability === "string" ? availability.toLowerCase() : "";
            if (availabilityStr === "always") {
                availabilityObj = {
                    availabilityType: "Always",
                    isLifetime: true,
                    startDate: "",
                    endDate: "",
                    availableDays: defaultDays
                };
            } else if (availabilityStr === "custom date") {
                const customStart = req.body.startdate ?? req.body.startDate ?? startdate ?? "";
                const customEnd = req.body.enddate ?? req.body.endDate ?? enddate ?? "";
                availabilityObj = {
                    availabilityType: "Custom Date",
                    isLifetime: false,
                    startDate: customStart,
                    endDate: customEnd,
                    availableDays: defaultDays
                };
            } else if (availabilityStr === "weekly") {
                const weekdaysRaw = req.body.weeklydays ?? req.body.weekdays ?? weeklydays;
                const weekdaysArray = parseWeeklyDays(weekdaysRaw) ?? dealsbundle.availability?.availableDays ?? defaultDays;
                availabilityObj = {
                    availabilityType: "Weekly",
                    isLifetime: false,
                    startDate: "",
                    endDate: "",
                    availableDays: weekdaysArray
                };
            }

            const updatedDealsBundles = await DealsBundlesModel.findByIdAndUpdate(
                req.params.dealsbundleId,
                {
                    dealsbundlesname,
                    imageUrl: req.file ? req.file.location : dealsbundle.imageUrl,
                    bundletype,
                    availability: availabilityObj,
                    preparationtime: parseInt(preparationtime, 10) || 0,
                    mealsessions: mealSessionsArray,
                    branchcount: branchesArray.length,
                    branches: branchesArray,
                    items: itemsArray.length ? itemsArray : dealsbundle.items,
                    addons: addonsArray,
                    description: description || "",
                    itemtype,
                    status: status !== undefined ? status : dealsbundle.status,
                    updatedAt: new Date().toISOString()
                },
                { new: true }
            );

            return res.status(200).json({ message: "Deals & Bundles updated successfully", updatedDealsBundles });
        });
    } catch (error) {
        console.log("Error updating Deals/Bundles:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_dealsbundle = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);

        const dealsbundle = await DealsBundlesModel.findOne({ _id: req.params.dealsbundleId });
        if (!dealsbundle) return res.status(404).json({ message: "Deals & Bundles not found" });

        if (dealsbundle.imageUrl) await deleteImageFromS3(dealsbundle.imageUrl, owner.dbName, "dealsbundles");

        await DealsBundlesModel.deleteOne({ _id: req.params.dealsbundleId });

        return res.status(200).json({ message: "Deals & Bundles deleted successfully" });
    } catch (error) {
        console.log("Error deleting Deals/Bundles:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_dealsbundles, add_dealsbundles, update_dealsbundles_branches, edit_dealsbundle, update_dealsbundle, update_dealsbundles_status, delete_dealsbundle };