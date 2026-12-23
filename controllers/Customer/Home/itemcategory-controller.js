const Owner = require("../../../models/UserType/owner-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Item = require("../../../models/Owner/Menu/item-model");
const Menu = require("../../../models/Owner/Menu/menu-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { evaluateDealAvailability } = require("../../../utils/dealAvailabilityHelper");

const get_itemcategory = async (req, res) => {
    try {
        const { branchId } = req.params;
        const Branch = await Branch_Admin(req.db).findOne({ _id: branchId });
        if (!Branch) return res.status(404).json({ message: "Branch not found" });
        const owner = await Owner(req.db).findOne({ ownerid: Branch.ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model("Item", Item);
        const MenuModel = ownerDbConnection.model("Menu", Menu);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        const branchIdNum = parseInt(Branch.branchid);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchIdNum }).lean();
        const branchTimezone = branchHoursDoc?.timezone || Branch.timezone || "Australia/Sydney";

        const itemsInBranch = await ItemModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const addonsInBranch = await AddonModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const itemCategoryIds = [...new Set(itemsInBranch.map(item => item.itemcategoryid))];
        const menuIds = [...new Set(itemsInBranch.map(item => item.menuid).filter(Boolean))];

        const itemCategoriesDetails = await ItemCategoryModel.find({ itemcategoryid: { $in: itemCategoryIds }, status: true }).lean();
        const menusDetails = await MenuModel.find({ menuid: { $in: menuIds }, status: true }).lean();

        const dealsBundlesRaw = await DealsBundlesModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const dealsBundlesDetails = dealsBundlesRaw.map((bundle) => {
            const branchDetails = bundle.branches?.find((b) => b.branchid === branchIdNum) || null;
            const bundleAddons = (bundle.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
                const addonPrice = addonBranch?.price ?? addon.price;
                if (addonBranch && addonPrice !== undefined && addonPrice !== null && addonPrice !== "" && !isNaN(Number(addonPrice)) && Number(addonPrice) >= 0) {
                    acc.push({
                        addonid: addon.addonid,
                        addonname: addon.addonname,
                        price: Number(addonPrice),
                        currency: addonBranch?.currency || branchDetails?.currency || null,
                        currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                    });
                }
                return acc;
            }, []);

            const { isAvailable, availabilityBadge, sessionBadge, statusColor } = evaluateDealAvailability(bundle, branchTimezone);

            return {
                dealsbundlesid: bundle.dealsbundlesid,
                dealsbundlesname: bundle.dealsbundlesname,
                imageUrl: bundle.imageUrl,
                bundletype: bundle.bundletype,
                availability: bundle.availability,
                preparationtime: bundle.preparationtime,
                mealsessions: bundle.mealsessions,
                items: bundle.items,
                addons: bundleAddons,
                description: bundle.description,
                itemtype: bundle.itemtype,
                price: branchDetails?.price || null,
                isAvailable,
                availabilityBadge,
                sessionBadge,
                statusColor,
            };
        });

        const formattedItemCategories = await Promise.all(itemCategoriesDetails.map(async (category) => {
            const itemsInCategory = itemsInBranch.filter(item => item.itemcategoryid === category.itemcategoryid);
            const groupedMenuItems = {};

            itemsInCategory.forEach(item => {
                const branchDetails = item.branches?.find(b => b.branchid === branchIdNum);
                const itemAddons = (item.addons || []).reduce((acc, addon) => {
                    const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                    const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
                    if (addonBranch && addonBranch.price !== undefined && addonBranch.price !== null && addonBranch.price !== "" && !isNaN(Number(addonBranch.price)) && Number(addonBranch.price) >= 0) {
                        acc.push({
                            addonid: addon.addonid,
                            addonname: addon.addonname,
                            price: Number(addonBranch.price),
                            currency: addonBranch?.currency || branchDetails?.currency || null,
                            currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                        });
                    }
                    return acc;
                }, []);

                const itemData = {
                    itemid: item.itemid,
                    itemname: item.itemname,
                    imageUrl: item.imageUrl,
                    price: branchDetails?.price || null,
                    rawPrice: branchDetails?.price || null,
                    taxes: branchDetails?.taxes || [],
                    currency: branchDetails?.currency || null,
                    currencysymbol: branchDetails?.currencysymbol || null,
                    menuid: item.menuid || null,
                    itemtype: item.itemtype,
                    preparationtime: item.preparationtime,
                    description: item.description,
                    pricingMode: item.pricingMode === "weight" ? "weight" : "fixed",
                    weightUnit: ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg",
                    addons: itemAddons,
                };

                if (item.menuid) {
                    const matchedMenu = menusDetails.find(menu => menu.menuid === item.menuid);
                    if (matchedMenu) {
                        if (!groupedMenuItems[item.menuid]) {
                            groupedMenuItems[item.menuid] = {
                                menuDetails: matchedMenu,
                                itemDetails: []
                            };
                        }
                        groupedMenuItems[item.menuid].itemDetails.push(itemData);
                    }
                }
            });

            return {
                itemcategoryid: category.itemcategoryid,
                itemcategoryname: category.itemcategoryname,
                imageUrl: category.imageUrl,
                menuGroups: Object.values(groupedMenuItems),
            };
        }));

        const filteredItemCategories = formattedItemCategories.filter(
            category => category.menuGroups && category.menuGroups.length > 0
        );

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchIdNum,
            businessid: parseInt(Branch.businessid),
        }).lean();

        const rawOrderTypes = branchSetting?.ordertypes || [];
        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));

        return res.status(200).json({
            itemCategories: filteredItemCategories,
            dealsBundles: dealsBundlesDetails,
            ordertypes: rawOrderTypes,
            orderTypeDetails,
            branchTaxes: branchSetting?.taxes || [],
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            branchSetting: branchSetting || null,
            branchHours: branchHoursDoc ? {
                timezone: branchHoursDoc.timezone,
                workinghours: branchHoursDoc.workinghours || []
            } : null,
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
        });

    } catch (error) {
        console.log("Error fetching Item Category with Grouped Menu and Item Details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_itemcategory_byscanner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const branch = await BranchModel.findOne({ _id: req.params.branchId });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const MenuModel = ownerDbConnection.model("Menu", Menu);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const AddonModel = ownerDbConnection.model("Addon", Addon);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        const branchIdNum = parseInt(branch.branchid);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchIdNum }).lean();
        const branchTimezone = branchHoursDoc?.timezone || branch.timezone || "Australia/Sydney";

        const itemsInBranch = await ItemModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const addonsInBranch = await AddonModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const itemCategoryIds = [...new Set(itemsInBranch.map(item => item.itemcategoryid))];

        const menuIds = [...new Set(itemsInBranch.map(item => item.menuid).filter(Boolean))];
        const itemCategoriesDetails = await ItemCategoryModel.find({ itemcategoryid: { $in: itemCategoryIds }, status: true }).lean();
        const menusDetails = await MenuModel.find({ menuid: { $in: menuIds }, status: true }).lean();

        const dealsBundlesRaw = await DealsBundlesModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const dealsBundlesDetails = dealsBundlesRaw.map((bundle) => {
            const branchDetails = bundle.branches?.find((b) => b.branchid === branchIdNum) || null;
            const bundleAddons = (bundle.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
                const addonPrice = addonBranch?.price ?? addon.price;
                if (addonBranch && addonPrice !== undefined && addonPrice !== null && addonPrice !== "" && !isNaN(Number(addonPrice)) && Number(addonPrice) >= 0) {
                    acc.push({
                        addonid: addon.addonid,
                        addonname: addon.addonname,
                        price: Number(addonPrice),
                        currency: addonBranch?.currency || branchDetails?.currency || null,
                        currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                    });
                }
                return acc;
            }, []);

            const { isAvailable, availabilityBadge, sessionBadge, statusColor } = evaluateDealAvailability(bundle, branchTimezone);

            return {
                dealsbundlesid: bundle.dealsbundlesid,
                dealsbundlesname: bundle.dealsbundlesname,
                imageUrl: bundle.imageUrl,
                bundletype: bundle.bundletype,
                availability: bundle.availability,
                preparationtime: bundle.preparationtime,
                mealsessions: bundle.mealsessions,
                items: bundle.items,
                addons: bundleAddons,
                description: bundle.description,
                itemtype: bundle.itemtype,
                price: branchDetails?.price || null,
                isAvailable,
                availabilityBadge,
                sessionBadge,
                statusColor,
            };
        });

        const formattedItemCategories = await Promise.all(itemCategoriesDetails.map(async (category) => {
            const itemsInCategory = itemsInBranch.filter(item => item.itemcategoryid === category.itemcategoryid);
            const groupedMenuItems = {};

            itemsInCategory.forEach(item => {
                const branchDetails = item.branches?.find(b => b.branchid === branchIdNum);
                const itemAddons = (item.addons || []).reduce((acc, addon) => {
                    const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                    const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
                    if (addonBranch && addonBranch.price !== undefined && addonBranch.price !== null && addonBranch.price !== "" && !isNaN(Number(addonBranch.price)) && Number(addonBranch.price) >= 0) {
                        acc.push({
                            addonid: addon.addonid,
                            addonname: addon.addonname,
                            price: Number(addonBranch.price),
                            currency: addonBranch?.currency || branchDetails?.currency || null,
                            currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                        });
                    }
                    return acc;
                }, []);

                const itemData = {
                    itemid: item.itemid,
                    itemname: item.itemname,
                    imageUrl: item.imageUrl,
                    price: branchDetails?.price || null,
                    rawPrice: branchDetails?.price || null,
                    taxes: branchDetails?.taxes || [],
                    currency: branchDetails?.currency || null,
                    currencysymbol: branchDetails?.currencysymbol || null,
                    menuid: item.menuid || null,
                    itemtype: item.itemtype,
                    preparationtime: item.preparationtime,
                    description: item.description,
                    pricingMode: item.pricingMode === "weight" ? "weight" : "fixed",
                    weightUnit: ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg",
                    addons: itemAddons,
                };

                if (item.menuid) {
                    const matchedMenu = menusDetails.find(menu => menu.menuid === item.menuid);
                    if (matchedMenu) {
                        if (!groupedMenuItems[item.menuid]) {
                            groupedMenuItems[item.menuid] = {
                                menuDetails: matchedMenu,
                                itemDetails: []
                            };
                        }
                        groupedMenuItems[item.menuid].itemDetails.push(itemData);
                    }
                }
            });

            return {
                itemcategoryid: category.itemcategoryid,
                itemcategoryname: category.itemcategoryname,
                imageUrl: category.imageUrl,
                menuGroups: Object.values(groupedMenuItems),
            };
        }));

        const filteredItemCategories = formattedItemCategories.filter(
            category => category.menuGroups && category.menuGroups.length > 0
        );

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchIdNum,
            businessid: parseInt(branch.businessid),
        }).lean();

        const rawOrderTypes = branchSetting?.ordertypes || [];
        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));

        return res.status(200).json({
            itemCategories: filteredItemCategories,
            dealsBundles: dealsBundlesDetails,
            ordertypes: rawOrderTypes,
            orderTypeDetails,
            branchTaxes: branchSetting?.taxes || [],
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            branchSetting: branchSetting || null,
            branchHours: branchHoursDoc ? {
                timezone: branchHoursDoc.timezone,
                workinghours: branchHoursDoc.workinghours || []
            } : null,
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
        });

    } catch (error) {
        console.log("Error fetching Item Category with Grouped Menu and Item Details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_itemdetails = async (req, res) => {
    const { itemId } = req.params;
    try {
        const branchId = req.params.branchId;
        const Branch = await Branch_Admin(req.db).findOne({ _id: branchId });
        if (!Branch) return res.status(404).json({ message: 'Branch not found' });
        const owner = await Owner(req.db).findOne({ ownerid: Branch.ownerid });
        if (!owner || !owner.dbName) return res.status(404).json({ message: 'Owner or database not found' });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model('Item', Item);
        const AddonModel = ownerDbConnection.model('Addon', Addon);
        const BranchSettingModel = ownerDbConnection.model('BranchSetting', BranchSetting);
        const BranchHoursModel = ownerDbConnection.model('BranchHours', BranchHours);
        const item = await ItemModel.findOne({ itemid: itemId }).lean();
        if (!item) return res.status(404).json({ message: 'Item not found' });

        const branchIdNum = parseInt(Branch.branchid);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchIdNum,
            businessid: parseInt(Branch.businessid),
        }).lean();
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchIdNum }).lean();

        const addonsInBranch = await AddonModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const branchDetails = item.branches?.find(b => b.branchid === branchIdNum);
        const itemAddons = (item.addons || []).reduce((acc, addon) => {
            const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
            const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
            if (addonBranch && addonBranch.price !== undefined && addonBranch.price !== null && addonBranch.price !== "" && !isNaN(Number(addonBranch.price)) && Number(addonBranch.price) >= 0) {
                acc.push({
                    addonid: addon.addonid,
                    addonname: addon.addonname,
                    price: Number(addonBranch.price),
                    currency: addonBranch?.currency || branchDetails?.currency || null,
                    currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                });
            }
            return acc;
        }, []);

        const rawOrderTypes = branchSetting?.ordertypes || [];
        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));

        return res.status(200).json({
            ...item,
            price: branchDetails?.price || item.price,
            rawPrice: branchDetails?.price || item.price,
            taxes: branchDetails?.taxes || [],
            currency: branchDetails?.currency || null,
            currencysymbol: branchDetails?.currencysymbol || null,
            addons: itemAddons,
            branchTaxes: branchSetting?.taxes || [],
            orderTypeDetails,
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            branchSetting: branchSetting || null,
            branchHours: branchHoursDoc ? {
                timezone: branchHoursDoc.timezone,
                workinghours: branchHoursDoc.workinghours || []
            } : null,
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
        });
    } catch (error) {
        console.log('Error fetching item details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
};

const get_itemdetails_by_scanner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: 'Owner or database not found' });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model('Item', Item);
        const AddonModel = ownerDbConnection.model('Addon', Addon);
        const BranchSettingModel = ownerDbConnection.model('BranchSetting', BranchSetting);
        const BranchHoursModel = ownerDbConnection.model('BranchHours', BranchHours);
        const item = await ItemModel.findOne({ itemid: req.params.itemId }).lean();
        if (!item) return res.status(404).json({ message: 'Item not found' });

        const branchIdNum = parseInt(req.params.branchId);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchIdNum,
        }).lean();
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchIdNum }).lean();

        const addonsInBranch = await AddonModel.find({ 'branches.branchid': branchIdNum, status: true }).lean();
        const branchDetails = item.branches?.find(b => b.branchid === branchIdNum);
        const itemAddons = (item.addons || []).reduce((acc, addon) => {
            const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
            const addonBranch = matchedAddon?.branches?.find(b => b.branchid === branchIdNum);
            if (addonBranch && addonBranch.price !== undefined && addonBranch.price !== null && addonBranch.price !== "" && !isNaN(Number(addonBranch.price)) && Number(addonBranch.price) >= 0) {
                acc.push({
                    addonid: addon.addonid,
                    addonname: addon.addonname,
                    price: Number(addonBranch.price),
                    currency: addonBranch?.currency || branchDetails?.currency || null,
                    currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || null,
                });
            }
            return acc;
        }, []);

        const rawOrderTypes = branchSetting?.ordertypes || [];
        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));

        return res.status(200).json({
            ...item,
            price: branchDetails?.price || item.price,
            rawPrice: branchDetails?.price || item.price,
            taxes: branchDetails?.taxes || [],
            currency: branchDetails?.currency || null,
            currencysymbol: branchDetails?.currencysymbol || null,
            addons: itemAddons,
            branchTaxes: branchSetting?.taxes || [],
            orderTypeDetails,
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            branchSetting: branchSetting || null,
            branchHours: branchHoursDoc ? {
                timezone: branchHoursDoc.timezone,
                workinghours: branchHoursDoc.workinghours || []
            } : null,
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
        });
    } catch (error) {
        console.log('Error fetching item details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
};

module.exports = { get_itemcategory, get_itemdetails, get_itemcategory_byscanner, get_itemdetails_by_scanner };