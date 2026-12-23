const { calculateOrderBilling, recalculateOrderBilling } = require("../../../../utils/orderBillingRecalculator");
const { resolveAuthoritativeOrderPricing } = require("../../../../utils/catalogPriceResolver");
const { validateUnlimitedDealOrder } = require("../../../../utils/dealValidation");
const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const Order = require("../../../../models/Owner/Home/Order-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../../src/employeeDB");
const Customer = require("../../../../models/UserType/customer-model");
const Employee = require("../../../../models/UserType/employee-model");
const CustomerOrderSchema = require("../../../../models/Customer/Order/order-model");
const OwnerCustomerSchema = require("../../../../models/Owner/Main/customer-model");
const FiscalYear = require("../../../../models/Owner/System/Setting/fiscalyear-model");
const mongoose = require("mongoose");
const { parseFiscalBoundaryUtc } = require("../../../../utils/parseFiscalBoundaryUtc");
const { getPublicErrorPayload } = require("../../../../middlewares/securityMiddleware");
const { getNextSequence } = require("../../../../utils/atomicCounterHelper");
const {
    notifyBranchStaffOnNewOrder,
    notifyBranchStaffOnOpenKot,
    notifyCustomerOnOrderItemsAdded,
    notifyCustomerOnPosOrderCreated,
    notifyStaffOnOrderItemsAdded,
} = require("../../../../utils/fcmNotificationService");
const { buildStationKotDetails } = require("../../../../utils/kotStationRouterHelper");
const {
    validateTablesForOrder,
    linkOrderToSeatedReservations,
} = require("../../../../utils/reservationAssignmentHelper");
const {
    applySeatedReservationDepositToOrder,
    recomputeLinkedReservationDepositOnOrder,
} = require("../../../../utils/reservationDepositHelper");
const {
    parseOptionalEmployeeId,
    computeOrderTotalDiscount,
} = require("../../../../utils/orderAttributionHelper");

