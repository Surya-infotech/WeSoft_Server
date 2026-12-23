const { calculateOrderBilling } = require("../../../../utils/orderBillingRecalculator");
const { resolveAuthoritativeOrderPricing } = require("../../../../utils/catalogPriceResolver");
const { validateUnlimitedDealOrder } = require("../../../../utils/dealValidation");
const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const Order = require("../../../../models/Owner/Home/Order-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../../src/employeeDB");
const Employee = require("../../../../models/UserType/employee-model");
const FiscalYear = require("../../../../models/Owner/System/Setting/fiscalyear-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const mongoose = require("mongoose");
const { parseFiscalBoundaryUtc } = require("../../../../utils/parseFiscalBoundaryUtc");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const Customer = require("../../../../models/UserType/customer-model");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const OwnerCustomerSchema = require("../../../../models/Owner/Main/customer-model");
const {
    notifyBranchStaffOnNewOrder,
    notifyBranchStaffOnOpenKot,
    notifyCustomerOnPosOrderCreated,
} = require("../../../../utils/fcmNotificationService");
const { buildStationKotDetails } = require("../../../../utils/kotStationRouterHelper");
const { getNextSequence } = require("../../../../utils/atomicCounterHelper");
const {
    validateTablesForOrder,
    linkOrderToSeatedReservations,
} = require("../../../../utils/reservationAssignmentHelper");
const {
    applySeatedReservationDepositToOrder,
    settleReservationDepositOnOrderPaid,
} = require("../../../../utils/reservationDepositHelper");
const {
    parseOptionalEmployeeId,
    computeOrderTotalDiscount,
    buildSettlementAttributionFields,
} = require("../../../../utils/orderAttributionHelper");

/**
 * Cashier counter sale. When ordertype is not Quick Order, resolves/creates customer and mirrors the order in CustomerDB.
 */
const add_order = async (req, res) => {
    const { employeeid, branchid, ownerid } = req.params;
    const {
        items,
        ordertype,
        phonenumber,
        phoneNumber,
        fullMobileNumber,
        customerid,
        paymentmethod,
        address,
        deliveryAddress,
        tableid,
        currency,
        currencySymbol,
        registershiftid,
        posstationid,
        posstationname,
    } = req.body;

    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const EmployeeModel = Employee(employeeDbConnection);
        const employee = await EmployeeModel.findOne({ _id: employeeid });
        if (!employee) {
            return res.status(404).json({ message: "Employee not found in the employee database." });
        }

        const owner = await Owner(req.db).findOne({ ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);
        const TableModel = ownerDbConnection.model("Table", Table);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const ItemModel = ownerDbConnection.model("Item", Item);

        const branchData = await BranchModel.findOne({ branchid });
        if (!branchData) return res.status(404).json({ message: "Branch not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchData.branchid,
            businessid: branchData.businessid
        }).lean() || await BranchSettingModel.findOne({ branchid: branchData.branchid }).lean();

        const catalogItems = await ItemModel.find().lean();

        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: "Order must include at least one item." });
        }

        const isQuickOrder = ordertype === "Quick Order";
        const dealValidation = validateUnlimitedDealOrder({
            items,
            ordertype,
            isQuickOrder,
            hasTable: Boolean(tableid),
        });
        if (!dealValidation.isValid) {
            return res.status(400).json({ message: dealValidation.message });
        }

        let areatabledetails = [];
        let occupiedTableId = null;
        let orderedNumericTableId = null;
        let tableWasOccupiedBySeated = false;
        if (tableid) {
            let table = null;
            if (mongoose.Types.ObjectId.isValid(String(tableid))) {
                table = await TableModel.findOne({ _id: tableid });
            }
            if (!table) {
                const numericTableId = Number(tableid);
                if (Number.isFinite(numericTableId)) {
                    table = await TableModel.findOne({ tableid: numericTableId, branchid: Number(branchid) });
                }
            }
            if (!table) {
                return res.status(404).json({ message: "Table No. not found. Please Scan the Table Qr Code" });
            }
            const tableValidation = await validateTablesForOrder({
                ownerDbConnection,
                branchId: Number(branchid),
                tables: [table],
            });
            if (!tableValidation.ok) {
                return res.status(400).json({ message: tableValidation.message });
            }
            tableWasOccupiedBySeated = String(table.availiblity || "").trim().toLowerCase() === "occupied";
            areatabledetails = [
                {
                    areaid: table.areaid,
                    areaname: table.areaname,
                    tables: [
                        {
                            tableid: table.tableid,
                            tableno: table.tableno,
                        },
                    ],
                },
            ];
            occupiedTableId = table._id;
            orderedNumericTableId = Number(table.tableid) || null;
        }
        const isDelivery = ordertype === "Delivery";
        let orderCustomerFields = { customername: "Walk-In" };
        let customer = null;
        let resolvedCustomerDb = null;
        let deliveryLocationFields = {};

        if (isDelivery) {
            const rawAddress = String(address ?? deliveryAddress ?? "").trim();
            if (!rawAddress) {
                return res.status(400).json({ message: "Delivery address is required." });
            }
            deliveryLocationFields = {
                locationdetails: {
                    address: rawAddress,
                    addresstype: "other",
                    city: "",
                    state: "",
                    country: "",
                    postalcode: "",
                },
            };
        }

        if (!isQuickOrder) {
            const rawPhone = phonenumber ?? phoneNumber ?? fullMobileNumber;
            if (!rawPhone) {
                return res.status(400).json({ message: "Phone number is required for this order type." });
            }

            const normalizedPhone = String(rawPhone).trim();

            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (!customerDbConnection) {
                return res.status(500).json({ message: "Failed to connect to customer database." });
            }
            resolvedCustomerDb = customerDbConnection;

            const CustomerModel = Customer(customerDbConnection);
            if (customerid) {
                customer = await CustomerModel.findOne({ customerid });
            }
            if (!customer) {
                customer = await CustomerModel.findOne({ phone: normalizedPhone });
            }
            if (!customer) {
                const digitsOnly = normalizedPhone.replace(/\D/g, "");
                if (digitsOnly) {
                    customer = await CustomerModel.findOne({
                        phone: { $in: [digitsOnly, `+${digitsOnly}`] },
                    });
                }
            }

            let customername = "Walk-In";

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

            orderCustomerFields = {
                customerid: customer.customerid,
                customername,
            };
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

        const branchIdNum = parseInt(branchid, 10);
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
        const orderCreatedAt = new Date().toISOString();

        const itemStatus = isQuickOrder ? "Completed" : "Pending";
        const kotStatus = isQuickOrder ? "Completed" : "Open";
        const orderStatus = isQuickOrder ? "Completed" : "Pending";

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
                    const addonPrice = parseFloat(addon.price || addon.addonprice || 0);
                    return {
                        addonid: addon.addonid != null ? Number(addon.addonid) : (addon.id != null ? Number(addon.id) : undefined),
                        addonname: addon.addonname || addon.name,
                        addonprice: addonPrice,
                    };
                });

            const isDeal = Boolean(item.isDeal || item.isdeal || (Array.isArray(item.bundleItems) && item.bundleItems.length > 0));
            const dealsbundlesidNum = item.dealsbundlesid != null && !isNaN(Number(item.dealsbundlesid))
                ? Number(item.dealsbundlesid)
                : (item.dealsBundlesId != null && !isNaN(Number(item.dealsBundlesId)) ? Number(item.dealsBundlesId) : undefined);

            const rawItemId = isDeal ? (dealsbundlesidNum ?? item.itemid) : item.itemid;
            let resolvedItemId = undefined;
            if (rawItemId != null && !isNaN(Number(rawItemId))) {
                resolvedItemId = Number(rawItemId);
            } else if (item.itemId != null && !isNaN(Number(item.itemId))) {
                resolvedItemId = Number(item.itemId);
            } else if (item.id != null && !isNaN(Number(item.id))) {
                resolvedItemId = Number(item.id);
            } else if (isDeal && dealsbundlesidNum !== undefined) {
                resolvedItemId = dealsbundlesidNum;
            }

            const resolvedMenuId = item.menuid != null && !isNaN(Number(item.menuid))
                ? Number(item.menuid)
                : (item.menuId != null && !isNaN(Number(item.menuId)) ? Number(item.menuId) : undefined);

            const rawBundleItems = Array.isArray(item.bundleItems)
                ? item.bundleItems
                : (Array.isArray(item.bundleitems) ? item.bundleitems : (Array.isArray(item.items) ? item.items : []));
            const mappedBundleItems = rawBundleItems.map((bi) => {
                const q = Number(bi.quantity ?? bi.qty ?? 1);
                const biItemId = bi.itemid != null && !isNaN(Number(bi.itemid))
                    ? Number(bi.itemid)
                    : (bi.itemId != null && !isNaN(Number(bi.itemId))
                        ? Number(bi.itemId)
                        : (bi.id != null && !isNaN(Number(bi.id)) ? Number(bi.id) : undefined));
                return {
                    itemid: biItemId !== undefined && !isNaN(biItemId) ? biItemId : undefined,
                    itemname: bi.itemname || bi.name || "",
                    quantity: q,
                    qty: q,
                    isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited ?? false),
                };
            });

            return {
                _id: newItemId,
                itemid: resolvedItemId,
                itemId: item.itemId || item.id || (resolvedItemId != null ? String(resolvedItemId) : ""),
                menuid: resolvedMenuId,
                itemname: item.name || item.itemname,
                isDeal,
                dealsbundlesid: dealsbundlesidNum,
                bundletype: item.bundletype || item.bundleType || (rawBundleItems.length > 0 ? "Combo" : undefined),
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
                itemstatusLogs: [
                    {
                        newitemStatus: itemStatus,
                        updatedAt: orderCreatedAt,
                    },
                ],
            };
        });

        const pricingCheck = await resolveAuthoritativeOrderPricing({
            ownerDbConnection,
            branchId: branchid,
            branchSetting,
            processedItems,
            catalogItems,
            ordertype: isQuickOrder ? "Quick Order" : ordertype,
            decimalPlaces,
        });
        if (pricingCheck.errorStatus) {
            return res.status(pricingCheck.errorStatus).json({ message: pricingCheck.errorMessage });
        }

        const baseBilling = calculateOrderBilling({
            items: processedItems,
            ordertype: isQuickOrder ? "Quick Order" : ordertype,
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
        } = require("../../../../utils/orderCouponHelper");
        const resolvedPhone = customer?.phone || phonenumber || phoneNumber || fullMobileNumber || "";
        const hasMemberContext = hasOrderDiscountOrTenderContext(req.body, customer, resolvedPhone);

        if (hasMemberContext) {
            const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
            const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
            const BranchHours = require("../../../../models/Owner/Main/branchours-model");
            const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
            const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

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
                orderType: isQuickOrder ? "Quick Order" : ordertype,
                channel: req.body.channel || "employee_app",
                subtotalprice: baseBilling.subtotalprice,
                items: processedItems,
                branchSetting,
                reqBody: req.body,
                customerId: customer?.customerid ?? null,
                customerName: customer
                    ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim()
                    : (orderCustomerFields.customername || req.body.customername || ""),
                customerPhone: resolvedPhone,
                employeeId: employee.employeeid,
                employeeName: `${employee.employeefirstname || ""} ${employee.employeelastname || ""}`.trim(),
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

        let billingResult = (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied)
            ? calculateOrderBilling({
                items: processedItems,
                ordertype: isQuickOrder ? "Quick Order" : ordertype,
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

        const employeeFullName = `${employee.employeefirstname} ${employee.employeelastname}`;
        const rawPmLower = String(paymentmethod || "Cash").trim().toLowerCase();
        const requestedPaymentMethod =
            rawPmLower === "online" ? "Online"
                : rawPmLower === "giftcard" ? "GiftCard"
                    : rawPmLower === "wallet" ? "Wallet"
                        : rawPmLower === "split" ? "Split"
                            : "Cash";
        let paymentmethodValue = requestedPaymentMethod;
        const isDeferredOnlinePayment =
            requestedPaymentMethod === "Online" &&
            Boolean(req.body?.deferOnlinePayment);
        let initialPaymentStatus = isDeferredOnlinePayment ? "UnPaid" : "Paid";
        let paymentSummary = resolveOrderPaymentSummaryFields({
            requestedPaymentMethod,
            totalprice: billingResult.totalprice,
        });

        const { resolveNumericRegisterShiftId } = require("../../../OwnerPanel/Home/posregistershift-controller");
        const resolvedRegisterShiftId = await resolveNumericRegisterShiftId(ownerDbConnection, registershiftid);

        let newOrder = null;
        let newKotEntry = null;
        let kotDetailsList = [];
        let tableClaimed = false;
        let depositApplyResult = null;

        try {
            if (occupiedTableId) {
                const allowedPrevStatuses = tableWasOccupiedBySeated ? ["Available", "Occupied"] : ["Available"];
                const claimedTable = await TableModel.findOneAndUpdate(
                    { _id: occupiedTableId, availiblity: { $in: allowedPrevStatuses } },
                    { $set: { availiblity: "Occupied" } },
                    { new: true }
                );
                if (!claimedTable) {
                    if (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied) {
                        await finalizeOrRollbackOrderDiscounts({
                            ownerDbConnection,
                            couponPrep,
                            membershipPrep,
                            loyaltyPrep,
                            rollbackOnly: true,
                        }).catch(() => { });
                    }
                    return res.status(400).json({ message: "Table is currently occupied. Please select another table." });
                }
                tableClaimed = true;
            }

            if (hasMemberContext) {
                if (!cachedAdminDb) {
                    const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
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
                    customerPhone: resolvedPhone,
                    reqBody: req.body,
                    orderTotalBeforeTenders: billingResult.totalprice,
                    reservationDepositApplied: 0,
                    requestedPaymentMethod,
                    employeeId: employee.employeeid,
                    employeeName: employeeFullName,
                    channel: "employee_app",
                    redeemTenders: true,
                });
                if (tenderPrep.errorStatus) {
                    if (tableClaimed && occupiedTableId && !tableWasOccupiedBySeated) {
                        await TableModel.findByIdAndUpdate(occupiedTableId, { availiblity: "Available" }).catch(() => { });
                    }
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
                paymentmethodValue = paymentSummary.paymentmethod || requestedPaymentMethod;
                if (paymentSummary.coveredInFullBySplitTender) {
                    initialPaymentStatus = "Paid";
                }
                if (giftCardPrep.applied || walletPrep.applied) {
                    billingResult = calculateOrderBilling({
                        items: processedItems,
                        ordertype: isQuickOrder ? "Quick Order" : ordertype,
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
                    });
                }
            }

            kotDetailsList = await buildStationKotDetails({
                ownerDbConnection,
                ownerId: owner.ownerid,
                branchId: branchIdNum,
                processedItems,
                fiscalYearId: fiscalYear.fiscalyearid,
                now: orderCreatedAt,
                kotStatus,
            });

            newKotEntry = kotDetailsList[0] || {
                kotNo: 1,
                kotGeneratedAt: orderCreatedAt,
                kotItems: processedItems,
                kotStatus,
                kotstatusLogs: [
                    {
                        newkotStatus: kotStatus,
                        updatedAt: orderCreatedAt,
                    },
                ],
            };

            const ownerStatusLogs = isQuickOrder
                ? [
                    {
                        newStatus: "Completed",
                        updatedByEmployeeName: employeeFullName,
                        updatedAt: orderCreatedAt,
                    },
                    ...(initialPaymentStatus === "Paid"
                        ? [{
                            newStatus: "Payment Confirmed",
                            updatedByEmployeeName: employeeFullName,
                            updatedAt: orderCreatedAt,
                        }]
                        : []),
                ]
                : [
                    {
                        newStatus: "Pending",
                        updatedByEmployeeName: employeeFullName,
                        updatedAt: orderCreatedAt,
                    },
                ];

            newOrder = new OrderModel({
                ownerid: owner.ownerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                currencyid: branchData.currencyid,
                ...orderCustomerFields,
                employeeid: employee.employeeid,
                employeename: employeeFullName,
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
                ...(resolvedPhone ? { customerphone: String(resolvedPhone).trim() } : {}),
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
                taxes: billingResult.taxes,
                branchTaxes: billingResult.branchTaxes,
                orderTypeTaxes: billingResult.orderTypeTaxes,
                itemTaxes: billingResult.itemTaxes,
                totaltax: billingResult.totaltax,
                additionalCharges: billingResult.additionalCharges,
                specialDayCharges: billingResult.specialDayCharges,
                roundoff: billingResult.roundoff,
                roundoffAmount: billingResult.roundoffAmount,
                inclusiveTaxIncreasesPrice: billingResult.inclusiveTaxIncreasesPrice,
                taxApplicationMode: billingResult.taxApplicationMode,
                itemTaxOverridesBranch: billingResult.itemTaxOverridesBranch,
                itemTaxOverridesOrderType: billingResult.itemTaxOverridesOrderType,
                orderTypeTaxOverridesBranch: billingResult.orderTypeTaxOverridesBranch,
                areatabledetails,
                kotDetails: kotDetailsList,
                orderno: newOrderNo,
                ordertype: ordertype,
                ...deliveryLocationFields,
                orderstatus: orderStatus,
                paymentmethod: paymentmethodValue,
                paymentstatus: initialPaymentStatus,
                ...(initialPaymentStatus === "Paid"
                    ? buildSettlementAttributionFields({ employeeId: employee.employeeid, employeeName: employeeFullName })
                    : {}),
                currencysymbol: currencySymbol,
                currency,
                currencyposition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandseparator: branchData.thousandseparator,
                decimalseparator: branchData.decimalseparator,
                posstationid: posstationid ? Number(posstationid) : null,
                posstationname: posstationname ? String(posstationname) : "",
                registershiftid: resolvedRegisterShiftId,
                createdBy: "Cashier",
                createdByEmployeeId: employee.employeeid,
                createdByEmployeeName: employeeFullName,
                statusLogs: ownerStatusLogs,
                createdAt: orderCreatedAt,
                updatedAt: orderCreatedAt,
            });

            await newOrder.save();
            if (orderedNumericTableId) {
                const linkedReservations = await linkOrderToSeatedReservations({
                    ownerDbConnection,
                    branchId: branchIdNum,
                    tableIds: [orderedNumericTableId],
                    orderNo: newOrderNo,
                    updatedByRole: "Cashier",
                }).catch((linkErr) => {
                    console.warn("Unable to link Cashier order to seated reservation:", linkErr?.message || linkErr);
                    return [];
                });
                depositApplyResult = await applySeatedReservationDepositToOrder({
                    ownerDbConnection,
                    orderDoc: newOrder,
                    tableIds: [orderedNumericTableId],
                    branchSettingDoc: branchSetting,
                    seatedReservations: linkedReservations,
                    persistOrder: true,
                }).catch(() => null);
                if (initialPaymentStatus === "Paid" && depositApplyResult?.applied) {
                    await settleReservationDepositOnOrderPaid({
                        ownerDbConnection,
                        orderDoc: newOrder,
                        settledByName: employeeFullName,
                        branchSettingDoc: branchSetting,
                    }).catch(() => { });
                }
            }
            if (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied || giftCardPrep.applied || walletPrep.applied) {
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
                const { resolveAdminConnection } = require("../../../../utils/subscriptionModuleHelper");
                const { creditLoyaltyPointsIfEligible } = require("../../../../utils/rewardValidator");
                const { creditCashbackIfEligible } = require("../../../../utils/cashbackValidator");
                const earnAdminDb = cachedAdminDb || (await resolveAdminConnection(req).catch(() => null));
                await creditLoyaltyPointsIfEligible({
                    ownerDbConnection,
                    adminDb: earnAdminDb,
                    owner,
                    order: newOrder,
                }).catch((earnErr) => {
                    console.error("[LoyaltyEarn] Error crediting quick cashier order:", earnErr?.message || earnErr);
                });
                await creditCashbackIfEligible({
                    ownerDbConnection,
                    adminDb: earnAdminDb,
                    owner,
                    order: newOrder,
                }).catch((cbErr) => {
                    console.error("[CashbackEarn] Error crediting quick cashier order:", cbErr?.message || cbErr);
                });
            }
        } catch (orderSaveErr) {
            if (tableClaimed && occupiedTableId && !tableWasOccupiedBySeated) {
                await TableModel.findByIdAndUpdate(occupiedTableId, { availiblity: "Available" }).catch(() => { });
            }
            if (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied || giftCardPrep.applied || walletPrep.applied) {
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
        try {
            const { deductInventoryForKotItems } = require("../../../../controllers/OwnerPanel/Inventory/inventory-deduction-helper");
            for (let i = 0; i < kotDetailsList.length; i++) {
                const kEntry = kotDetailsList[i];
                const deductResult = await deductInventoryForKotItems(
                    ownerDbConnection,
                    owner.ownerid,
                    branchIdNum,
                    kEntry.kotItems,
                    newOrderNo,
                    kEntry.kotNo,
                    req.db,
                    { fiscalyearid: fiscalYear.fiscalyearid }
                );
                if (deductResult && deductResult.success) {
                    await OrderModel.updateOne(
                        { _id: newOrder._id },
                        { $set: { inventoryDeducted: true, [`kotDetails.${i}.inventoryDeducted`]: true, [`kotDetails.${i}.kotItems`]: kEntry.kotItems } }
                    );
                }
            }
        } catch (invErr) {
            console.error("Inventory deduction error in Cashier Order:", invErr);
        }

        let customerOrder = null;
        if (!isQuickOrder && customer) {
            const customerDbConnection = getCustomerDBConnection();
            const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

            customerOrder = await new CustomerOrderModel({
                customerid: customer.customerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                ordertype,
                ...deliveryLocationFields,
                orderno: newOrderNo,
                ownerid: owner.ownerid,
                branchid: branchIdNum,
                employeeid: employee.employeeid,
                employeename: employeeFullName,
                businessid: branchData.businessid,
                branchname: branchData.branchname,
                businessname: branchData.businessname,
                areatabledetails,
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
                taxes: billingResult.taxes,
                branchTaxes: billingResult.branchTaxes,
                orderTypeTaxes: billingResult.orderTypeTaxes,
                itemTaxes: billingResult.itemTaxes,
                totaltax: billingResult.totaltax,
                additionalCharges: billingResult.additionalCharges,
                specialDayCharges: billingResult.specialDayCharges,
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
                paymentmethod: paymentmethodValue,
                paymentstatus: initialPaymentStatus,
                createdBy: "Cashier",
                createdByEmployeeId: employee.employeeid,
                createdByEmployeeName: employeeFullName,
                statusLogs: [
                    {
                        newStatus: "Pending",
                        updatedByEmployeeName: employeeFullName,
                        updatedAt: orderCreatedAt,
                    },
                ],
                createdAt: orderCreatedAt,
                updatedAt: orderCreatedAt,
            }).save();
        }

        if (!isQuickOrder && customer) {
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
                customerOrder,
                owner,
                ownerDbConnection,
                customerDb: resolvedCustomerDb || getCustomerDBConnection(),
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on cashier order creation:", notifyErr.message || notifyErr);
            });
        }

        if (!isQuickOrder) {
            notifyBranchStaffOnOpenKot({
                owner,
                order: newOrder,
                actorEmployeeId: employee.employeeid,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying kitchen on cashier order creation:", notifyErr.message || notifyErr);
            });

            const totalItemCount = processedItems.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
            const customerFullName = customer
                ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || "Customer"
                : (newOrder.customername || "Walk-in Customer");
            notifyBranchStaffOnNewOrder(owner, {
                orderId: newOrder._id,
                orderNo: newOrderNo,
                kotNo: newKotEntry.kotNo,
                orderType: ordertype,
                tableNo: newOrder.areatabledetails?.[0]?.tables?.[0]?.tableno || "",
                branchId: branchIdNum,
                branchName: branchData.branchname || "",
                customerName: customerFullName,
                customerPhone: customer?.phone || newOrder.customerphone || "",
                totalPrice: billingResult.totalprice,
                currencySymbol: currencySymbol || branchData.currencysymbol || "$",
                currencyPosition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandSeparator: branchData.thousandseparator,
                decimalSeparator: branchData.decimalseparator,
                paymentMethod: paymentmethodValue,
                paymentStatus: initialPaymentStatus,
                itemCount: totalItemCount,
                actorEmployeeId: employee.employeeid,
            }, {
                ownerDbConnection,
                employeeDbConnection,
                includeCashiers: false,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on cashier order:", notifyErr.message || notifyErr);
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
            message: isQuickOrder
                ? "Cashier sale recorded successfully"
                : "Order created successfully",
            order: newOrder,
            ...(customerOrder && { customerOrder }),
            ...(excessRefundPrompt ? { depositExcessRefundPrompt: excessRefundPrompt } : {}),
            recordedBy: employeeFullName,
        });
    } catch (error) {
        console.log("Error creating cashier order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { add_order };