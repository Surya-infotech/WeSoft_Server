const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee = require("../../../models/UserType/employee-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const { resolveEmployeeConnection } = require("../../../utils/dbConnectionResolvers");
const Item = require("../../../models/Owner/Menu/item-model");
const Menu = require("../../../models/Owner/Menu/menu-model");
const Addon = require("../../../models/Owner/Menu/addon-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const WaiterRequest = require("../../../models/Owner/ManageTable/waiter-request-model");
const moment = require("moment-timezone");
const { evaluateDealAvailability } = require("../../../utils/dealAvailabilityHelper");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const { formatBranchMenuItemPayload, resolveBranchItemByBarcode } = require("../../../utils/barcodeLookupHelper");
const { normalizeScaleBarcodeConfig } = require("../../../utils/scaleBarcodeParser");
const EmployeePermission_Owner = require("../../../models/Owner/HRMS/employeepermission-model");
const { normalizePermissionsWithGranularFlags } = require("../../../utils/hrmsPermissionHelper");

const get_employeedetails = async (req, res) => {
    try {
        const { employeeId } = req.params;
        const empDb = await resolveEmployeeConnection(req);
        if (!empDb) {
            return res.status(500).json({ message: "Employee database unavailable" });
        }
        const employee = await Employee(empDb).findOne({ _id: employeeId });
        if (!employee) {
            return res.status(404).json({ message: "Employee not found" });
        }

        const jobHistory = await JobHistory(empDb).findOne({ employeeid: employee.employeeid, status: true, availabilitystatus: "Active" });

        if (!jobHistory) {
            return res.status(404).json({ message: "Currently running job not found" });
        }

        await connectAdminDB();
        const adminDb = getAdminDBConnection() || req.app?.locals?.mainDB;
        const { getOwnerActiveModules } = require("../../../utils/subscriptionModuleHelper");
        const [owner, moduleInfo] = await Promise.all([
            Owner(adminDb).findOne({ ownerid: jobHistory.ownerid }).select("_id ownerid dbName").lean(),
            getOwnerActiveModules(adminDb, jobHistory.ownerid),
        ]);
        let employeePermissions = {};
        let giftCardsEnabled = moduleInfo?.modules?.giftcards === true;
        if (owner?.dbName) {
            try {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                const EmployeePermissionModel =
                    ownerDbConnection.models.EmployeePermission ||
                    ownerDbConnection.model("EmployeePermission", EmployeePermission_Owner);
                const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
                const [permDoc, gcActive] = await Promise.all([
                    EmployeePermissionModel.findOne({ employeeid: employee.employeeid }).lean(),
                    isGiftCardProgramActive(
                        ownerDbConnection,
                        jobHistory.businessid,
                        moduleInfo?.modules?.giftcards === true
                    ),
                ]);
                employeePermissions = normalizePermissionsWithGranularFlags(permDoc?.permissions || {});
                giftCardsEnabled = gcActive;
            } catch (permErr) {
                console.warn("[EmployeeDetails] Could not load employee permissions:", permErr?.message || permErr);
            }
        }
        const responseData = {
            ...jobHistory.toObject(),
            owner_id: owner ? owner._id.toString() : null,
            permissions: employeePermissions,
            modules: moduleInfo?.modules || {},
            couponEnabled: moduleInfo?.modules?.coupon === true,
            membershipEnabled: moduleInfo?.modules?.membership === true,
            rewardsEnabled: moduleInfo?.modules?.rewards === true,
            giftCardsEnabled,
            cashbackEnabled: moduleInfo?.modules?.cashback === true,
            hrmsEnabled: moduleInfo?.modules?.hrms === true,
        };

        return res.status(200).json(responseData);
    } catch (error) {
        console.log("Error fetching Job History:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const get_itemcategory = async (req, res) => {
    try {
        const { branchId, ownerId } = req.params;

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const branch = await BranchModel.findOne({ branchid: branchId });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();
        const pos = branchSetting?.pos === true;

        const rawOrderTypes = branchSetting?.ordertypes || branch.ordertypes || [];

        const branchCurrency = branch.currency;
        const branchCurrencySymbol = branch.currencysymbol;
        const branchDecimalSeparator = branch.decimalseparator;
        const branchThousandSeparator = branch.thousandseparator;
        const branchDecimal = branch.decimal;
        const branchCurrencyPosition = branch.currencyposition;

        const ItemModel = ownerDbConnection.model("Item", Item);
        const MenuModel = ownerDbConnection.model("Menu", Menu);
        const ItemCategoryModel = ownerDbConnection.model("ItemCategory", ItemCategory);
        const AddonModel = ownerDbConnection.model("Addon", Addon);

        const branchIdNum = Number(branch.branchid);
        const itemsInBranch = await ItemModel.find({ "branches.branchid": branchIdNum, status: true }).lean();
        const addonsInBranch = await AddonModel.find({ "branches.branchid": branchIdNum, status: true }).lean();

        const itemCategoryIds = [...new Set(itemsInBranch.map(item => item.itemcategoryid))];
        const menuIds = [...new Set(itemsInBranch.map(item => item.menuid).filter(Boolean))];

        const itemCategoriesDetails = await ItemCategoryModel.find({ itemcategoryid: { $in: itemCategoryIds }, status: true }).lean();
        const menusDetails = await MenuModel.find({ menuid: { $in: menuIds }, status: true }).lean();

        const formattedItemCategories = await Promise.all(itemCategoriesDetails.map(async (category) => {
            const itemsInCategory = itemsInBranch.filter(item => item.itemcategoryid === category.itemcategoryid);
            const groupedMenuItems = {};

            itemsInCategory.forEach(item => {
                const itemData = formatBranchMenuItemPayload({
                    item,
                    branchId: branchIdNum,
                    addonsInBranch,
                    branchCurrency,
                    branchCurrencySymbol,
                });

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

        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: Number(branch.branchid) }).lean();
        const branchTimezone = branchHoursDoc?.timezone || branch.timezone || "Australia/Sydney";

        // =========================================================================
        // TIMEZONE & BRANCH OPERATING HOURS EVALUATION (BACKEND)
        // =========================================================================
        const branchNow = moment().tz(branchTimezone);
        const branchLocalTime = branchNow.format("hh:mm A");
        const branchLocalDay = branchNow.format("dddd");
        const branchLocalDate = branchNow.format("YYYY-MM-DD");
        const currentIsoWeekday = branchNow.isoWeekday(); // 1 = Mon, 2 = Tue ... 7 = Sun

        let isBranchOpen = true;
        let branchStatusMessage = "Branch is Open";

        const todaySchedule = (branchHoursDoc?.workinghours || []).find(wh => Number(wh.dayid) === currentIsoWeekday);

        if (!todaySchedule || todaySchedule.dayoff) {
            isBranchOpen = false;
            branchStatusMessage = `Branch is closed today (${branchLocalDay})`;
        } else {
            const parseToMinutes = (t) => {
                if (!t) return null;
                let h = Number(t.openingtimeHour || t.closeingtimeHour || t.hours || 0);
                const m = Number(t.openingtimeMinute || t.closeingtimeMinute || t.minutes || 0);
                const p = (t.openingperiod || t.closeingperiod || t.period || "AM").toUpperCase();
                if (p === "PM" && h < 12) h += 12;
                if (p === "AM" && h === 12) h = 0;
                return h * 60 + m;
            };

            const currentMinutes = branchNow.hours() * 60 + branchNow.minutes();
            const openMinutes = parseToMinutes(todaySchedule.openingtime);
            const closeMinutes = parseToMinutes(todaySchedule.closingtime);

            if (openMinutes != null && closeMinutes != null) {
                if (currentMinutes < openMinutes || currentMinutes > closeMinutes) {
                    isBranchOpen = false;
                    const openStr = `${todaySchedule.openingtime?.openingtimeHour || 12}:${String(todaySchedule.openingtime?.openingtimeMinute || 0).padStart(2, '0')} ${todaySchedule.openingtime?.openingperiod || 'AM'}`;
                    const closeStr = `${todaySchedule.closingtime?.closeingtimeHour || 12}:${String(todaySchedule.closingtime?.closeingtimeMinute || 0).padStart(2, '0')} ${todaySchedule.closingtime?.closeingperiod || 'PM'}`;
                    branchStatusMessage = `Branch is closed. Hours: ${openStr} - ${closeStr}`;
                }
            }

            if (Array.isArray(todaySchedule.breaktimes)) {
                for (const bt of todaySchedule.breaktimes) {
                    const bStart = parseToMinutes(bt.breakstarttime);
                    const bEnd = parseToMinutes(bt.breakendtime);
                    if (bStart != null && bEnd != null && currentMinutes >= bStart && currentMinutes <= bEnd) {
                        isBranchOpen = false;
                        branchStatusMessage = "Branch is currently on a scheduled break";
                        break;
                    }
                }
            }
        }

        const allowedAfterHoursList = (branchSetting?.afterHoursOrdering?.allowedOrderTypes || []).map(t => String(t).toLowerCase());
        const isAfterHoursActive = Boolean(branchSetting?.afterHoursOrdering?.status);

        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => {
                const isAllowedAfterHours = isAfterHoursActive && allowedAfterHoursList.includes(String(ot.ordertypename).toLowerCase());
                return {
                    ordertypeid: ot.ordertypeid,
                    ordertypename: ot.ordertypename,
                    taxes: ot.taxes || [],
                    isAllowedAfterHours,
                    isAllowedNow: isBranchOpen || isAllowedAfterHours,
                };
            });

        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const dealsBundlesRaw = await DealsBundlesModel.find({
            "branches.branchid": branchIdNum,
            status: true,
        }).lean();

        const dealsBundles = dealsBundlesRaw.map((bundle) => {
            const branchDetailsEntry = (bundle.branches || []).find((b) => Number(b.branchid) === branchIdNum);

            const dealAddons = (bundle.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => Number(b.branchid) === branchIdNum);
                const addonPrice = addonBranch?.price ?? addon.price;

                if (addonBranch && addonPrice !== undefined && addonPrice !== null && !isNaN(Number(addonPrice))) {
                    acc.push({
                        addonid: Number(addon.addonid),
                        addonname: addon.addonname,
                        price: Number(addonPrice),
                        currency: addonBranch?.currency || branchDetailsEntry?.currency || branchCurrency,
                        currencysymbol: addonBranch?.currencysymbol || branchDetailsEntry?.currencysymbol || branchCurrencySymbol,
                    });
                }
                return acc;
            }, []);

            const resolvedBundleItems = (bundle.items || []).map((bi) => {
                const foundItem = itemsInBranch.find((it) => Number(it.itemid) === Number(bi.itemid));
                return {
                    itemid: Number(bi.itemid),
                    itemname: bi.itemname || foundItem?.itemname || "",
                    quantity: bi.quantity != null ? Number(bi.quantity) : 1,
                    qty: bi.quantity != null ? Number(bi.quantity) : 1,
                    isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited),
                };
            });

            // Evaluate deal availability in branch timezone
            const { isAvailable, availabilityBadge, sessionBadge, statusColor } = evaluateDealAvailability(bundle, branchTimezone);

            return {
                dealsbundlesid: bundle.dealsbundlesid,
                dealsbundlesname: bundle.dealsbundlesname,
                imageUrl: bundle.imageUrl,
                bundletype: bundle.bundletype || "Combo",
                availability: bundle.availability,
                preparationtime: bundle.preparationtime,
                mealsessions: bundle.mealsessions || [],
                items: resolvedBundleItems,
                bundleItems: resolvedBundleItems,
                addons: dealAddons,
                description: bundle.description || "",
                itemtype: bundle.itemtype || "Veg",
                price: Number(branchDetailsEntry?.price || 0),
                rawPrice: Number(branchDetailsEntry?.price || 0),
                taxes: branchDetailsEntry?.taxes || [],
                status: bundle.status !== false,
                isAvailable,
                availabilityBadge,
                sessionBadge,
                statusColor,
            };
        });

        const { getOwnerActiveModules, resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
        const resolvedAdminDb = await resolveAdminConnection(req);
        const { modules } = await getOwnerActiveModules(resolvedAdminDb, owner.ownerid);
        const giftCardsEnabled = await isGiftCardProgramActive(
            ownerDbConnection,
            branch.businessid,
            modules?.giftcards === true
        );

        return res.status(200).json({
            formattedItemCategories: filteredItemCategories,
            dealsBundles,
            branchStatus: {
                isOpen: isBranchOpen,
                message: branchStatusMessage,
                branchLocalTime,
                branchLocalDay,
                branchLocalDate,
                timezone: branchTimezone,
                isAfterHours: isAfterHoursActive,
                allowedOrderTypes: branchSetting?.afterHoursOrdering?.allowedOrderTypes || [],
            },
            branchTaxes: branchSetting?.taxes || branch.taxes || [],
            pos,
            orderTypeDetails,
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
            currency: branchCurrency,
            currencysymbol: branchCurrencySymbol,
            decimalseparator: branchDecimalSeparator,
            thousandseparator: branchThousandSeparator,
            decimal: branchDecimal,
            currencyposition: branchCurrencyPosition,
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            scaleBarcodeConfig: normalizeScaleBarcodeConfig(branchSetting?.scaleBarcodeConfig),
            branchSetting: branchSetting || null,
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            rewardsEnabled: modules?.rewards === true,
            giftCardsEnabled,
            cashbackEnabled: modules?.cashback === true,
            hrmsEnabled: modules?.hrms === true,
        });

    } catch (error) {
        console.log("Error fetching Item Category with Grouped Menu and Item Details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_itemdetails = async (req, res) => {
    try {
        const itemId = req.params.itemId;
        const ownerId = req.params.ownerId;
        const branchId = req.params.branchId || req.query.branchId;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ItemModel = ownerDbConnection.model('Item', Item);
        const item = await ItemModel.findOne({ itemid: itemId }).lean();
        if (!item) return res.status(404).json({ message: 'Item not found' });

        if (branchId) {
            const branchIdNum = Number(branchId);
            const AddonModel = ownerDbConnection.model("Addon", Addon);
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

            const branch = await BranchModel.findOne({ branchid: branchIdNum }).lean();
            const branchSetting = await BranchSettingModel.findOne({
                branchid: branchIdNum,
            }).lean();

            const rawOrderTypes = branchSetting?.ordertypes || branch?.ordertypes || [];
            const orderTypeDetails = rawOrderTypes
                .filter((ot) => ot.isEnabled === true)
                .map((ot) => ({
                    ordertypeid: ot.ordertypeid,
                    ordertypename: ot.ordertypename,
                    taxes: ot.taxes || [],
                }));

            const branchCurrency = branch?.currency || null;
            const branchCurrencySymbol = branch?.currencysymbol || null;

            const branchDetails = item.branches?.find(b => Number(b.branchid) === branchIdNum);
            const addonsInBranch = await AddonModel.find({ "branches.branchid": branchIdNum, status: true }).lean();

            const itemAddons = (item.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => Number(b.branchid) === branchIdNum);
                if (addonBranch && addonBranch.price !== undefined && addonBranch.price !== null && addonBranch.price !== "" && !isNaN(Number(addonBranch.price))) {
                    acc.push({
                        addonid: addon.addonid,
                        addonname: addon.addonname,
                        price: Number(addonBranch.price),
                        currency: addonBranch?.currency || branchCurrency,
                        currencysymbol: addonBranch?.currencysymbol || branchCurrencySymbol,
                    });
                }
                return acc;
            }, []);

            return res.status(200).json({
                ...item,
                price: branchDetails?.price || null,
                taxes: branchDetails?.taxes || [],
                currency: branchDetails?.currency || branchCurrency,
                currencysymbol: branchDetails?.currencysymbol || branchCurrencySymbol,
                addons: itemAddons,
                branchTaxes: branchSetting?.taxes || branch?.taxes || [],
                orderTypeDetails,
                taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
                itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
                itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
                orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
                inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            });
        }

        return res.status(200).json(item);
    } catch (error) {
        console.log('Error fetching item details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
};

const get_waiter_requests = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WaiterRequestModel = ownerDbConnection.model("WaiterRequest", WaiterRequest);

        const oneDayAgoDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const oneDayAgoIso = oneDayAgoDate.toISOString();
        const requests = await WaiterRequestModel.find({
            branchid: Number(branchId),
            $or: [
                { createdAt: { $gte: oneDayAgoIso } },
                { createdAt: { $gte: oneDayAgoDate } },
            ],
        })
            .sort({ createdAt: -1 })
            .limit(50)
            .lean();

        return res.status(200).json(requests);
    } catch (error) {
        console.log("Error fetching waiter requests:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const acknowledge_waiter_request = async (req, res) => {
    try {
        const { ownerId, requestId } = req.params;
        const { employeeId, employeeName } = req.body;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const WaiterRequestModel = ownerDbConnection.model("WaiterRequest", WaiterRequest);

        const nowIso = new Date().toISOString();
        const updated = await WaiterRequestModel.findByIdAndUpdate(
            requestId,
            {
                $set: {
                    status: "ATTENDED",
                    attendedBy: {
                        employeeId: employeeId ? Number(employeeId) : null,
                        name: employeeName || "Staff Member",
                        attendedAt: nowIso,
                    },
                    updatedAt: nowIso,
                },
            },
            { new: true }
        );

        if (!updated) return res.status(404).json({ message: "Request not found" });

        return res.status(200).json({ success: true, message: "Request acknowledged", data: updated });
    } catch (error) {
        console.log("Error acknowledging waiter request:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const lookup_barcode = async (req, res) => {
    try {
        const { ownerId, branchId, code } = req.params;
        const owner = await findOwnerSafely(Owner(req.db), ownerId);
        if (!owner) return res.status(404).json({ found: false, message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ found: false, message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branch = await findBranchSafely(BranchModel, branchId);
        if (!branch) return res.status(404).json({ found: false, message: "Branch not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();

        const result = await resolveBranchItemByBarcode({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branch,
            branchSetting,
            code,
        });

        return res.status(result.statusCode || (result.found ? 200 : 404)).json(result);
    } catch (error) {
        console.error("Error in Employee lookup_barcode:", error);
        return res.status(500).json({ found: false, message: "Server error" });
    }
};

module.exports = {
    get_employeedetails,
    get_itemcategory,
    get_itemdetails,
    get_waiter_requests,
    acknowledge_waiter_request,
    lookup_barcode,
};