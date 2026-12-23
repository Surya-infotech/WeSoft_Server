const mongoose = require("mongoose");
const Order = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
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
const EmployeeSchema = require("../../../models/Owner/HRMS/employee-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const { evaluateDealAvailability } = require("../../../utils/dealAvailabilityHelper");
const { deductInventoryForKotItems } = require("../Inventory/inventory-deduction-helper");
const { calculateOrderBilling } = require("../../../utils/orderBillingRecalculator");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");
const { validateUnlimitedDealOrder } = require("../../../utils/dealValidation");
const {
    notifyCustomerOnPosOrderCreated,
    notifyBranchStaffOnOpenKot,
} = require("../../../utils/fcmNotificationService");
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
    parseOptionalEmployeeId,
    computeOrderTotalDiscount,
    buildSettlementAttributionFields,
} = require("../../../utils/orderAttributionHelper");
const { findOwnerSafely } = require("../../../utils/attendanceHelper");
const { computeLightweightGuestInsight, normalizePhoneDigits } = require("../../../utils/customer360Helper");
const { buildPhoneLookupQuery } = require("../../../utils/rewardHelpers");
const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");

/** Branch-scoped menu / category / items — same shape as Employee Home get_itemcategory */
const get_itemcategory = async (req, res) => {
    try {
        const { branchId, ownerId } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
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

        // =========================================================================
        // TIMEZONE & BRANCH OPERATING HOURS EVALUATION (BACKEND)
        // =========================================================================
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchIdNum }).lean();
        const branchTimezone = branchHoursDoc?.timezone || branch.timezone || "Australia/Sydney";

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
            "branches.branchid": branchIdNum,
            status: true
        }).lean();

        const dealsBundles = rawDeals.map((bundle) => {
            const branchDetails = (bundle.branches || []).find((b) => Number(b.branchid) === branchIdNum);

            // Resolve deal-specific addons with branch price
            const dealAddons = (bundle.addons || []).reduce((acc, addon) => {
                const matchedAddon = addonsInBranch.find(a => Number(a.addonid) === Number(addon.addonid));
                const addonBranch = matchedAddon?.branches?.find(b => Number(b.branchid) === branchIdNum);
                const addonPrice = addonBranch?.price ?? addon.price;

                if (addonBranch && addonPrice !== undefined && addonPrice !== null && !isNaN(Number(addonPrice))) {
                    acc.push({
                        addonid: Number(addon.addonid),
                        addonname: addon.addonname,
                        price: Number(addonPrice),
                        currency: addonBranch?.currency || branchDetails?.currency || branchCurrency,
                        currencysymbol: addonBranch?.currencysymbol || branchDetails?.currencysymbol || branchCurrencySymbol,
                    });
                }
                return acc;
            }, []);

            // Evaluate deal availability in branch timezone
            const { isAvailable, availabilityBadge, sessionBadge, statusColor } = evaluateDealAvailability(
                bundle,
                branchTimezone,
                branchNow
            );

            return {
                dealsbundlesid: bundle.dealsbundlesid,
                dealsbundlesname: bundle.dealsbundlesname,
                imageUrl: bundle.imageUrl,
                itemtype: bundle.itemtype || "Veg",
                bundletype: bundle.bundletype || "Combo",
                mealsessions: bundle.mealsessions || [],
                items: bundle.items || [],
                addons: dealAddons,
                price: Number(branchDetails?.price || 0),
                taxes: branchDetails?.taxes || [],
                isAvailable,
                availabilityBadge,
                sessionBadge,
                statusColor,
            };
        });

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

        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const rawBranchTables = await TableModel.find({ branchid: branch.branchid, status: true }).sort({ tableno: 1 });
        const { tables: branchTables, reservationSettings: branchReservationSettings } =
            await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: branch.branchid,
                tables: rawBranchTables,
                includeCustomerDetails: true,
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
            tables: branchTables || [],
            branchStatus: {
                isOpen: isBranchOpen,
                message: branchStatusMessage,
                branchLocalTime,
                branchLocalDay,
                branchLocalDate,
                timezone: branchTimezone,
                currentMealSession: currentSessionName,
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
            reservationSettings: branchReservationSettings,
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            giftCardsEnabled,
        });
    } catch (error) {
        console.log("Error fetching Item Category with Grouped Menu and Item Details (POS):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Consolidated POS order function (handles both Quick Orders and normal Takeaway/Dine-in).
 */
const add_order = async (req, res) => {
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

        const owner = await Owner(req.db).findOne({ _id: ownerId });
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
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const branchData = await BranchModel.findOne({ branchid: Number(branchId) });
        if (!branchData) return res.status(404).json({ message: "Branch not found" });
        if (Array.isArray(tables) && tables.length > 0) {
            try {
                const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
                const lookupIds = tables.map(t => Number(t.tableid || t.id || t.value)).filter(Boolean);
                let dbTables = [];
                if (lookupIds.length > 0) {
                    dbTables = await TableModel.find({ branchid: Number(branchId), tableid: { $in: lookupIds } }).lean();
                }
                const tableValidation = await validateTablesForOrder({
                    ownerDbConnection,
                    branchId: Number(branchId),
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
                console.error("Error looking up table details for POS:", tableLookupErr);
            }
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
                requestedOrderType: ordertype,
            });

            if (!operatingEval.canOrder) {
                return res.status(400).json({
                    message: operatingEval.statusMessage || "Branch is currently closed for this order type.",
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

        const branchIdNum = Number(branchId);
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

        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { /* ignore malformed JWT */ }
        }

        const isManager =
            req.userType === "Manager" ||
            decodedToken?.userType === "Manager" ||
            decodedToken?.role === "Manager" ||
            Boolean(decodedToken?.employeeId && decodedToken?.ownerId) ||
            Boolean(
                req.user && (
                    String(req.user.role).toLowerCase() === "manager" ||
                    (req.user.employeeid != null && req.userType !== "Owner" && !req.user.ownerfirstname)
                )
            );

        const managerEmpId = Number(req.user?.employeeid || decodedToken?.employeeNumericId) || 0;
        let managerFullName = (
            req.user
                ? `${req.user.employeefirstname || ""} ${req.user.employeelastname || ""}`.trim() || req.user.name || req.user.employeename || ""
                : ""
        ) || decodedToken?.name || decodedToken?.employeeName || "";

        if (isManager && (!managerFullName || managerFullName === "Manager")) {
            try {
                const TenantEmployeeModel = ownerDbConnection.model("Employees", EmployeeSchema);
                const tenantEmp = await TenantEmployeeModel.findOne({
                    $or: [
                        ...(managerEmpId ? [{ employeeid: managerEmpId }] : []),
                        ...(decodedToken?.employeeId ? [{ _id: decodedToken.employeeId }] : []),
                    ]
                });
                if (tenantEmp) {
                    const tenantName = `${tenantEmp.employeefirstname || ""} ${tenantEmp.employeelastname || ""}`.trim();
                    if (tenantName) managerFullName = tenantName;
                }
            } catch { /* ignore tenant lookup fallback error */ }
        }

        if (isManager && !managerFullName) {
            managerFullName = "Manager";
        }

        const ownerActorName = (
            req.user?.ownerfirstname
                ? `${req.user.ownerfirstname} ${req.user.ownerlastname || ""}`.trim()
                : (owner?.ownerfirstname ? `${owner.ownerfirstname} ${owner.ownerlastname || ""}`.trim() : "Owner")
        );

        const actorName = isManager ? managerFullName : ownerActorName;
        const createdByRole = isManager ? "Manager" : "Owner";
        const createdByEmpId = isManager ? managerEmpId : 0;
        const createdByEmpName = isManager ? managerFullName : ownerActorName;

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
                itemtype: item.itemtype || "Veg",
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
        let cachedAdminDb = null;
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
            const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
            const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
            const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);
            const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
            const [adminDb, miscSetting, branchHoursDoc] = await Promise.all([
                resolveAdminConnection(req),
                MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
                BranchHoursModel.findOne({ branchid: branchData.branchid }).lean(),
            ]);
            cachedAdminDb = adminDb;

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
                    : (req.body.customername || ""),
                customerPhone: customer?.phone || phoneNumber || "",
                employeeId: createdByEmpId,
                employeeName: actorName,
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
            if (!cachedAdminDb) {
                const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
                cachedAdminDb = await resolveAdminConnection(req).catch(() => null);
            }
            const tenderPrep = await prepareAndRedeemOrderTenders({
                ownerDbConnection,
                adminDb: cachedAdminDb,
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
                employeeId: createdByEmpId,
                employeeName: actorName,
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
                    }).catch(() => { });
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
        const orderStatus = isQuickOrder ? "Completed" : "Pending";
        const statusLogs = isQuickOrder ? [
            {
                newStatus: "Completed",
                updatedByEmployeeName: actorName,
                updatedAt: now,
            },
            {
                newStatus: "Payment Confirmed",
                updatedByEmployeeName: actorName,
                updatedAt: now,
            }
        ] : [
            {
                newStatus: "Pending",
                updatedByEmployeeName: actorName,
                updatedAt: now,
            }
        ];

        const { resolveNumericRegisterShiftId } = require("./posregistershift-controller");
        const resolvedRegisterShiftId = await resolveNumericRegisterShiftId(ownerDbConnection, req.body.registershiftid);
        let kotDetailsList = [];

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

            newOrder = new OrderModel({
                ownerid: owner.ownerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                currencyid: branchData.currencyid,
                ...(customer ? { customerid: customer.customerid } : {}),
                customername,
                employeeid: createdByEmpId,
                employeename: actorName,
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
                ...(isQuickOrder && initialPaymentStatus === "Paid"
                    ? buildSettlementAttributionFields({ employeeId: createdByEmpId, employeeName: actorName })
                    : {}),
                currencysymbol: currencySymbol,
                currency,
                currencyposition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandseparator: branchData.thousandseparator,
                decimalseparator: branchData.decimalseparator,
                createdBy: createdByRole,
                createdByEmployeeId: createdByEmpId,
                createdByEmployeeName: createdByEmpName,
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
                const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
                const { creditLoyaltyPointsIfEligible } = require("../../../utils/rewardValidator");
                const { creditCashbackIfEligible } = require("../../../utils/cashbackValidator");
                const earnAdminDb = cachedAdminDb || (await resolveAdminConnection(req).catch(() => null));
                await creditLoyaltyPointsIfEligible({
                    ownerDbConnection,
                    adminDb: earnAdminDb,
                    owner,
                    order: newOrder,
                }).catch((earnErr) => {
                    console.error("[LoyaltyEarn] Error crediting quick POS order:", earnErr?.message || earnErr);
                });
                await creditCashbackIfEligible({
                    ownerDbConnection,
                    adminDb: earnAdminDb,
                    owner,
                    order: newOrder,
                }).catch((cbErr) => {
                    console.error("[CashbackEarn] Error crediting quick POS order:", cbErr?.message || cbErr);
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
                }).catch(() => { });
            }
            throw orderSaveErr;
        }

        if (!isQuickOrder) {
            notifyBranchStaffOnOpenKot({
                owner,
                order: newOrder,
                actorEmployeeId: isManager ? managerEmpId : null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying kitchen on POS order creation:", notifyErr.message || notifyErr);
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
                        updatedByRole: createdByRole,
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
                            settledByName: actorName,
                            branchSettingDoc: branchSetting,
                        });
                    }
                }
            } catch (tableErr) {
                console.error("Error updating table occupancy in POS:", tableErr);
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
            console.error("Inventory deduction error in POS:", invErr);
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
                employeeid: createdByEmpId,
                employeename: actorName,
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
                orderstatus: orderStatus,
                paymentmethod,
                paymentstatus: initialPaymentStatus,
                createdBy: createdByRole,
                createdByEmployeeId: createdByEmpId,
                createdByEmployeeName: createdByEmpName,
                statusLogs,
                createdAt: now,
                updatedAt: now,
            };

            const savedCustomerOrder = await new CustomerOrderModel(customerOrderData).save();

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
                customerOrder: savedCustomerOrder,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on POS order creation:", notifyErr.message || notifyErr);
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
            recordedBy: actorName,
            ...(excessRefundPrompt ? { depositExcessRefundPrompt: excessRefundPrompt } : {}),
        });
    } catch (error) {
        console.log("Error creating owner POS order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Lightweight guest insight lookup for Owner POS / Public POS by customer phone number.
 */
const get_pos_guest_summary = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const rawPhone = String(req.query?.phone || req.body?.phone || "").trim();
        const digits = normalizePhoneDigits(rawPhone);

        if (digits.length < 6) {
            return res.status(200).json({ guestSummary: null });
        }

        const mainDb = await resolveAdminConnection(req);
        const owner = await findOwnerSafely(Owner(mainDb), ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const guestSummary = await computeLightweightGuestInsight({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branchId,
            phone: rawPhone,
        });

        return res.status(200).json({ guestSummary: guestSummary || null });
    } catch (error) {
        console.log("Error fetching POS guest summary:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_itemcategory, add_order, get_pos_guest_summary };