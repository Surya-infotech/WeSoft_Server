const mongoose = require("mongoose");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const WebsiteSetting = require("../../../models/Owner/Main/websitesetting-model");
const Item = require("../../../models/Owner/Menu/item-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const Menu = require("../../../models/Owner/Menu/menu-model");
const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { evaluateDealAvailability } = require("../../../utils/dealAvailabilityHelper");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

/**
 * Format an item document using the exact variable names defined in Item model.
 */
const formatItem = (item, branchIdNum, matchedMenu = null, matchedCategory = null, addonsMap = new Map()) => {
    const branchDetails = (item.branches || []).find((b) => Number(b.branchid) === branchIdNum) || null;
    const price = branchDetails?.price !== undefined && branchDetails?.price !== null ? Number(branchDetails.price) : 0;
    const taxes = Array.isArray(branchDetails?.taxes) ? branchDetails.taxes : (Array.isArray(item.taxes) ? item.taxes : []);

    const menuname = matchedMenu?.menuname || item.menuname || "";
    const itemcategoryname = matchedCategory?.itemcategoryname || item.itemcategoryname || "";

    return {
        itemid: item.itemid,
        itemname: item.itemname || "",
        description: item.description || "",
        price: price,
        rawPrice: price,
        taxes: taxes,
        imageUrl: item.imageUrl || "",
        itemtype: item.itemtype || "Veg",
        preparationtime: item.preparationtime || 0,
        pricingMode: item.pricingMode === "weight" ? "weight" : "fixed",
        weightUnit: ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg",
        menuid: item.menuid || (matchedMenu?.menuid ?? null),
        menuname: menuname,
        itemcategoryid: item.itemcategoryid || (matchedCategory?.itemcategoryid ?? null),
        itemcategoryname: itemcategoryname,
        addons: (item.addons || []).map((a) => {
            const matchedAddon = addonsMap.get(Number(a.addonid));
            return {
                addonid: a.addonid,
                addonname: matchedAddon?.addonname || a.addonname || "",
                price: matchedAddon?.price !== undefined ? matchedAddon.price : (Number(a.price) || 0),
            };
        }),
        status: item.status !== false,
    };
};

/**
 * Format a deal/bundle document using the exact variable names defined in DealsBundles model.
 */
const formatDeal = (bundle, branchIdNum, addonsMap = new Map(), branchTimezone = "Australia/Sydney") => {
    const branchDetails = (bundle.branches || []).find((b) => Number(b.branchid) === branchIdNum) || null;
    const price = branchDetails?.price !== undefined && branchDetails?.price !== null ? Number(bundle.price ?? branchDetails.price) : 0;
    const taxes = Array.isArray(branchDetails?.taxes) ? branchDetails.taxes : (Array.isArray(bundle.taxes) ? bundle.taxes : []);

    const { isAvailable, availabilityBadge, sessionBadge, statusColor } = evaluateDealAvailability(bundle, branchTimezone);

    return {
        dealsbundlesid: bundle.dealsbundlesid,
        dealsbundlesname: bundle.dealsbundlesname || "",
        description: bundle.description || "",
        price: price,
        rawPrice: price,
        taxes: taxes,
        imageUrl: bundle.imageUrl || "",
        itemtype: bundle.itemtype || "Veg",
        preparationtime: bundle.preparationtime || 0,
        bundletype: bundle.bundletype || "",
        availability: bundle.availability || null,
        mealsessions: bundle.mealsessions || [],
        items: Array.isArray(bundle.items) ? bundle.items : [],
        addons: (bundle.addons || []).map((a) => {
            const matchedAddon = addonsMap.get(Number(a.addonid));
            return {
                addonid: a.addonid,
                addonname: matchedAddon?.addonname || a.addonname || "",
                price: matchedAddon?.price !== undefined ? matchedAddon.price : (Number(a.price) || 0),
            };
        }),
        status: bundle.status !== false,
        isAvailable,
        availabilityBadge,
        sessionBadge,
        statusColor,
    };
};

const get_website_showcases = async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        const branchParam = req.params.branchId;
        const ownerParam = req.query.ownerId || req.query.ownerid || req.headers["x-ownerid"] || null;
        const numericBranchParam = req.query.branchId || req.query.branchid || null;

        let business = null;
        let branchDoc = null;
        let ownerFromFallback = null;

        if (subdomainHeader) {
            const subdomain = String(subdomainHeader).trim().toLowerCase();
            business = await Business_Admin(req.db).findOne({ subdomain }).lean();
            if (!business) {
                return res.status(404).json({
                    success: false,
                    message: "Business not found for this subdomain",
                    showcases: []
                });
            }
            if (branchParam) {
                const branchQuery = mongoose.Types.ObjectId.isValid(branchParam)
                    ? { _id: branchParam, businessid: business.businessid }
                    : { branchid: Number(branchParam), businessid: business.businessid };
                branchDoc = await Branch_Admin(req.db).findOne(branchQuery).lean();
            }
        } else if (branchParam) {
            const ownerFilter = {};
            if (ownerParam && !isNaN(Number(ownerParam))) {
                ownerFilter.ownerid = Number(ownerParam);
            }
            const branchQuery = mongoose.Types.ObjectId.isValid(branchParam)
                ? { _id: branchParam }
                : { branchid: Number(branchParam), ...ownerFilter };
            branchDoc = await Branch_Admin(req.db).findOne(branchQuery).lean();

            // Fallback for QR-scanner sessions where branchParam is the Owner-DB branch _id
            if (!branchDoc && (ownerParam || (numericBranchParam && !isNaN(Number(numericBranchParam))))) {
                if (ownerParam) {
                    const ownerQuery = mongoose.Types.ObjectId.isValid(ownerParam)
                        ? { _id: ownerParam }
                        : { ownerid: Number(ownerParam) };
                    ownerFromFallback = await Owner(req.db).findOne(ownerQuery).lean();
                }

                if (ownerFromFallback?.dbName) {
                    const fallbackConn = await getDatabaseConnection(ownerFromFallback.dbName);
                    const OwnerBranchModel = fallbackConn.models.Branches || fallbackConn.model("Branches", Branch);
                    const ownerBranchQuery = mongoose.Types.ObjectId.isValid(branchParam)
                        ? { _id: branchParam }
                        : { branchid: Number(branchParam) };
                    const ownerBranch = await OwnerBranchModel.findOne(ownerBranchQuery).lean();

                    if (ownerBranch) {
                        branchDoc = await Branch_Admin(req.db).findOne({
                            ownerid: ownerFromFallback.ownerid,
                            branchid: Number(ownerBranch.branchid),
                        }).lean() || ownerBranch;
                    }
                }

                if (!branchDoc && numericBranchParam && !isNaN(Number(numericBranchParam))) {
                    branchDoc = await Branch_Admin(req.db).findOne({
                        branchid: Number(numericBranchParam),
                        ...ownerFilter,
                    }).lean();
                }
            }

            if (branchDoc) {
                const resolvedOwnerId = branchDoc.ownerid ?? ownerFromFallback?.ownerid;
                business = await Business_Admin(req.db).findOne({
                    businessid: branchDoc.businessid,
                    ...(resolvedOwnerId != null ? { ownerid: resolvedOwnerId } : {}),
                }).lean();
            }
        } else {
            return res.status(400).json({
                success: false,
                message: "Subdomain (x-subdomain header) or branchId is required",
                showcases: []
            });
        }

        if (!business) {
            return res.status(404).json({
                success: false,
                message: "Business not found",
                showcases: []
            });
        }

        if (branchParam && !branchDoc) {
            return res.status(404).json({
                success: false,
                message: "Branch not found for this business",
                showcases: []
            });
        }

        const branchIdNum = branchDoc ? Number(branchDoc.branchid) : null;

        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid }).lean();
        if (!owner || !owner.dbName) {
            return res.status(404).json({
                success: false,
                message: "Owner database not found",
                showcases: []
            });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WebsiteSettingModel = ownerDbConnection.models.WebsiteSetting || ownerDbConnection.model("WebsiteSetting", WebsiteSetting);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);
        const DealsBundlesModel = ownerDbConnection.models.DealsBundles || ownerDbConnection.model("DealsBundles", DealsBundles);
        const MenuModel = ownerDbConnection.models.Menu || ownerDbConnection.model("Menu", Menu);
        const ItemCategoryModel = ownerDbConnection.models.ItemCategory || ownerDbConnection.model("ItemCategory", ItemCategory);
        const AddonModel = ownerDbConnection.models.Addon || ownerDbConnection.model("Addon", Addon);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

        const branchHoursDoc = branchIdNum ? await BranchHoursModel.findOne({ branchid: branchIdNum }).lean() : null;
        const branchTimezone = branchHoursDoc?.timezone || branchDoc?.timezone || "Australia/Sydney";

        // Query websitesetting table by businessid to get showcase details
        const setting = await WebsiteSettingModel.findOne({ businessid: business.businessid }).lean();

        const rawShowcases = (setting && Array.isArray(setting.showcases)) ? setting.showcases : [];
        const activeShowcases = rawShowcases
            .filter((s) => s.status !== false)
            .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

        if (activeShowcases.length === 0) {
            return res.status(200).json({
                success: true,
                showcases: []
            });
        }

        // Preload active menus, categories, branch addons, and items in this branch from owner database
        const [allMenus, allCategories, allAddons, itemsInBranch] = await Promise.all([
            MenuModel.find({ status: true }).lean(),
            ItemCategoryModel.find({ status: true }).lean(),
            AddonModel.find({ "branches.branchid": branchIdNum, status: true }).lean(),
            ItemModel.find(
                {
                    $or: [
                        { "branches.branchid": branchIdNum }
                    ],
                    status: true
                },
                { menuid: 1, itemcategoryid: 1 }
            ).lean()
        ]);
        const menusMap = new Map(allMenus.map((m) => [Number(m.menuid), m]));
        const categoriesMap = new Map(allCategories.map((c) => [Number(c.itemcategoryid), c]));
        const addonsMap = new Map();
        allAddons.forEach((a) => {
            const branchInfo = (a.branches || []).find((b) => Number(b.branchid) === branchIdNum);
            const addonPrice = branchInfo?.price !== undefined && branchInfo?.price !== null ? Number(branchInfo.price) : 0;
            addonsMap.set(Number(a.addonid), {
                addonid: a.addonid,
                addonname: a.addonname || "",
                price: addonPrice
            });
        });

        // Collect all menu and category IDs that actually have active items assigned in this branch
        const branchMenuIdsSet = new Set(
            itemsInBranch
                .map((item) => (item.menuid !== undefined && item.menuid !== null && item.menuid !== "" ? Number(item.menuid) : null))
                .filter((n) => n !== null && !isNaN(n))
        );
        const branchCategoryIdsSet = new Set(
            itemsInBranch
                .map((item) => (item.itemcategoryid !== undefined && item.itemcategoryid !== null && item.itemcategoryid !== "" ? Number(item.itemcategoryid) : null))
                .filter((n) => n !== null && !isNaN(n))
        );

        const resolvedShowcases = await Promise.all(
            activeShowcases.map(async (showcase) => {
                if (showcase.type === "item") {
                    const itemIds = Array.isArray(showcase.itemIds) ? showcase.itemIds.map(Number).filter((n) => !isNaN(n)) : [];
                    let itemDetails = [];

                    if (itemIds.length > 0) {
                        const query = {
                            itemid: { $in: [...itemIds, ...itemIds.map(String)] },
                            status: true,
                            "branches.branchid": branchIdNum
                        };
                        const rawItems = await ItemModel.find(query).lean();

                        // Maintain user-specified order of itemIds
                        const itemsMap = new Map();
                        rawItems.forEach((it) => itemsMap.set(Number(it.itemid), it));
                        const orderedRawItems = itemIds.map((id) => itemsMap.get(id)).filter(Boolean);
                        const finalRawItems = orderedRawItems.length > 0 ? orderedRawItems : rawItems;

                        itemDetails = finalRawItems.map((it) => {
                            const matchedMenu = menusMap.get(Number(it.menuid)) || null;
                            const matchedCategory = categoriesMap.get(Number(it.itemcategoryid)) || null;
                            return formatItem(it, branchIdNum, matchedMenu, matchedCategory, addonsMap);
                        });
                    }

                    return {
                        _id: showcase._id || null,
                        title: showcase.title || "",
                        subtitle: showcase.subtitle || "",
                        tag: showcase.tag || "",
                        tagColor: showcase.tagColor || "",
                        type: "item",
                        itemIds: Array.isArray(showcase.itemIds) ? showcase.itemIds : [],
                        order: Number(showcase.order) || 0,
                        status: showcase.status !== false,
                        itemDetails
                    };
                } else if (showcase.type === "combo") {
                    // Check combo deals that branchid is available in deals/bundles details (branches.branchid)
                    const comboIds = Array.isArray(showcase.comboIds) ? showcase.comboIds.map(Number).filter((n) => !isNaN(n)) : [];

                    const query = {
                        bundletype: /^combo$/i,
                        status: true,
                        "branches.branchid": branchIdNum
                    };
                    if (comboIds.length > 0) {
                        query.dealsbundlesid = { $in: [...comboIds, ...comboIds.map(String)] };
                    }
                    const rawDeals = await DealsBundlesModel.find(query).limit(20).lean();

                    let finalRawDeals = rawDeals;
                    if (comboIds.length > 0) {
                        const dealsMap = new Map();
                        rawDeals.forEach((d) => dealsMap.set(Number(d.dealsbundlesid), d));
                        const orderedDeals = comboIds.map((id) => dealsMap.get(id)).filter(Boolean);
                        if (orderedDeals.length > 0) finalRawDeals = orderedDeals;
                    }

                    const comboDetails = finalRawDeals.map((d) => formatDeal(d, branchIdNum, addonsMap, branchTimezone));

                    return {
                        _id: showcase._id || null,
                        title: showcase.title || "",
                        subtitle: showcase.subtitle || "",
                        tag: showcase.tag || "",
                        tagColor: showcase.tagColor || "",
                        type: "combo",
                        comboIds: Array.isArray(showcase.comboIds) ? showcase.comboIds : [],
                        order: Number(showcase.order) || 0,
                        status: showcase.status !== false,
                        comboDetails
                    };
                } else if (showcase.type === "unlimited") {
                    // Check unlimited deals that branchid is available in deals/bundles details (branches.branchid)
                    const unlimitedIds = Array.isArray(showcase.unlimitedIds) ? showcase.unlimitedIds.map(Number).filter((n) => !isNaN(n)) : [];

                    const query = {
                        bundletype: /^unlimited$/i,
                        status: true,
                        "branches.branchid": branchIdNum
                    };
                    if (unlimitedIds.length > 0) {
                        query.dealsbundlesid = { $in: [...unlimitedIds, ...unlimitedIds.map(String)] };
                    }
                    const rawDeals = await DealsBundlesModel.find(query).limit(20).lean();

                    let finalRawDeals = rawDeals;
                    if (unlimitedIds.length > 0) {
                        const dealsMap = new Map();
                        rawDeals.forEach((d) => dealsMap.set(Number(d.dealsbundlesid), d));
                        const orderedDeals = unlimitedIds.map((id) => dealsMap.get(id)).filter(Boolean);
                        if (orderedDeals.length > 0) finalRawDeals = orderedDeals;
                    }

                    const unlimitedDetails = finalRawDeals.map((d) => formatDeal(d, branchIdNum, addonsMap, branchTimezone));

                    return {
                        _id: showcase._id || null,
                        title: showcase.title || "",
                        subtitle: showcase.subtitle || "",
                        tag: showcase.tag || "",
                        tagColor: showcase.tagColor || "",
                        type: "unlimited",
                        unlimitedIds: Array.isArray(showcase.unlimitedIds) ? showcase.unlimitedIds : [],
                        order: Number(showcase.order) || 0,
                        status: showcase.status !== false,
                        unlimitedDetails
                    };
                } else if (showcase.type === "menu") {
                    // Pass details of the menus that are added in menuIds AND have active items in the selected branch
                    const targetMenuIds = Array.isArray(showcase.menuIds) && showcase.menuIds.length > 0
                        ? showcase.menuIds.map(Number).filter((n) => !isNaN(n))
                        : (showcase.menuId !== null && showcase.menuId !== undefined && showcase.menuId !== "" ? [Number(showcase.menuId)] : []);

                    const validMenuIds = targetMenuIds.filter((id) => branchMenuIdsSet.has(Number(id)));

                    const menuDetails = validMenuIds.map((id) => {
                        const m = menusMap.get(Number(id));
                        if (!m) return null;
                        return {
                            menuid: m.menuid,
                            menuname: m.menuname || "",
                            imageUrl: m.imageUrl || "",
                            status: m.status !== false
                        };
                    }).filter(Boolean);

                    return {
                        _id: showcase._id || null,
                        title: showcase.title || "",
                        subtitle: showcase.subtitle || "",
                        tag: showcase.tag || "",
                        tagColor: showcase.tagColor || "",
                        type: "menu",
                        menuIds: validMenuIds,
                        order: Number(showcase.order) || 0,
                        status: showcase.status !== false,
                        menuDetails
                    };
                } else if (showcase.type === "category") {
                    // Pass details of the categories that are added in categoryIds AND have active items in the selected branch
                    const targetCategoryIds = Array.isArray(showcase.categoryIds) && showcase.categoryIds.length > 0
                        ? showcase.categoryIds.map(Number).filter((n) => !isNaN(n))
                        : (showcase.categoryId !== null && showcase.categoryId !== undefined && showcase.categoryId !== "" ? [Number(showcase.categoryId)] : []);

                    const validCategoryIds = targetCategoryIds.filter((id) => branchCategoryIdsSet.has(Number(id)));

                    const categoryDetails = validCategoryIds.map((id) => {
                        const c = categoriesMap.get(Number(id));
                        if (!c) return null;
                        return {
                            itemcategoryid: c.itemcategoryid,
                            itemcategoryname: c.itemcategoryname || "",
                            imageUrl: c.imageUrl || "",
                            status: c.status !== false
                        };
                    }).filter(Boolean);

                    return {
                        _id: showcase._id || null,
                        title: showcase.title || "",
                        subtitle: showcase.subtitle || "",
                        tag: showcase.tag || "",
                        tagColor: showcase.tagColor || "",
                        type: "category",
                        categoryIds: validCategoryIds,
                        order: Number(showcase.order) || 0,
                        status: showcase.status !== false,
                        categoryDetails
                    };
                }

                // Fallback for any other type
                return {
                    _id: showcase._id || null,
                    title: showcase.title || "",
                    subtitle: showcase.subtitle || "",
                    tag: showcase.tag || "",
                    tagColor: showcase.tagColor || "",
                    type: showcase.type || "item",
                    order: Number(showcase.order) || 0,
                    status: showcase.status !== false,
                    itemDetails: []
                };
            })
        );

        // Filter out any showcases that ended up with 0 details for their type
        const getShowcaseList = (s) => {
            if (s.type === "item") return s.itemDetails;
            if (s.type === "combo") return s.comboDetails;
            if (s.type === "unlimited") return s.unlimitedDetails;
            if (s.type === "menu") return s.menuDetails;
            if (s.type === "category") return s.categoryDetails;
            return s.itemDetails || [];
        };

        const populatedShowcases = resolvedShowcases.filter((s) => {
            const list = getShowcaseList(s);
            return Array.isArray(list) && list.length > 0;
        });

        return res.status(200).json({
            success: true,
            showcases: populatedShowcases
        });
    } catch (error) {
        console.error("Error in get_website_showcases:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching website showcases"),
            showcases: []
        });
    }
};

module.exports = {
    get_website_showcases
};