const add_order = async (req, res) => {
    const { employeeid, branchid, ownerid } = req.params;
    const {
        currency,
        currencySymbol,
        items,
        tableid,
        customerid,
        fullMobileNumber,
        ordertype
    } = req.body;

    const dealValidation = validateUnlimitedDealOrder({
        items,
        ordertype,
        isQuickOrder: false,
        hasTable: Boolean(tableid),
    });
    if (!dealValidation.isValid) {
        return res.status(400).json({ message: dealValidation.message });
    }

    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const EmployeeModel = Employee(employeeDbConnection);
        const employee = await EmployeeModel.findOne({ _id: employeeid });
        if (!employee) {
            console.log("Employee not found in the employee database.");
            return res.status(404).json({ message: "Employee not found in the employee database." });
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        let customer = null;
        let isNewCustomer = false;

        if (customerid) customer = await CustomerModel.findOne({ customerid: customerid });
        if (!customer && fullMobileNumber) {
            const normalizedPhone = String(fullMobileNumber).trim();
            customer = await CustomerModel.findOne({ phone: normalizedPhone });
            if (!customer) {
                const digitsOnly = normalizedPhone.replace(/\D/g, "");
                if (digitsOnly) {
                    customer = await CustomerModel.findOne({
                        phone: { $in: [digitsOnly, `+${digitsOnly}`] },
                    });
                }
            }
        }

        if (!customer) {
            isNewCustomer = true;

            const nextCustomerId = await getNextSequence(
                CustomerModel.db,
                "customerid:global",
                { seedModel: CustomerModel, seedField: "customerid" }
            );

            const newCustomer = new CustomerModel({
                customerid: nextCustomerId,
                customerfirstname: "Guest",
                customerlastname: "Customer",
                phone: fullMobileNumber || "0000000000",
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newCustomer.save();
            customer = newCustomer;
        }

        const owner = await Owner(req.db).findOne({ ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const TableModel = ownerDbConnection.model("Table", Table);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const branchData = await BranchModel.findOne({ branchid });
        if (!branchData) return res.status(404).json({ message: "Branch not found" });

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchData.branchid,
            businessid: branchData.businessid
        }).lean() || await BranchSettingModel.findOne({ branchid: branchData.branchid }).lean();

        let table = null;
        if (tableid) {
            table = await TableModel.findOne({ _id: tableid });
            if (!table) return res.status(404).json({ message: "Table No. not found. Please Scan the Table Qr Code" });
            const tableValidation = await validateTablesForOrder({
                ownerDbConnection,
                branchId: branchid,
                tables: [table],
            });
            if (!tableValidation.ok) {
                return res.status(400).json({ message: tableValidation.message });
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

        const branchIdNum = Number(branchid);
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

                const processedItems = items.map(item => {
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
                .filter(addon => addon.selected === true || addon.selected === undefined)
                .map(addon => {
                    const addonPrice = parseFloat(addon.price || addon.addonprice || 0);
                    return {
                        addonid: addon.addonid != null ? Number(addon.addonid) : (addon.id != null ? Number(addon.id) : undefined),
                        addonname: addon.addonname || addon.name,
                        addonprice: addonPrice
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
                itemStatus: "Pending",
                itemstatusLogs: [{
                    newitemStatus: "Pending",
                    updatedAt: new Date().toISOString()
                }]
            };
        });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const catalogItems = await ItemModel.find().lean();

        const pricingCheck = await resolveAuthoritativeOrderPricing({
            ownerDbConnection,
            branchId: branchid,
            branchSetting,
            processedItems,
            catalogItems,
            ordertype,
            decimalPlaces,
        });
        if (pricingCheck.errorStatus) {
            return res.status(pricingCheck.errorStatus).json({ message: pricingCheck.errorMessage });
        }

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
        } = require("../../../../utils/orderCouponHelper");
        const resolvedPhone = customer?.phone || fullMobileNumber || "";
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
                orderType: ordertype,
                channel: req.body.channel || "employee_app",
                subtotalprice: baseBilling.subtotalprice,
                items: processedItems,
                branchSetting,
                reqBody: req.body,
                customerId: customer?.customerid ?? null,
                customerName: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim(),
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

        const employeeFullName = employee.employeefirstname + " " + employee.employeelastname;
        const requestedPm = req.body.paymentmethod || req.body.paymentMethod || "Cash";
        let paymentSummary = resolveOrderPaymentSummaryFields({
            requestedPaymentMethod: requestedPm,
            totalprice: discountedBilling.totalprice,
        });

        if (hasMemberContext) {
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
                orderTotalBeforeTenders: discountedBilling.totalprice,
                reservationDepositApplied: 0,
                requestedPaymentMethod: requestedPm,
                employeeId: employee.employeeid,
                employeeName: employeeFullName,
                channel: "employee_app",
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

        const resolvedPaymentMethod = (giftCardPrep.applied || walletPrep.applied) ? paymentSummary.paymentmethod : "Cash";
        const initialPaymentStatus = paymentSummary.coveredInFullBySplitTender ? "Paid" : "UnPaid";

        const areatabledetails = table
            ? [
                {
                    areaid: table.areaid,
                    areaname: table.areaname,
                    tables: [
                        {
                            tableid: table.tableid,
                            tableno: table.tableno
                        }
                    ]
                }
            ]
            : [];

        let newOrder = null;
        let newKotEntry = null;
        let kotDetailsList = [];

        try {
            const now = new Date().toISOString();
            kotDetailsList = await buildStationKotDetails({
                ownerDbConnection,
                ownerId: owner.ownerid,
                branchId: Number(branchid),
                processedItems,
                fiscalYearId: fiscalYear.fiscalyearid,
                now,
                kotStatus: "Open",
            });

            newKotEntry = kotDetailsList[0] || {
                kotNo: 1,
                kotGeneratedAt: now,
                kotItems: processedItems,
                kotStatus: "Open",
                kotstatusLogs: [{
                    newkotStatus: "Open",
                    updatedAt: now
                }]
            };

            newOrder = new OrderModel({
                ownerid: owner.ownerid,
                fiscalyearid: fiscalYear.fiscalyearid,
                customerid: customer.customerid,
                customername: customer.customerfirstname + " " + customer.customerlastname,
                employeeid: employee.employeeid,
                employeename: employeeFullName,
                branchid: branchid,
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
                taxApplicationMode: billingResult.taxApplicationMode,
                inclusiveTaxIncreasesPrice: billingResult.inclusiveTaxIncreasesPrice,
                itemTaxOverridesBranch: billingResult.itemTaxOverridesBranch,
                itemTaxOverridesOrderType: billingResult.itemTaxOverridesOrderType,
                orderTypeTaxOverridesBranch: billingResult.orderTypeTaxOverridesBranch,
                areatabledetails,
                kotDetails: kotDetailsList,
                orderno: newOrderNo,
                ordertype,
                orderstatus: "Pending",
                paymentmethod: resolvedPaymentMethod,
                paymentstatus: initialPaymentStatus,
                currencysymbol: currencySymbol,
                currency,
                currencyposition: branchData.currencyposition,
                decimal: branchData.decimal,
                thousandseparator: branchData.thousandseparator,
                decimalseparator: branchData.decimalseparator,
                createdBy: "Waiter",
                createdByEmployeeId: employee.employeeid,
                createdByEmployeeName: employeeFullName,
                statusLogs: [
                    {
                        newStatus: "Pending",
                        updatedAt: new Date().toISOString()
                    }
                ],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newOrder.save();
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
        } catch (orderSaveErr) {
            if (couponPrep.applied || membershipPrep.applied || loyaltyPrep.applied || giftCardPrep.applied || walletPrep.applied) {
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
        try {
            const { deductInventoryForKotItems } = require("../../../../controllers/OwnerPanel/Inventory/inventory-deduction-helper");
            for (let i = 0; i < kotDetailsList.length; i++) {
                const kEntry = kotDetailsList[i];
                const deductResult = await deductInventoryForKotItems(
                    ownerDbConnection,
                    owner.ownerid,
                    Number(branchid),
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
            console.error("Inventory deduction error in Waiter Order:", invErr);
        }

        if (table) {
            await TableModel.findByIdAndUpdate(tableid, { availiblity: "Occupied" });
            if (table.tableid) {
                const linkedReservations = await linkOrderToSeatedReservations({
                    ownerDbConnection,
                    branchId: branchid,
                    tableIds: [Number(table.tableid)],
                    orderNo: newOrderNo,
                    updatedByRole: "Waiter",
                }).catch((linkErr) => {
                    console.warn("Unable to link Waiter order to seated reservation:", linkErr?.message || linkErr);
                    return [];
                });
                await applySeatedReservationDepositToOrder({
                    ownerDbConnection,
                    orderDoc: newOrder,
                    tableIds: [Number(table.tableid)],
                    branchSettingDoc: branchSetting,
                    seatedReservations: linkedReservations,
                    persistOrder: true,
                }).catch(() => {});
            }
        }

        const customerOrderData = {
            customerid: customer.customerid,
            fiscalyearid: fiscalYear.fiscalyearid,
            ordertype,
            orderno: newOrderNo,
            ownerid: owner.ownerid,
            branchid: branchid,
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
            taxApplicationMode: billingResult.taxApplicationMode,
            inclusiveTaxIncreasesPrice: billingResult.inclusiveTaxIncreasesPrice,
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
            orderstatus: "Pending",
            paymentmethod: resolvedPaymentMethod,
            paymentstatus: initialPaymentStatus,
            createdBy: "Waiter",
            createdByEmployeeId: employee.employeeid,
            createdByEmployeeName: employeeFullName,
            statusLogs: [
                {
                    newStatus: "Pending",
                    updatedAt: new Date().toISOString()
                }
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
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
            console.error("[Notification] Error notifying customer on waiter order creation:", notifyErr.message || notifyErr);
        });

        notifyBranchStaffOnOpenKot({
            owner,
            order: newOrder,
            actorEmployeeId: employee.employeeid,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying kitchen on waiter order creation:", notifyErr.message || notifyErr);
        });

        const totalItemCount = processedItems.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
        const customerFullName = `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() || "Customer";
        notifyBranchStaffOnNewOrder(owner, {
            orderId: newOrder._id,
            orderNo: newOrderNo,
            kotNo: newKotEntry.kotNo,
            orderType: ordertype,
            tableNo: table?.tableno || "",
            branchId: branchData.branchid ?? Number(branchid),
            branchName: branchData.branchname || "",
            customerName: customerFullName,
            customerPhone: customer.phone || "",
            totalPrice: billingResult.totalprice,
            currencySymbol: currencySymbol || branchData.currencysymbol || "$",
            currencyPosition: branchData.currencyposition,
            decimal: branchData.decimal,
            thousandSeparator: branchData.thousandseparator,
            decimalSeparator: branchData.decimalseparator,
            paymentMethod: "",
            paymentStatus: "UnPaid",
            itemCount: totalItemCount,
            actorEmployeeId: employee.employeeid,
        }, {
            ownerDbConnection,
            employeeDbConnection,
            includeCashiers: true,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on waiter order:", notifyErr.message || notifyErr);
        });

        return res.status(201).json({
            message: isNewCustomer
                ? "Order created successfully. New customer account created."
                : "Order created successfully by waiter",
            order: newOrder,
            customerOrder: newCustomerOrder,
            isNewCustomer: isNewCustomer,
            customerDetails: {
                customerid: customer.customerid,
                customername: customer.customerfirstname + " " + customer.customerlastname,
                phone: customer.phone
            }
        });

    } catch (error) {
        console.log("Error creating order:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const update_order = async (req, res) => {
    const { employeeid, branchid, ownerid, orderNo, customerid: paramCustomerId } = req.params;
    const { items: newItems, customerid: bodyCustomerId } = req.body;
    const customerid = paramCustomerId || bodyCustomerId;

    try {
        await connectEmployeeDB();
        const employeeDbConnection = getEmployeeDBConnection();
        if (!employeeDbConnection) return res.status(500).json({ message: "Failed to connect to employee database." });

        const EmployeeModel = Employee(employeeDbConnection);
        const employee = await EmployeeModel.findOne({ _id: employeeid });
        if (!employee) {
            console.log("Employee not found in the employee database.");
            return res.status(404).json({ message: "Employee not found in the employee database." });
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        let customer = null;
        if (customerid) {
            customer = await CustomerModel.findOne({ customerid: customerid });
        }

        const owner = await Owner(req.db).findOne({ ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const branchData = await BranchModel.findOne({ branchid });
        if (!branchData) return res.status(404).json({ message: "Branch not found for decimal settings." });

        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const branchSetting = await BranchSettingModel.findOne({
            branchid: branchData.branchid,
            businessid: branchData.businessid
        }).lean() || await BranchSettingModel.findOne({ branchid: branchData.branchid }).lean();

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

        const existingOrder = await OrderModel.findOne({ ownerid: owner.ownerid, branchid: branchid, orderno: orderNo, fiscalyearid: fiscalYear.fiscalyearid });
        if (!existingOrder) return res.status(404).json({ message: `Order with number ${orderNo} not found for this branch and active fiscal year.` });

        const dealValidation = validateUnlimitedDealOrder({
            items: newItems,
            ordertype: existingOrder.ordertype,
            isQuickOrder: false,
            hasTable: Array.isArray(existingOrder.areatabledetails) && existingOrder.areatabledetails.length > 0,
        });
        if (!dealValidation.isValid) {
            return res.status(400).json({ message: dealValidation.message });
        }

        const decimalPlaces = branchData.decimal || 2;
        const processedNewItems = (newItems || []).map(item => {
            const newItemId = new mongoose.Types.ObjectId();
            const itemPrice = parseFloat(item.price || 0).toFixed(decimalPlaces);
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
            const baseLineAmount = scaleEmbeddedPrice !== null ? scaleEmbeddedPrice : (parseFloat(itemPrice) * itemQuantity);
            const itemAmount = baseLineAmount.toFixed(decimalPlaces);

            const selectedAddons = (item.addons || [])
                .filter(addon => addon.selected === true)
                .map(addon => {
                    const addonPrice = parseFloat(addon.price || 0).toFixed(decimalPlaces);
                    return { addonname: addon.addonname, addonprice: parseFloat(addonPrice) };
                });

            const addonMultiplier = pricingMode === "weight" ? 1 : itemQuantity;
            const itemAddonsTotal = selectedAddons.reduce((sum, addon) => sum + addon.addonprice * addonMultiplier, 0);

            const itemTaxes = Array.isArray(item.taxes) ? item.taxes : [];
            const appliedTaxes = Array.isArray(item.appliedTaxes) ? item.appliedTaxes : [];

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
                itemId: item.itemId || item.id || item._id || (resolvedItemId != null ? String(resolvedItemId) : ""),
                itemid: resolvedItemId,
                menuid: resolvedMenuId,
                itemname: item.name || item.itemname,
                isDeal,
                dealsbundlesid: dealsbundlesidNum,
                bundletype: item.bundletype || item.bundleType || (rawBundleItems.length > 0 ? "Combo" : undefined),
                bundleItems: mappedBundleItems,
                itemtype: item.itemtype || item.itemType || "Veg",
                qty: itemQuantity,
                price: parseFloat(itemPrice),
                pricingMode,
                weightUnit,
                scannedBarcode,
                scaleEmbeddedPrice,
                amount: parseFloat(itemAmount) + parseFloat(itemAddonsTotal.toFixed(decimalPlaces)),
                addons: selectedAddons,
                taxes: itemTaxes,
                appliedTaxes: appliedTaxes,
                specialInstructions: item.specialInstructions || "",
                itemStatus: "Pending",
                itemstatusLogs: [{
                    newitemStatus: "Pending",
                    updatedAt: new Date().toISOString()
                }]
            };
        });

        const ItemModel = ownerDbConnection.model("Item", Item);
        const catalogItems = await ItemModel.find().lean();

        const newItemsPricingCheck = await resolveAuthoritativeOrderPricing({
            ownerDbConnection,
            branchId: branchid,
            branchSetting,
            processedItems: processedNewItems,
            catalogItems,
            ordertype: existingOrder?.ordertype || "",
            decimalPlaces,
        });
        if (newItemsPricingCheck.errorStatus) {
            return res.status(newItemsPricingCheck.errorStatus).json({ message: newItemsPricingCheck.errorMessage });
        }
        processedNewItems.forEach((it) => {
            const addonsSum = Array.isArray(it.addons)
                ? it.addons.reduce((s, a) => s + (Number(a.addonprice ?? a.price) || 0) * (Number(a.quantity ?? 1) || 1), 0)
                : 0;
            const unitBase = it.pricingMode === "weight" && Number(it.scaleEmbeddedPrice) > 0
                ? Number(it.scaleEmbeddedPrice)
                : (Number(it.price) || 0) * (Number(it.qty) || 1);
            it.amount = Number((unitBase + addonsSum).toFixed(decimalPlaces));
        });

        const now = new Date().toISOString();
        const newKotEntries = await buildStationKotDetails({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branchId: Number(branchid),
            processedItems: processedNewItems,
            fiscalYearId: existingOrder.fiscalyearid || fiscalYear.fiscalyearid,
            now,
            kotStatus: "Open",
        });

        const newKotEntry = newKotEntries[0] || {
            kotNo: 1,
            kotGeneratedAt: now,
            kotItems: processedNewItems,
            kotStatus: "Open",
            kotstatusLogs: [{
                newkotStatus: "Open",
                updatedAt: now
            }]
        };

        existingOrder.items = [...(existingOrder.items || []), ...processedNewItems];
        existingOrder.kotDetails = [...(existingOrder.kotDetails || []), ...newKotEntries];

        recalculateOrderBilling(existingOrder, branchSetting, branchData, req.body, decimalPlaces, catalogItems);
        await recomputeLinkedReservationDepositOnOrder({
            ownerDbConnection,
            orderDoc: existingOrder,
            branchSettingDoc: branchSetting,
        }).catch(() => {});

        existingOrder.updatedAt = new Date().toISOString();
        const newStatusLogEntry = {
            newStatus: "Items Added by Waiter",
            updatedAt: new Date().toISOString()
        };
        existingOrder.statusLogs = [...(existingOrder.statusLogs || []), newStatusLogEntry];

        try {
            await existingOrder.save();
        } catch (ownerSaveError) {
            console.log("Failed to save owner's order:", ownerSaveError);
            return res.status(500).json(getPublicErrorPayload(ownerSaveError, "Failed to update owner's order."));
        }

        const updateCustomerName = existingOrder.customername
            || (customer ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() : "")
            || "Customer";

        for (const kEntry of newKotEntries) {
            notifyStaffOnOrderItemsAdded(owner, {
                orderId: existingOrder._id,
                orderNo,
                kotNo: kEntry.kotNo,
                branchId: branchData.branchid ?? Number(branchid),
                orderType: existingOrder.ordertype,
                tableNo: existingOrder.areatabledetails?.[0]?.tables?.[0]?.tableno || "",
                customerName: updateCustomerName,
                itemCount: (kEntry.kotItems || []).reduce((sum, item) => sum + (Number(item.qty) || 1), 0),
                assignedWaiterId: existingOrder.createdBy === "Waiter" ? existingOrder.createdByEmployeeId : null,
                actorEmployeeId: employee.employeeid,
            }, {
                ownerDbConnection,
                employeeDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on waiter order update:", notifyErr.message || notifyErr);
            });
        }

        try {
            const { deductInventoryForKotItems } = require("../../../../controllers/OwnerPanel/Inventory/inventory-deduction-helper");
            const startIndex = (existingOrder.kotDetails || []).length - newKotEntries.length;
            for (let i = 0; i < newKotEntries.length; i++) {
                const kEntry = newKotEntries[i];
                const kotIndex = startIndex + i;
                const deductResult = await deductInventoryForKotItems(
                    ownerDbConnection,
                    owner.ownerid,
                    Number(branchid),
                    kEntry.kotItems,
                    orderNo,
                    kEntry.kotNo,
                    req.db,
                    { fiscalyearid: existingOrder.fiscalyearid || (fiscalYear && fiscalYear.fiscalyearid) }
                );
                if (deductResult && deductResult.success) {
                    await OrderModel.updateOne(
                        { _id: existingOrder._id },
                        { $set: { [`kotDetails.${kotIndex}.inventoryDeducted`]: true, [`kotDetails.${kotIndex}.kotItems`]: kEntry.kotItems } }
                    );
                }
            }
        } catch (invErr) {
            console.error("Inventory deduction error in Waiter Order Update:", invErr);
        }

        let existingCustomerOrder = null;
        try {
            const custQuery = customer
                ? { customerid: customer.customerid, branchid: existingOrder.branchid, fiscalyearid: existingOrder.fiscalyearid, orderno: orderNo }
                : { branchid: existingOrder.branchid, fiscalyearid: existingOrder.fiscalyearid, orderno: orderNo };
            existingCustomerOrder = await CustomerOrderModel.findOne(custQuery);

            if (!existingCustomerOrder) {
                console.log(`Warning: Customer order for orderNo ${orderNo} not found. Owner's order updated.`);
                return res.status(200).json({ message: "Order updated successfully in owner's system, but customer order was not found. Please check logs for reconciliation." });
            }
            existingCustomerOrder.items = [...(existingCustomerOrder.items || []), ...processedNewItems];
            const { syncBillingFieldsToCustomerOrder } = require("../../../../utils/orderCouponHelper");
            syncBillingFieldsToCustomerOrder(existingOrder, existingCustomerOrder);
            existingCustomerOrder.updatedAt = new Date().toISOString();

            const customerNewStatusLogEntry = {
                newStatus: "Items Added",
                updatedAt: new Date().toISOString()
            };
            existingCustomerOrder.statusLogs = [...(existingCustomerOrder.statusLogs || []), customerNewStatusLogEntry];

            await existingCustomerOrder.save();

            notifyCustomerOnOrderItemsAdded({
                order: existingOrder,
                customer,
                customerOrder: existingCustomerOrder,
                addedItems: processedNewItems,
                kotNo: newKotEntry.kotNo,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on waiter order items added:", notifyErr.message || notifyErr);
            });

            return res.status(200).json({ message: "Order updated successfully with new items" });

        } catch (customerSaveError) {
            console.log("Failed to save customer's order:", customerSaveError);
            return res.status(200).json({ message: "Order updated successfully in owner's system, but failed to update customer order. Reconciliation needed." });
        }

    } catch (error) {
        console.log("Error updating order (overall catch):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    add_order,
    update_order
};
