const mongoose = require("mongoose");
const Order = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Business = require("../../../models/Owner/Main/business-model");
const ItemCategory = require("../../../models/Owner/Menu/itemcategory-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
const { parseFiscalBoundaryUtc } = require("../../../utils/parseFiscalBoundaryUtc");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Item = require("../../../models/Owner/Menu/item-model");
const Menu = require("../../../models/Owner/Menu/menu-model");
const Customer = require("../../../models/UserType/customer-model");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const Addon = require("../../../models/Owner/Menu/addon-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const moment = require("moment-timezone");
const { deductInventoryForKotItems } = require("../Inventory/inventory-deduction-helper");
const { calculateOrderBilling } = require("../../../utils/orderBillingRecalculator");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");
const { validateUnlimitedDealOrder } = require("../../../utils/dealValidation");
const { evaluateBranchOperatingHours } = require("../../../utils/branchOperatingHoursHelper");
const { buildStationKotDetails } = require("../../../utils/kotStationRouterHelper");
const { formatBranchMenuItemPayload } = require("../../../utils/barcodeLookupHelper");
const { normalizeScaleBarcodeConfig } = require("../../../utils/scaleBarcodeParser");
const { resolveAuthoritativeOrderPricing } = require("../../../utils/catalogPriceResolver");
const { attachUpcomingWarningsToTables } = require("../../../utils/reservationSlotHelper");
const {
    validateTablesForOrder,
    linkOrderToSeatedReservations,
} = require("../../../utils/reservationAssignmentHelper");
const {
    applySeatedReservationDepositToOrder,
    settleReservationDepositOnOrderPaid,
} = require("../../../utils/reservationDepositHelper");
const {
    notifyCustomerOnPosOrderCreated,
    notifyBranchStaffOnOpenKot,
} = require("../../../utils/fcmNotificationService");
const {
    parseOptionalEmployeeId,
    computeOrderTotalDiscount,
    buildSettlementAttributionFields,
} = require("../../../utils/orderAttributionHelper");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const { buildPhoneLookupQuery } = require("../../../utils/rewardHelpers");

/**
 * Resolves the admin database connection without requiring user session or login.
 */
const resolveAdminDb = async (req) => resolveAdminConnection(req);

/**
 * Safely resolves a branch by MongoDB ObjectId _id or numeric branchid without CastError.
 */
const resolveBranchDoc = async (BranchModel, branchId) => {
    if (!branchId) return null;
    const strId = String(branchId).trim();
    if (/^[0-9a-fA-F]{24}$/.test(strId)) {
        const doc = await BranchModel.findOne({ _id: strId });
        if (doc) return doc;
    }
    if (!isNaN(strId) && !isNaN(parseFloat(strId))) {
        const doc = await BranchModel.findOne({ branchid: Number(strId) });
        if (doc) return doc;
    }
    return null;
};

/**
 * Public POS Item Category and Menu details — No login required.
 */
const public_get_itemcategory = async (req, res) => {
    try {
        const { branchId, ownerId } = req.params;

        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const branch = await resolveBranchDoc(BranchModel, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });
        if (branch.status !== true && branch.status !== "true") {
            return res.status(403).json({
                message: "Branch is inactive",
                branchInactive: true,
                branchname: branch.branchname || ""
            });
        }

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        }).lean();
        const pos = branchSetting?.pos === true;

        const BusinessModel = ownerDbConnection.model("Business", Business);
        let business = null;
        if (branch.businessid) {
            business = await BusinessModel.findOne({ businessid: branch.businessid }).lean();
        }

        const rawOrderTypes = branchSetting?.ordertypes || branch.ordertypes || [];
        const orderTypeDetails = rawOrderTypes
            .filter((ot) => ot.isEnabled === true)
            .map((ot) => ({
                ordertypeid: ot.ordertypeid,
                ordertypename: ot.ordertypename,
                taxes: ot.taxes || [],
            }));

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
                    includeSpecialInstructions: true,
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

        // =========================================================================
        // TIMEZONE & BRANCH OPERATING HOURS EVALUATION (BACKEND)
        // =========================================================================
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: Number(branch.branchid) }).lean();
        const branchTimezone = branchHoursDoc?.timezone || branch.timezone || "Australia/Sydney";

        const branchNow = moment().tz(branchTimezone);
        const branchLocalTime = branchNow.format("hh:mm A");
        const branchLocalDay = branchNow.format("dddd");
        const branchLocalDate = branchNow.format("YYYY-MM-DD");
        const currentIsoWeekday = branchNow.isoWeekday(); // 1 = Mon, 2 = Tue ... 7 = Sun
        const currentSundayIndex = branchNow.day();        // 0 = Sun, 1 = Mon ... 6 = Sat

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

        // =========================================================================
        // DEAL / BUNDLE TYPE, AVAILABILITY & SESSION EVALUATION (BACKEND)
        // =========================================================================
        const currentHourDec = branchNow.hours() + branchNow.minutes() / 60;
        let currentSessionName = null;
        if (currentHourDec >= 6.0 && currentHourDec < 11.5) currentSessionName = "Breakfast";
        else if (currentHourDec >= 11.5 && currentHourDec < 16.5) currentSessionName = "Lunch";
        else if (currentHourDec >= 16.5 && currentHourDec <= 23.5) currentSessionName = "Dinner";

        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const rawDeals = await DealsBundlesModel.find({
            "branches.branchid": Number(branch.branchid),
            status: true
        }).lean();

        const dealsBundles = rawDeals.map((bundle) => {
            const branchDetailsEntry = (bundle.branches || []).find((b) => Number(b.branchid) === Number(branch.branchid));

            // Resolve deal-specific addons with branch price
            const dealAddons = (bundle.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => Number(b.branchid) === Number(branch.branchid));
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

            // Evaluate deal availability in branch timezone
            let isAvailable = true;
            let availabilityBadge = "Available";
            let statusColor = "success";

            const avail = bundle.availability || { availabilityType: "Always" };

            if (avail.availabilityType === "Weekly") {
                const allowedDays = avail.availableDays || [];
                const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
                if (!allowedDays.includes(currentSundayIndex)) {
                    isAvailable = false;
                    availabilityBadge = `Only on ${allowedDays.map(d => dayLabels[d]).join(", ")}`;
                    statusColor = "warning";
                } else {
                    availabilityBadge = "Available Today";
                    statusColor = "success";
                }
            } else if (avail.availabilityType === "Custom Date") {
                const startYMD = avail.startDate ? moment(avail.startDate).tz(branchTimezone).format("YYYY-MM-DD") : null;
                const endYMD = avail.endDate ? moment(avail.endDate).tz(branchTimezone).format("YYYY-MM-DD") : null;

                if (startYMD && branchLocalDate < startYMD) {
                    isAvailable = false;
                    availabilityBadge = `Starts ${moment(avail.startDate).tz(branchTimezone).format("DD MMM")}`;
                    statusColor = "info";
                } else if (endYMD && branchLocalDate > endYMD) {
                    isAvailable = false;
                    availabilityBadge = "Expired";
                    statusColor = "danger";
                } else {
                    availabilityBadge = "Limited Offer";
                    statusColor = "success";
                }
            }

            // Evaluate Bundle Type & Meal Sessions (for "Unlimited")
            let sessionBadge = "";
            if (bundle.bundletype === "Unlimited" && Array.isArray(bundle.mealsessions) && bundle.mealsessions.length > 0) {
                const isSessionActive = currentSessionName && bundle.mealsessions.includes(currentSessionName);
                if (!isSessionActive) {
                    isAvailable = false;
                    sessionBadge = `Valid for: ${bundle.mealsessions.join(", ")}`;
                    if (statusColor !== "danger") statusColor = "warning";
                } else {
                    sessionBadge = `${currentSessionName} Active`;
                }
            }

            return {
                dealsbundlesid: bundle.dealsbundlesid,
                dealsbundlesname: bundle.dealsbundlesname,
                imageUrl: bundle.imageUrl,
                itemtype: bundle.itemtype || "Veg",
                bundletype: bundle.bundletype || "Combo",
                mealsessions: bundle.mealsessions || [],
                items: bundle.items || [],
                addons: dealAddons,
                price: Number(branchDetailsEntry?.price || 0),
                taxes: branchDetailsEntry?.taxes || [],
                isAvailable,
                availabilityBadge,
                sessionBadge,
                statusColor,
            };
        });

        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const rawBranchTables = await TableModel.find({ branchid: branch.branchid, status: true }).sort({ tableno: 1 });
        const { tables: branchTables, reservationSettings: branchReservationSettings } =
            await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: branch.branchid,
                tables: rawBranchTables,
                includeCustomerDetails: false,
            });

        const { getOwnerActiveModules } = require("../../../utils/subscriptionModuleHelper");
        const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
        const { modules } = await getOwnerActiveModules(adminDb, owner.ownerid);
        const giftCardsEnabled = await isGiftCardProgramActive(
            ownerDbConnection,
            branch.businessid,
            modules?.giftcards === true
        );

        return res.status(200).json({
            formattedItemCategories: filteredItemCategories,
            dealsBundles,
            tables: branchTables || [],
            reservationSettings: branchReservationSettings,
            branchStatus: {
                isOpen: isBranchOpen,
                message: branchStatusMessage,
                branchLocalTime,
                branchLocalDay,
                branchLocalDate,
                timezone: branchTimezone,
                currentMealSession: currentSessionName,
            },
            branchTaxes: branchSetting?.taxes || branch.taxes || [],
            pos,
            orderTypeDetails,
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
            branchDetails: branch || null,
            branch_id: branch._id,
            branchid: branch.branchid,
            branchname: branch?.branchname || "",
            businessname: branch?.businessname || "",
            imageUrl: branch?.imageUrl || "",
            businessimageUrl: business?.imageUrl || branch?.imageUrl || "",
            address: branch?.address || "",
            phone: branch?.phone || "",
            cityname: branch?.cityname || "",
            statename: branch?.statename || "",
            countryname: branch?.countryname || "",
            postalcode: branch?.postalcode || "",
            businessid: branch?.businessid,
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            giftCardsEnabled,
        });
    } catch (error) {
        console.log("Error fetching Item Category with Grouped Menu and Item Details (Public POS):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Public POS Order creation — No login required.
 */
const public_add_order = async (req, res) => {
    const { ownerId, branchId } = req.params;
    const {
        currency,
        currencySymbol,
        items,
        paymentMethod,
        phoneNumber,
        ordertype,
        address,
        deliveryAddress,
        tables,
    } = req.body;

    let areatabledetails = [];
    if (Array.isArray(tables) && tables.length > 0) {
        const areaMap = new Map();
        for (const t of tables) {
            const areaId = t.areaid || 0;
            const areaName = t.areaname || "";
            if (!areaMap.has(areaId)) {
                areaMap.set(areaId, {
                    areaid: areaId,
                    areaname: areaName,
                    tables: [],
                });
            }
            areaMap.get(areaId).tables.push({
                tableid: Number(t.tableid) || t.tableid,
                tableno: String(t.tableno || ""),
            });
        }
        areatabledetails = Array.from(areaMap.values());
    }

    try {
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "Order must include at least one item." });
        }

        const isDeliveryOrder = String(ordertype || "").trim().toLowerCase() === "delivery";
        const normalizedDeliveryAddress = String(address ?? deliveryAddress ?? "").trim();
        if (isDeliveryOrder && !normalizedDeliveryAddress) {
            return res.status(400).json({ message: "Delivery address is required." });
        }

        const deliveryLocationFields = isDeliveryOrder && normalizedDeliveryAddress
            ? {
                locationdetails: {
                    address: normalizedDeliveryAddress,
                    addresstype: "other",
                    city: "",
                    state: "",
                    country: "",
                    postalcode: "",
                },
            }
            : {};

        const isQuickOrder = !phoneNumber;
        const hasTable = Array.isArray(tables) && tables.length > 0;
        const dealValidation = validateUnlimitedDealOrder({
            items,
            ordertype,
            isQuickOrder,
            hasTable,
        });
        if (!dealValidation.isValid) {
            return res.status(400).json({ message: dealValidation.message });
        }
        const rawPmLower = String(paymentMethod || "Cash").trim().toLowerCase();
        const requestedPaymentMethod =
            rawPmLower === "online" ? "Online"
                : rawPmLower === "giftcard" ? "GiftCard"
                    : rawPmLower === "wallet" ? "Wallet"
                        : rawPmLower === "split" ? "Split"
                            : "Cash";
        const isDeferredOnlinePayment = requestedPaymentMethod === "Online" && Boolean(req.body?.deferOnlinePayment);
        let paymentmethod = requestedPaymentMethod;
        let initialPaymentStatus = isDeferredOnlinePayment ? "Unpaid" : "Paid";

        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        let customer = null;
        let customername = "Walk-In";

        if (!isQuickOrder) {
            const normalizedPhone = String(phoneNumber).trim();
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

            const CustomerModel = Customer(customerDbConnection);
            customer = await CustomerModel.findOne({ phone: normalizedPhone });
            if (!customer) {
                const phoneQuery = buildPhoneLookupQuery(normalizedPhone, "phone");
                if (phoneQuery) {
                    customer = await CustomerModel.findOne(phoneQuery);
                }
            }

            if (customer) {
                customername = `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || "Walk-In";
            } else {
                const nextCustomerId = await getNextSequence(
                    CustomerModel.db,
                    "customerid:global",
                    { seedModel: CustomerModel, seedField: "customerid" }
                );
                const nowForCustomer = new Date().toISOString();

                customer = new CustomerModel({
                    customerid: nextCustomerId,
                    customerfirstname: "Walk-In",
                    customerlastname: "",
                    phone: normalizedPhone,
                    status: true,
                    createdAt: nowForCustomer,
                    updatedAt: nowForCustomer,
                });
                await customer.save();
            }
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const branchData = await resolveBranchDoc(BranchModel, branchId);
        if (!branchData) return res.status(404).json({ message: "Branch not found" });
        const branchIdNum = Number(branchData.branchid);
        if (Array.isArray(tables) && tables.length > 0) {
            try {
                const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
                const lookupIds = tables.map(t => Number(t.tableid || t.id || t.value)).filter(Boolean);
                let dbTables = [];
                if (lookupIds.length > 0) {
                    dbTables = await TableModel.find({ branchid: branchIdNum, tableid: { $in: lookupIds } }).lean();
                }
                const tableValidation = await validateTablesForOrder({
                    ownerDbConnection,
                    branchId: branchIdNum,
                    tables: dbTables,
                });
                if (!tableValidation.ok) {
                    return res.status(400).json({ message: tableValidation.message });
                }
                const areaMap = new Map();
                for (const t of tables) {
                    const tId = Number(t.tableid || t.id || t.value);
                    const matchedDbTable = dbTables.find(dt => dt.tableid === tId);
                    const areaId = Number(matchedDbTable?.areaid ?? t.areaid ?? 1);
                    const areaName = String(matchedDbTable?.areaname || t.areaname || "Main Area").trim();
                    const tableNo = String(matchedDbTable?.tableno || t.tableno || t.label || "").trim();

                    if (!areaMap.has(areaId)) {
                        areaMap.set(areaId, {
                            areaid: areaId,
                            areaname: areaName || "Main Area",
                            tables: [],
                        });
                    }
                    areaMap.get(areaId).tables.push({
                        tableid: tId || 1,
                        tableno: tableNo,
                    });
                }
                areatabledetails = Array.from(areaMap.values());
            } catch (tableLookupErr) {
                console.error("Error looking up table details for public POS:", tableLookupErr);
            }
        }
        if (branchData.status !== true && branchData.status !== "true") {
            return res.status(403).json({
                message: "Branch is inactive",
                branchInactive: true,
                branchname: branchData.branchname || ""
            });
        }

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchData.branchid,
            businessid: branchData.businessid,
        }).lean();

        // Evaluate Branch Operating Hours and After-Hours Ordering
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: Number(branchData.branchid) }).lean();
        if (branchHoursDoc) {
            const operatingEval = evaluateBranchOperatingHours({
                branchHoursDoc,
                branchSetting,
                requestedOrderType: ordertype
            });

            if (!operatingEval.canOrder) {
                return res.status(400).json({
                    message: operatingEval.statusMessage || "Branch is currently closed for orders."
                });
            }
        }

        const currentDate = new Date();
        currentDate.setUTCHours(0, 0, 0, 0);

        const fiscalYears = await FiscalYearModel.find({ ownerid: owner.ownerid });
        let fiscalYear = null;
        for (const fy of fiscalYears) {
            const startDate = parseFiscalBoundaryUtc(fy.startdate);
            const endDate = parseFiscalBoundaryUtc(fy.enddate);
            if (!startDate || !endDate) continue;
            startDate.setUTCHours(0, 0, 0, 0);
            endDate.setUTCHours(0, 0, 0, 0);
            const active = String(fy.status || "").toLowerCase() === "active";
            if (currentDate >= startDate && currentDate <= endDate && active) {
                fiscalYear = fy;
                break;
            }
        }

        if (!fiscalYear) return res.status(404).json({ message: "No active fiscal year found for the current date." });

        const newOrderNo = await getNextSequence(
            ownerDbConnection,
            `orderno:b:${branchIdNum}:fy:${fiscalYear.fiscalyearid}`,
            {
                seedModel: OrderModel,
                seedField: "orderno",
                seedMatch: { branchid: branchIdNum, fiscalyearid: fiscalYear.fiscalyearid },
            }
        );

        const decimalPlaces = branchData.decimal || 2;
        const now = new Date().toISOString();
        const publicActorName = (req.body.employeename && String(req.body.employeename).trim()) || "Public POS";
        const publicEmployeeId = req.body.employeeid ? Number(req.body.employeeid) : 0;

        const processedItems = items.map((item) => {
            const newItemId = new mongoose.Types.ObjectId();
            const itemPrice = parseFloat(item.price || 0);
            const rawQuantity = Number(item.quantity ?? item.qty);
            const itemQuantity = Number.isFinite(rawQuantity) && rawQuantity > 0 ? rawQuantity : 1;
            const pricingMode = item.pricingMode === "weight" ? "weight" : "fixed";
            const weightUnit = ["kg", "g", "lb"].includes(item.weightUnit) ? item.weightUnit : "kg";
            const scannedBarcode = typeof item.scannedBarcode === "string" ? item.scannedBarcode.trim() : "";
            const scaleEmbeddedPrice =
                pricingMode === "weight" &&
                item.scaleEmbeddedPrice != null &&
                Number.isFinite(Number(item.scaleEmbeddedPrice))
                    ? Number(item.scaleEmbeddedPrice)
                    : null;

            const selectedAddons = (item.addons || [])
                .filter((addon) => addon.selected === true || addon.selected === undefined)
                .map((addon) => {
                    const addonPrice = parseFloat(addon.price ?? addon.addonprice ?? 0);
                    return {
                        addonid: addon.addonid != null ? Number(addon.addonid) : (addon.id != null ? Number(addon.id) : undefined),
                        addonname: addon.addonname || addon.name,
                        addonprice: addonPrice,
                    };
                });

            const itemStatus = isQuickOrder ? "Completed" : "Pending";
            const rawType = String(item.itemtype || "").trim().toLowerCase();
            const normalizedType = rawType.includes("non") ? "Non-Veg" : "Veg";

            const rawBundleItems = Array.isArray(item.bundleItems)
                ? item.bundleItems
                : (Array.isArray(item.bundleitems) ? item.bundleitems : (Array.isArray(item.items) ? item.items : []));
            const mappedBundleItems = rawBundleItems.map((bi) => {
                const q = Number(bi.quantity ?? bi.qty ?? 1);
                return {
                    itemid: bi.itemid != null ? Number(bi.itemid) : undefined,
                    itemname: bi.itemname || bi.name || "",
                    quantity: q,
                    qty: q,
                    isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited ?? false),
                };
            });

            return {
                _id: newItemId,
                itemid: item.itemid != null ? Number(item.itemid) : undefined,
                itemname: item.name || item.itemname,
                menuid: item.menuid != null ? Number(item.menuid) : undefined,
                isDeal: Boolean(item.isDeal),
                dealsbundlesid: item.dealsbundlesid != null ? Number(item.dealsbundlesid) : undefined,
                bundletype: item.bundletype || undefined,
                bundleItems: mappedBundleItems,
                qty: itemQuantity,
                price: itemPrice,
                pricingMode,
                weightUnit,
                scannedBarcode,
                scaleEmbeddedPrice,
                addons: selectedAddons,
                taxes: item.taxes || [],
                appliedTaxes: item.appliedTaxes || [],
                itemtype: normalizedType,
                specialInstructions: item.specialInstructions || "",
                itemStatus,
                itemstatusLogs: [{ newitemStatus: itemStatus, updatedAt: now }],
            };
        });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const catalogItems = await ItemModel.find().lean();

        const pricingCheck = await resolveAuthoritativeOrderPricing({
            ownerDbConnection,
            branchId: branchIdNum,
            branchSetting,
            processedItems,
            catalogItems,
            ordertype,
            decimalPlaces,
        });
        if (pricingCheck.errorStatus) {
            return res.status(pricingCheck.errorStatus).json({ message: pricingCheck.errorMessage });
        }

        processedItems.forEach(it => {
            if (!it.menuid && it.itemid && !it.isDeal) {
                const catItem = catalogItems.find(ci => Number(ci.itemid) === Number(it.itemid));
                if (catItem && catItem.menuid) {
                    it.menuid = Number(catItem.menuid);
                }
            }
            if (it.isDeal && Array.isArray(it.bundleItems)) {
                it.bundleItems.forEach(bi => {
                    if (!bi.menuid && bi.itemid) {
                        const catItem = catalogItems.find(ci => Number(ci.itemid) === Number(bi.itemid));
                        if (catItem && catItem.menuid) {
                            bi.menuid = Number(catItem.menuid);
                        }
                    }
                });
            }
        });

        const baseBilling = calculateOrderBilling({
            items: processedItems,
            ordertype,
            branchSetting,
            branchData,
            catalogItems,
            reqBody: req.body,
            decimalPlaces,
        });

        let couponPrep = { applied: false, couponSnapshot: null, discountAmount: 0, redeemedAt: "" };
        let membershipPrep = { applied: false, membershipSnapshot: null, membership: null, redeemedAt: "" };
        let loyaltyPrep = { applied: false, loyaltySnapshot: null, discountAmount: 0, pointsRedeemed: 0, ledgerId: null };
        let giftCardPrep = { applied: false, totalApplied: 0, cards: [], ledgerIds: [] };
        let walletPrep = { applied: false, amountApplied: 0, account: null, ledgerId: null };
        const requestedCouponCode = req.body.couponcode ?? req.body.couponCode ?? "";
        const {
            hasOrderDiscountOrTenderContext,
            prepareAndRedeemOrderDiscounts,
            prepareAndRedeemOrderTenders,
            finalizeOrRollbackOrderDiscounts,
            resolveOrderPaymentSummaryFields,
        } = require("../../../utils/orderCouponHelper");
        const hasMemberContext = hasOrderDiscountOrTenderContext(req.body, customer, phoneNumber);
        if (hasMemberContext) {
            const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
            const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
            const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();

            const discountPrep = await prepareAndRedeemOrderDiscounts({
                ownerDbConnection,
                adminDb,
                ownerId: owner.ownerid,
                couponCode: requestedCouponCode,
                memberCode: req.body.memberCode ?? req.body.membercode ?? "",
                membershipId: req.body.membershipId ?? req.body.membershipid ?? null,
                removeMembership: Boolean(req.body.removeMembership),
                businessId: branchData.businessid,
                branchId: branchData.branchid,
                branchCurrency: branchData.currency || currency || "",
                branchCurrencySymbol: branchData.currencysymbol || currencySymbol || "",
                currencyConfig: branchData,
                orderType: ordertype,
                channel: req.body.channel || "pos",
                subtotalprice: baseBilling.subtotalprice,
                items: processedItems,
                branchSetting,
                reqBody: req.body,
                customerId: customer?.customerid ?? null,
                customerName: customer
                    ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim()
                    : (req.body.customername || customername || ""),
                customerPhone: customer?.phone || phoneNumber || "",
                employeeId: publicEmployeeId,
                employeeName: publicActorName,
                timeZone: miscSetting?.timeZone || branchHoursDoc?.timezone || "UTC",
                decimalPlaces,
            });
            if (discountPrep.errorStatus) {
                return res.status(discountPrep.errorStatus).json({
                    message: discountPrep.errorMessage,
                });
            }
            couponPrep = discountPrep.couponPrep;
            membershipPrep = discountPrep.membershipPrep;
            loyaltyPrep = discountPrep.loyaltyPrep || loyaltyPrep;
        }

        const discountedBilling = (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied)
            ? calculateOrderBilling({
                items: processedItems,
                ordertype,
                branchSetting,
                branchData,
                catalogItems,
                reqBody: req.body,
                decimalPlaces,
                coupon: couponPrep.applied ? couponPrep.couponSnapshot : undefined,
                membership: membershipPrep.applied ? membershipPrep.membershipSnapshot : undefined,
                loyalty: loyaltyPrep.applied ? loyaltyPrep.loyaltySnapshot : undefined,
            })
            : baseBilling;

        let paymentSummary = resolveOrderPaymentSummaryFields({
            requestedPaymentMethod,
            totalprice: discountedBilling.totalprice,
        });

        if (hasMemberContext) {
            const tenderPrep = await prepareAndRedeemOrderTenders({
                ownerDbConnection,
                adminDb,
                ownerId: owner.ownerid,
                businessId: branchData.businessid,
                branchId: branchData.branchid,
                currency: branchData.currency || currency || "",
                customerId: customer?.customerid ?? null,
                customerPhone: customer?.phone || phoneNumber || "",
                reqBody: req.body,
                orderTotalBeforeTenders: discountedBilling.totalprice,
                reservationDepositApplied: 0,
                requestedPaymentMethod,
                employeeId: publicEmployeeId,
                employeeName: publicActorName,
                channel: "pos",
                redeemTenders: true,
            });
            if (tenderPrep.errorStatus) {
                if (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied) {
                    await finalizeOrRollbackOrderDiscounts({
                        ownerDbConnection,
                        couponPrep,
                        membershipPrep,
                        loyaltyPrep,
                        rollbackOnly: true,
                    }).catch(() => {});
                }
                return res.status(tenderPrep.errorStatus).json({ message: tenderPrep.errorMessage });
            }
            giftCardPrep = tenderPrep.giftCardPrep;
            walletPrep = tenderPrep.walletPrep;
            paymentSummary = tenderPrep.paymentSummary;
        }

        paymentmethod = paymentSummary.paymentmethod || requestedPaymentMethod;
        if (paymentSummary.coveredInFullBySplitTender) {
            initialPaymentStatus = "Paid";
        }

        const billingResult = (giftCardPrep.applied || walletPrep.applied)
            ? calculateOrderBilling({
                items: processedItems,
                ordertype,
                branchSetting,
                branchData,
                catalogItems,
                reqBody: req.body,
                decimalPlaces,
                coupon: couponPrep.applied ? couponPrep.couponSnapshot : undefined,
                membership: membershipPrep.applied ? membershipPrep.membershipSnapshot : undefined,
                loyalty: loyaltyPrep.applied ? loyaltyPrep.loyaltySnapshot : undefined,
                giftCardPaidAmount: paymentSummary.giftCardPaidAmount,
                walletPaidAmount: paymentSummary.walletPaidAmount,
            })
            : discountedBilling;

        const hasAnyPrepToFinalize = Boolean(
            couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied || giftCardPrep.applied || walletPrep.applied
        );

        let newOrder = null;
        let newKotEntry = null;
        let kotDetailsList = [];
        let orderStatus = isQuickOrder ? "Completed" : "Pending";
        let statusLogs = [];
        const { resolveNumericRegisterShiftId } = require("./posregistershift-controller");
        const resolvedRegisterShiftId = await resolveNumericRegisterShiftId(ownerDbConnection, req.body.registershiftid);

        try {
            const kotStatus = isQuickOrder ? "Completed" : "Open";
            kotDetailsList = await buildStationKotDetails({
                ownerDbConnection,
                ownerId: owner.ownerid,
                branchId: branchIdNum,
                processedItems,
                fiscalYearId: fiscalYear.fiscalyearid,
                now,
                kotStatus,
            });
            newKotEntry = kotDetailsList[0] || {
                kotNo: 1,
                kotGeneratedAt: now,
                kotItems: [],
                kotStatus,
                kotstatusLogs: [{ newkotStatus: kotStatus, updatedAt: now }],
            };

            orderStatus = isQuickOrder ? "Completed" : "Pending";
            statusLogs = [
                { newStatus: orderStatus, updatedAt: now, updatedByEmployeeName: publicActorName },
            ];

            newOrder = new OrderModel({
                ownerid: owner.ownerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                currencyid: branchData.currencyid,
                ...(customer ? { customerid: customer.customerid } : {}),
                customername,
                employeeid: publicEmployeeId,
                employeename: publicActorName,
                branchid: branchIdNum,
                branchname: branchData.branchname,
                businessname: branchData.businessname,
                businessid: branchData.businessid,
                subtotalprice: billingResult.subtotalprice,
                discountAmount: billingResult.discountAmount || 0,
                coupon: billingResult.coupon || null,
                membershipDiscountAmount: billingResult.membershipDiscountAmount || 0,
                membership: billingResult.membership || null,
                loyaltyPointsDiscount: billingResult.loyaltyPointsDiscount || 0,
                loyalty: billingResult.loyalty || null,
                ...(customer?.phone || phoneNumber ? { customerphone: String(customer?.phone || phoneNumber).trim() } : {}),
                totalDiscountAmount: computeOrderTotalDiscount(billingResult, decimalPlaces),
                discountApprovedById: parseOptionalEmployeeId(req.body?.discountApprovedById),
                totalprice: billingResult.totalprice,
                linkedReservationId: null,
                reservationDepositApplied: 0,
                balanceDue: billingResult.balanceDue ?? paymentSummary.balanceDue ?? null,
                giftCardPaidAmount: paymentSummary.giftCardPaidAmount || 0,
                giftCardPayments: paymentSummary.giftCardPayments || [],
                walletPaidAmount: paymentSummary.walletPaidAmount || 0,
                remainingPaidAmount: paymentSummary.remainingPaidAmount ?? billingResult.totalprice,
                remainingPaymentMethod: paymentSummary.remainingPaymentMethod || "",
                additionalCharges: billingResult.additionalCharges,
                specialDayCharges: billingResult.specialDayCharges,
                taxes: billingResult.taxes,
                branchTaxes: billingResult.branchTaxes,
                orderTypeTaxes: billingResult.orderTypeTaxes,
                itemTaxes: billingResult.itemTaxes,
                totaltax: billingResult.totaltax,
                roundoff: billingResult.roundoff,
                roundoffAmount: billingResult.roundoffAmount,
                inclusiveTaxIncreasesPrice: billingResult.inclusiveTaxIncreasesPrice,
                taxApplicationMode: billingResult.taxApplicationMode,
                itemTaxOverridesBranch: billingResult.itemTaxOverridesBranch,
                itemTaxOverridesOrderType: billingResult.itemTaxOverridesOrderType,
                orderTypeTaxOverridesBranch: billingResult.orderTypeTaxOverridesBranch,
                areatabledetails: areatabledetails,
                posstationid: req.body.posstationid ? Number(req.body.posstationid) : null,
                posstationname: req.body.posstationname ? String(req.body.posstationname).trim() : "",
                registershiftid: resolvedRegisterShiftId,
                kotDetails: kotDetailsList,
                orderno: newOrderNo,
                ordertype: ordertype,
                ...deliveryLocationFields,
                orderstatus: orderStatus,
                paymentmethod,
                paymentstatus: initialPaymentStatus,
                ...(initialPaymentStatus === "Paid"
                    ? buildSettlementAttributionFields({ employeeId: publicEmployeeId, employeeName: publicActorName })
                    : {}),
                currencysymbol: currencySymbol,
                currency,
                currencyposition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandseparator: branchData.thousandseparator,
                decimalseparator: branchData.decimalseparator,
                createdBy: "Public POS",
                createdByEmployeeId: publicEmployeeId,
                createdByEmployeeName: publicActorName,
                statusLogs,
                createdAt: now,
                updatedAt: now,
            });

            await newOrder.save();
            if (hasAnyPrepToFinalize) {
                await finalizeOrRollbackOrderDiscounts({
                    ownerDbConnection,
                    couponPrep,
                    membershipPrep,
                    loyaltyPrep,
                    giftCardPrep,
                    walletPrep,
                    orderDoc: newOrder,
                });
            }
            if (isQuickOrder && initialPaymentStatus === "Paid" && (newOrder.customerid || newOrder.customerphone)) {
                const { creditLoyaltyPointsIfEligible } = require("../../../utils/rewardValidator");
                const { creditCashbackIfEligible } = require("../../../utils/cashbackValidator");
                await creditLoyaltyPointsIfEligible({
                    ownerDbConnection,
                    adminDb,
                    owner,
                    order: newOrder,
                }).catch((earnErr) => {
                    console.error("[LoyaltyEarn] Error crediting quick public POS order:", earnErr?.message || earnErr);
                });
                await creditCashbackIfEligible({
                    ownerDbConnection,
                    adminDb,
                    owner,
                    order: newOrder,
                }).catch((cbErr) => {
                    console.error("[CashbackEarn] Error crediting quick public POS order:", cbErr?.message || cbErr);
                });
            }
        } catch (orderSaveErr) {
            if (hasAnyPrepToFinalize) {
                await finalizeOrRollbackOrderDiscounts({
                    ownerDbConnection,
                    couponPrep,
                    membershipPrep,
                    loyaltyPrep,
                    giftCardPrep,
                    walletPrep,
                    rollbackOnly: true,
                }).catch(() => {});
            }
            throw orderSaveErr;
        }

        if (!isQuickOrder) {
            notifyBranchStaffOnOpenKot({
                owner,
                order: newOrder,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying kitchen on public POS order creation:", notifyErr.message || notifyErr);
            });
        }

        let depositApplyResult = null;
        if (areatabledetails.length > 0) {
            try {
                const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
                const tableIdsToOccupy = areatabledetails.flatMap(a => (a.tables || []).map(t => Number(t.tableid) || t.tableid));
                if (tableIdsToOccupy.length > 0) {
                    await TableModel.updateMany(
                        { branchid: branchIdNum, tableid: { $in: tableIdsToOccupy } },
                        { $set: { availiblity: "Occupied" } }
                    );
                    const linkedReservations = await linkOrderToSeatedReservations({
                        ownerDbConnection,
                        branchId: branchIdNum,
                        tableIds: tableIdsToOccupy,
                        orderNo: newOrderNo,
                        updatedByRole: "Public POS",
                    });
                    depositApplyResult = await applySeatedReservationDepositToOrder({
                        ownerDbConnection,
                        orderDoc: newOrder,
                        tableIds: tableIdsToOccupy,
                        branchSettingDoc: branchSetting,
                        seatedReservations: linkedReservations,
                        persistOrder: true,
                    });
                    if (initialPaymentStatus === "Paid" && depositApplyResult?.applied) {
                        await settleReservationDepositOnOrderPaid({
                            ownerDbConnection,
                            orderDoc: newOrder,
                            settledByName: publicActorName,
                            branchSettingDoc: branchSetting,
                        });
                    }
                }
            } catch (tableErr) {
                console.error("Error updating table occupancy in public POS:", tableErr);
            }
        }

        try {
            const kotListToDeduct = Array.isArray(kotDetailsList) && kotDetailsList.length > 0 ? kotDetailsList : [newKotEntry];
            const setUpdates = {};
            let anyDeducted = false;
            for (let kIdx = 0; kIdx < kotListToDeduct.length; kIdx += 1) {
                const kotEntry = kotListToDeduct[kIdx];
                if (!kotEntry) continue;
                const deductResult = await deductInventoryForKotItems(
                    ownerDbConnection,
                    owner.ownerid,
                    branchIdNum,
                    kotEntry.kotItems,
                    newOrderNo,
                    kotEntry.kotNo,
                    req.db,
                    { fiscalyearid: fiscalYear.fiscalyearid }
                );
                if (deductResult && deductResult.success) {
                    anyDeducted = true;
                    setUpdates[`kotDetails.${kIdx}.inventoryDeducted`] = true;
                    setUpdates[`kotDetails.${kIdx}.kotItems`] = kotEntry.kotItems;
                }
            }
            if (anyDeducted) {
                await OrderModel.updateOne(
                    { _id: newOrder._id },
                    { $set: { inventoryDeducted: true, ...setUpdates } }
                );
            }
        } catch (invErr) {
            console.error("Inventory deduction error in Public POS:", invErr);
        }

        if (!isQuickOrder && customer) {
            const customerDbConnection = getCustomerDBConnection();
            const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

            const customerOrderData = {
                customerid: customer.customerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                ordertype: ordertype,
                ...deliveryLocationFields,
                orderno: newOrderNo,
                ownerid: owner.ownerid,
                branchid: branchIdNum,
                employeeid: publicEmployeeId,
                employeename: publicActorName,
                businessid: branchData.businessid,
                branchname: branchData.branchname,
                businessname: branchData.businessname,
                areatabledetails: areatabledetails,
                subtotalprice: billingResult.subtotalprice,
                discountAmount: billingResult.discountAmount || 0,
                coupon: billingResult.coupon || null,
                membershipDiscountAmount: billingResult.membershipDiscountAmount || 0,
                membership: billingResult.membership || null,
                loyaltyPointsDiscount: billingResult.loyaltyPointsDiscount || 0,
                loyalty: billingResult.loyalty || null,
                totalDiscountAmount: computeOrderTotalDiscount(billingResult, decimalPlaces),
                discountApprovedById: parseOptionalEmployeeId(req.body?.discountApprovedById),
                totalprice: billingResult.totalprice,
                linkedReservationId: newOrder.linkedReservationId ?? null,
                reservationDepositApplied: newOrder.reservationDepositApplied || 0,
                balanceDue: newOrder.balanceDue ?? null,
                giftCardPaidAmount: newOrder.giftCardPaidAmount || 0,
                giftCardPayments: newOrder.giftCardPayments || [],
                walletPaidAmount: newOrder.walletPaidAmount || 0,
                remainingPaidAmount: newOrder.remainingPaidAmount ?? newOrder.totalprice ?? 0,
                remainingPaymentMethod: newOrder.remainingPaymentMethod || "",
                additionalCharges: billingResult.additionalCharges,
                specialDayCharges: billingResult.specialDayCharges,
                taxes: billingResult.taxes,
                branchTaxes: billingResult.branchTaxes,
                orderTypeTaxes: billingResult.orderTypeTaxes,
                itemTaxes: billingResult.itemTaxes,
                totaltax: billingResult.totaltax,
                roundoff: billingResult.roundoff,
                roundoffAmount: billingResult.roundoffAmount,
                inclusiveTaxIncreasesPrice: billingResult.inclusiveTaxIncreasesPrice,
                taxApplicationMode: billingResult.taxApplicationMode,
                itemTaxOverridesBranch: billingResult.itemTaxOverridesBranch,
                itemTaxOverridesOrderType: billingResult.itemTaxOverridesOrderType,
                orderTypeTaxOverridesBranch: billingResult.orderTypeTaxOverridesBranch,
                currencysymbol: currencySymbol,
                currency,
                currencyposition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandseparator: branchData.thousandseparator,
                decimalseparator: branchData.decimalseparator,
                items: processedItems,
                kotDetails: Array.isArray(kotDetailsList) && kotDetailsList.length > 0 ? kotDetailsList : [newKotEntry],
                orderstatus: orderStatus,
                paymentmethod,
                paymentstatus: initialPaymentStatus,
                statusLogs,
                createdAt: now,
                updatedAt: now,
            };

            const newCustomerOrder = new CustomerOrderModel(customerOrderData);
            await newCustomerOrder.save();

            const OwnerCustomerModel = ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
            const ownerCustomerProfile = {
                profileurl: customer.profileurl || "",
                customerfirstname: customer.customerfirstname || "",
                customerlastname: customer.customerlastname || "",
                email: customer.email || "",
                phone: customer.phone || "",
            };
            const nowIso = new Date().toISOString();

            const existingOwnerCustomer = await OwnerCustomerModel.findOne({ customerid: customer.customerid });
            if (existingOwnerCustomer) {
                existingOwnerCustomer.set({ ...ownerCustomerProfile, updatedAt: nowIso });
                await existingOwnerCustomer.save();
            } else {
                await new OwnerCustomerModel({
                    customerid: customer.customerid,
                    ...ownerCustomerProfile,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }).save();
            }

            notifyCustomerOnPosOrderCreated({
                order: newOrder,
                customer,
                customerOrder: newCustomerOrder,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on public POS order creation:", notifyErr.message || notifyErr);
            });
        }

        const excessRefundPrompt = depositApplyResult?.summary?.requiresExcessRefund
            ? {
                reservationId: String(depositApplyResult.reservation?._id || ""),
                reservationNo: depositApplyResult.reservation?.reservationid ?? null,
                depositAmount: depositApplyResult.summary.paidDepositAmount,
                orderTotal: depositApplyResult.summary.grossTotal,
                excessAmount: depositApplyResult.summary.excessAmount,
                policy: "refund_difference",
            }
            : null;

        return res.status(201).json({
            message: isQuickOrder ? "POS sale recorded successfully" : "Order created successfully",
            order: newOrder,
            recordedBy: publicActorName,
            ...(excessRefundPrompt ? { depositExcessRefundPrompt: excessRefundPrompt } : {}),
        });
    } catch (error) {
        console.log("Error creating public POS order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Public Branches with status: true — No login required.
 */
const public_get_branches_statustrue = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);

        const branch = await BranchModel.find({ status: true }).sort({ branchname: 1 });

        let branchesWithBusiness = branch;
        try {
            const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
            const businesses = await BusinessModel.find({});
            const businessMap = new Map(businesses.map(b => [String(b.businessid), b.imageUrl]));
            branchesWithBusiness = branch.map(b => {
                const bObj = b.toObject ? b.toObject() : { ...b };
                const bImg = businessMap.get(String(b.businessid)) || "";
                bObj.businessimageUrl = bImg;
                bObj.businessImageUrl = bImg;
                return bObj;
            });
        } catch (bErr) {
            console.log("Error attaching business image in public_get_branches_statustrue:", bErr);
        }

        return res.status(200).json(branchesWithBusiness);
    } catch (error) {
        console.log("Error fetching public branches:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Public Fiscal Year — No login required.
 */
const public_get_fiscalyear = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYear);

        const fiscalyear = await FiscalYearModel.find({ status: { $in: ['Active', 'Expired'] } }).sort({ fiscalyearid: -1 });
        return res.status(200).json(fiscalyear || []);
    } catch (error) {
        console.log("Error retrieving public fiscal year:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Public Branch Setting — No login required.
 */
const public_get_branchsetting = async (req, res) => {
    try {
        const { ownerId, branchid, branchId } = req.params;
        const targetBranchId = branchid || branchId;

        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);

        const branch = await resolveBranchDoc(BranchModel, targetBranchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });
        if (branch.status !== true && branch.status !== "true") {
            return res.status(403).json({
                message: "Branch is inactive",
                branchInactive: true,
                branchname: branch.branchname || ""
            });
        }

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        });

        return res.status(200).json({
            branchSetting: branchSetting || null,
            countryname: branch.countryname || "",
            currencysymbol: branch.currencysymbol || "",
            decimal: branch.decimal !== undefined ? branch.decimal : 2,
            thousandseparator: branch.thousandseparator !== undefined ? branch.thousandseparator : ",",
            decimalseparator: branch.decimalseparator !== undefined ? branch.decimalseparator : ".",
            currencyposition: branch.currencyposition || "left"
        });
    } catch (error) {
        console.log("Error fetching public branch setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const public_get_tables = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner or database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);

        const branch = await resolveBranchDoc(BranchModel, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const rawBranchTables = await TableModel.find({ branchid: branch.branchid, status: true }).sort({ tableno: 1 });
        const { tables: branchTables, reservationSettings: branchReservationSettings } =
            await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: branch.branchid,
                tables: rawBranchTables,
                includeCustomerDetails: false,
            });
        return res.status(200).json({ tables: branchTables || [], reservationSettings: branchReservationSettings });
    } catch (error) {
        console.error("Error fetching public POS tables:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const public_get_branch_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const isMongoId = mongoose.Types.ObjectId.isValid(ownerId);
        const owner = await Owner(adminDb).findOne(
            isMongoId ? { _id: ownerId } : { ownerid: Number(ownerId) }
        );
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner or database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const EmployeeModel = ownerDbConnection.models.Employee || ownerDbConnection.model("Employee", Employee_Owner);

        const branch = await resolveBranchDoc(BranchModel, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const branchEmployees = await EmployeeModel.find({
            branchid: branch.branchid,
            status: true,
            role: { $regex: /^\s*(pos[\s_-]*operator|cashier)\s*$/i },
        })
            .select("employeeid empid employeefirstname employeelastname role profileurl")
            .lean();

        const formatted = branchEmployees.map((emp) => {
            const fullName = `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim() || `Employee #${emp.employeeid}`;
            return {
                employeeid: emp.employeeid,
                empid: emp.empid || "",
                employeename: fullName,
                role: emp.role || "POS Operator",
                profileurl: emp.profileurl || "",
            };
        });

        formatted.sort((a, b) => a.employeename.localeCompare(b.employeename));

        return res.status(200).json({ success: true, employees: formatted });
    } catch (error) {
        console.error("Error fetching public branch employees:", error);
        return res.status(500).json({ message: "Server error fetching branch employees" });
    }
};

module.exports = {
    public_get_itemcategory,
    public_add_order,
    public_get_branches_statustrue,
    public_get_fiscalyear,
    public_get_branchsetting,
    public_get_tables,
    public_get_branch_employees,
};