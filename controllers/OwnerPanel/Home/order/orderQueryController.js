const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const { calculateOrderBilling } = require("../../../../utils/orderBillingRecalculator");
const moment = require("moment-timezone");
const { paginateQuery } = require("../../../../utils/paginationHelper");
const {
    deduplicateConsecutiveStatusLogs,
    syncCustomerOrderCancellation,
} = require("../../../../utils/ownerOrderServiceHelper");
const { resolveOrderFinancialSummary } = require("../../../../utils/orderDiscountSummary");
const { computeItemRegularAmount } = require("./orderSharedHelper");

/**
 * Restore full item amounts, billing totals, and refund records on Paid / Cancelled orders when stale.
 */
const reconcilePaidOrCancelledOrderDetail = async ({
    ownerDbConnection,
    order,
    isPaidOrder,
    isOrderCancelled,
}) => {
    let calculatedRefundAmount = Number(order.refundAmount) || 0;
    let calculatedRefundDetails = Array.isArray(order.refundDetails) ? [...order.refundDetails] : [];

    if (!isPaidOrder && !isOrderCancelled) {
        return { calculatedRefundAmount, calculatedRefundDetails };
    }

    let orderNeedsSave = false;
    const dec = Number(order.decimal) || 2;
    let fullItemsSubtotal = 0;
    let anyItemZeroed = false;

    (order.kotDetails || []).forEach((kot) => {
        (kot.kotItems || []).forEach((item) => {
            const regularAmount = computeItemRegularAmount(item, dec);
            if (!item.amount || Number(item.amount) === 0) {
                item.amount = regularAmount;
                anyItemZeroed = true;
                orderNeedsSave = true;
            }
            fullItemsSubtotal += Number(item.amount) || regularAmount;
        });
    });

    fullItemsSubtotal = parseFloat(fullItemsSubtotal.toFixed(dec));

    if (anyItemZeroed || (Number(order.subtotalprice || 0) < fullItemsSubtotal - 0.01) || !order.totalprice || Number(order.totalprice) === 0) {
        try {
            const Branch = require("../../../../models/Owner/Main/branch-model");
            const BranchSetting = require("../../../../models/Owner/Main/branchsetting-model");
            const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
            const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

            const branchData = (await BranchModel.findOne({ branchid: order.branchid }).lean()) || {};
            const branchSetting = (await BranchSettingModel.findOne({ branchid: order.branchid }).lean()) || {};
            const ItemModel = ownerDbConnection.model("Item", Item);
            const catalogItems = await ItemModel.find().lean();

            const allItems = (order.kotDetails || []).flatMap((k) => k.kotItems || []);
            if (allItems.length > 0) {
                const billingResult = calculateOrderBilling({
                    items: allItems,
                    ordertype: order.ordertype || "Dine-in",
                    branchSetting,
                    branchData,
                    existingOrder: order,
                    catalogItems,
                    decimalPlaces: dec,
                });

                order.subtotalprice = billingResult.subtotalprice;
                order.taxes = billingResult.taxes;
                order.branchTaxes = billingResult.branchTaxes;
                order.orderTypeTaxes = billingResult.orderTypeTaxes;
                order.itemTaxes = billingResult.itemTaxes;
                order.totaltax = billingResult.totaltax;
                order.additionalCharges = billingResult.additionalCharges;
                order.specialDayCharges = billingResult.specialDayCharges;
                order.roundoff = billingResult.roundoff;
                order.roundoffAmount = billingResult.roundoffAmount;
                order.totalprice = billingResult.totalprice;
                orderNeedsSave = true;
            }
        } catch (calcErr) {
            console.log("Error recalculating full billing for paid/cancelled order:", calcErr);
            if (!order.subtotalprice || Number(order.subtotalprice) < fullItemsSubtotal - 0.01) {
                order.subtotalprice = fullItemsSubtotal;
                orderNeedsSave = true;
            }
        }
    }

    if (isPaidOrder) {
        if (isOrderCancelled) {
            const fullTotalPrice = Number(order.totalprice) || 0;
            if (fullTotalPrice > 0 && calculatedRefundAmount < fullTotalPrice - 0.01) {
                calculatedRefundAmount = fullTotalPrice;
                calculatedRefundDetails = [{
                    refundType: "order",
                    amount: fullTotalPrice,
                    reason: order.cancelreason || "",
                    refundedBy: order.cancelledby || "",
                    refundedAt: order.cancelledat || order.updatedAt,
                }];
                orderNeedsSave = true;
            }
        } else {
            let computedCancelledItemsTotal = 0;
            const computedDetails = [];

            (order.kotDetails || []).forEach((kot) => {
                const isKotCancelled = kot.kotStatus === "Cancelled";
                (kot.kotItems || []).forEach((item) => {
                    if (isKotCancelled || item.itemStatus === "Cancelled") {
                        const itemQty = Number(item.qty ?? item.quantity) || 1;
                        const itemAmt = computeItemRegularAmount(item, dec);

                        computedCancelledItemsTotal += itemAmt;
                        computedDetails.push({
                            refundType: isKotCancelled ? "kot" : "item",
                            itemId: String(item._id || item.itemid || ""),
                            itemname: item.itemname || "",
                            kotNo: Number(kot.kotNo),
                            qty: itemQty,
                            amount: itemAmt,
                            reason: item.cancelreason || kot.cancelreason || "",
                            refundedBy: item.cancelledby || kot.cancelledby || "",
                            refundedAt: item.cancelledat || kot.cancelledat || order.updatedAt,
                        });
                    }
                });
            });

            computedCancelledItemsTotal = parseFloat(computedCancelledItemsTotal.toFixed(dec));
            if (computedCancelledItemsTotal > 0 && (calculatedRefundAmount < computedCancelledItemsTotal - 0.01 || calculatedRefundDetails.length === 0)) {
                calculatedRefundAmount = computedCancelledItemsTotal;
                calculatedRefundDetails = computedDetails;
                orderNeedsSave = true;
            }
        }
    } else {
        calculatedRefundAmount = 0;
        calculatedRefundDetails = [];
        if (Number(order.refundAmount) > 0 || (Array.isArray(order.refundDetails) && order.refundDetails.length > 0)) {
            order.refundAmount = 0;
            order.refundDetails = [];
            orderNeedsSave = true;
        }
    }

    if (orderNeedsSave) {
        order.refundAmount = calculatedRefundAmount;
        order.refundDetails = calculatedRefundDetails;
        order.markModified("kotDetails");
        order.markModified("taxes");
        order.markModified("additionalCharges");
        order.markModified("subtotalprice");
        order.markModified("totaltax");
        order.markModified("totalprice");
        order.markModified("refundAmount");
        order.markModified("refundDetails");
        await order.save().catch((e) => console.log("Error saving restored full paid order:", e));

        syncCustomerOrderCancellation({
            order,
            trimmedReason: order.cancelreason || "",
            actor: order.cancelledby || "System",
            now: new Date().toISOString(),
            allKotsCancelled: isOrderCancelled,
        }).catch((err) => console.log("Error syncing restored full paid order to CustomerDB:", err));
    }

    return { calculatedRefundAmount, calculatedRefundDetails };
};

/**
 * Consolidate order-level / branch / orderType / item-level taxes for display.
 */
const buildCombinedOrderTaxes = (order) => {
    const isAllCancelled =
        order.orderstatus === "Cancelled" ||
        (Array.isArray(order.kotDetails) && order.kotDetails.length > 0 &&
            order.kotDetails.every((k) =>
                k.kotStatus === "Cancelled" ||
                (Array.isArray(k.kotItems) && k.kotItems.every((i) => i.itemStatus === "Cancelled"))
            )
        );

    let combinedTaxes = (order.taxes || []).map((t) => (typeof t.toObject === "function" ? t.toObject() : t));
    if (combinedTaxes.length === 0) {
        const branch = (order.branchTaxes || []).map((t) => (typeof t.toObject === "function" ? t.toObject() : t));
        const orderType = (order.orderTypeTaxes || []).map((t) => (typeof t.toObject === "function" ? t.toObject() : t));
        const itemLvl = (order.itemTaxes || []).map((t) => (typeof t.toObject === "function" ? t.toObject() : t));
        combinedTaxes = [...branch, ...orderType, ...itemLvl];
    }

    if (combinedTaxes.length === 0 && Array.isArray(order.kotDetails)) {
        const itemTaxMap = new Map();
        for (const kot of order.kotDetails) {
            if (!isAllCancelled && kot.kotStatus === "Cancelled") continue;
            for (const item of kot.kotItems || []) {
                if (!isAllCancelled && item.itemStatus === "Cancelled") continue;
                const itemTaxesList = (item.appliedTaxes && item.appliedTaxes.length > 0)
                    ? item.appliedTaxes
                    : (item.taxes || []);
                for (const t of itemTaxesList) {
                    const taxObj = typeof t.toObject === "function" ? t.toObject() : t;
                    if (!taxObj || !taxObj.taxname) continue;
                    const key = String(taxObj.taxid ?? taxObj.taxname);
                    if (itemTaxMap.has(key)) {
                        const existing = itemTaxMap.get(key);
                        existing.calculatedAmount = (existing.calculatedAmount || 0) + (taxObj.calculatedAmount || 0);
                    } else {
                        itemTaxMap.set(key, { ...taxObj });
                    }
                }
            }
        }
        combinedTaxes = Array.from(itemTaxMap.values());
    }

    const consolidatedTaxMap = new Map();
    for (const t of combinedTaxes) {
        if (!t || !t.taxname) continue;
        const key = String(t.taxid ?? t.taxname);
        if (consolidatedTaxMap.has(key)) {
            const existing = consolidatedTaxMap.get(key);
            existing.calculatedAmount = parseFloat(((existing.calculatedAmount || 0) + (t.calculatedAmount || 0)).toFixed(2));
        } else {
            consolidatedTaxMap.set(key, { ...t, calculatedAmount: Number(t.calculatedAmount) || 0 });
        }
    }
    combinedTaxes = Array.from(consolidatedTaxMap.values());

    const computedTotalTax = ((order.totaltax !== undefined && order.totaltax !== null && !isNaN(Number(order.totaltax)))
        ? Number(order.totaltax)
        : combinedTaxes.reduce((sum, t) => sum + (t.calculatedAmount || 0), 0));

    return { combinedTaxes, computedTotalTax };
};

/**
 * Load related deal definitions, business logo (+ base64), branch details, and customer info.
 */
const loadOrderDetailEnrichments = async (ownerDbConnection, order) => {
    const dealIds = new Set();
    (order.kotDetails || []).forEach((k) => {
        (k.kotItems || []).forEach((it) => {
            if (it.isDeal && it.dealsbundlesid) dealIds.add(Number(it.dealsbundlesid));
        });
    });

    const dealMap = new Map();
    if (dealIds.size > 0) {
        try {
            const DealsBundles = require("../../../../models/Owner/Menu/dealsbundles-model");
            const DealsBundlesModel = ownerDbConnection.models.DealsBundles || ownerDbConnection.model("DealsBundles", DealsBundles);
            const deals = await DealsBundlesModel.find({ dealsbundlesid: { $in: Array.from(dealIds) } }).lean();
            deals.forEach((d) => dealMap.set(Number(d.dealsbundlesid), d));
        } catch (dealErr) {
            console.log("Error loading deals in getOrderDetail:", dealErr);
        }
    }

    let businessImageUrl = null;
    let branchDetails = null;
    let customerData = null;

    try {
        const Business = require("../../../../models/Owner/Main/business-model");
        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        if (order.businessid != null) {
            const business = await BusinessModel.findOne({ businessid: Number(order.businessid) }).select("imageUrl").lean();
            if (business?.imageUrl) {
                businessImageUrl = business.imageUrl;
            }
        }
    } catch (bErr) {
        console.log("Error loading business logo in getOrderDetail:", bErr);
    }

    try {
        const Branch = require("../../../../models/Owner/Main/branch-model");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
        if (order.branchid != null) {
            const branch = await BranchModel.findOne({ branchid: Number(order.branchid) })
                .select("phone address cityname statename countryname postalcode imageUrl")
                .lean();
            if (branch) {
                branchDetails = {
                    phone: branch.phone || "",
                    address: branch.address || "",
                    cityname: branch.cityname || "",
                    statename: branch.statename || "",
                    countryname: branch.countryname || "",
                    postalcode: branch.postalcode || "",
                };
                if (!businessImageUrl && branch.imageUrl) {
                    businessImageUrl = branch.imageUrl;
                }
            }
        }
    } catch (brErr) {
        console.log("Error loading branch details in getOrderDetail:", brErr);
    }

    try {
        if (order.customerid) {
            const OwnerCustomerSchema = require("../../../../models/Owner/Main/customer-model");
            const OwnerCustomerModel = ownerDbConnection.models.OwnerCustomer || ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
            customerData = await OwnerCustomerModel.findOne({ customerid: Number(order.customerid) })
                .select("phone email customerfirstname customerlastname")
                .lean();

            if (!customerData?.phone) {
                try {
                    await connectCustomerDB();
                    const customerDbConnection = getCustomerDBConnection();
                    if (customerDbConnection) {
                        const CustomerUserType = require("../../../../models/UserType/customer-model");
                        const CustomerUserModel = CustomerUserType(customerDbConnection);
                        const custFromCustomerDb = await CustomerUserModel.findOne({ customerid: Number(order.customerid) })
                            .select("phone email customerfirstname customerlastname")
                            .lean();
                        if (custFromCustomerDb) {
                            customerData = {
                                ...customerData,
                                phone: custFromCustomerDb.phone || customerData?.phone || "",
                                email: custFromCustomerDb.email || customerData?.email || "",
                                customerfirstname: custFromCustomerDb.customerfirstname || customerData?.customerfirstname || "",
                                customerlastname: custFromCustomerDb.customerlastname || customerData?.customerlastname || "",
                            };
                        }
                    }
                } catch (custDbErr) {
                    console.log("Error checking CustomerDB in getOrderDetail:", custDbErr);
                }
            }
        }
    } catch (cErr) {
        console.log("Error loading customer data in getOrderDetail:", cErr);
    }

    let logoBase64 = null;
    if (businessImageUrl) {
        try {
            const imgRes = await fetch(businessImageUrl);
            if (imgRes.ok) {
                const imgType = imgRes.headers.get("content-type") || "image/png";
                const imgBuf = await imgRes.arrayBuffer();
                logoBase64 = `data:${imgType};base64,${Buffer.from(imgBuf).toString("base64")}`;
            }
        } catch (imgErr) {
            console.log("Could not convert business image to base64 in getOrderDetail:", imgErr.message);
        }
    }

    return { dealMap, businessImageUrl, logoBase64, branchDetails, customerData };
};

const getAllOrderStatusDetails = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY/MM/DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "Asia/Kolkata";

        const result = await paginateQuery(OrderModel, req.query, {
            baseFilter: { fiscalyearid: selectedFiscalYear, branchid: selectedBranch },
            searchFields: ["customername", "employeename", "orderstatus", "paymentstatus", "ordertype", "branchname", "businessname"],
            defaultSort: { orderno: -1 },
            customFilter: (filter, queryParams) => {
                if (queryParams.search) {
                    const raw = String(queryParams.search).trim();
                    const num = parseInt(raw.replace("#", ""), 10);
                    if (!isNaN(num) && String(num) === raw.replace("#", "")) {
                        if (filter.$or) {
                            filter.$or.push({ orderno: num });
                        }
                    }
                }
                return filter;
            },
        });

        const rawOrders = result.data || [];
        const formattedOrders = rawOrders.map((order) => {
            const formattedOrderDate = moment.tz(order.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`);
            let paymentstatus = order.paymentstatus;
            let totalPrice = order.totalprice;

            if (order.orderstatus === "Cancelled") {
                if (paymentstatus === "Paid") {
                    paymentstatus = "Refunded";
                } else if (paymentstatus === "UnPaid") {
                    paymentstatus = "Void";
                } else if (!paymentstatus || paymentstatus === "Cancelled") {
                    paymentstatus = "Void";
                }

                if (!totalPrice || Number(totalPrice) === 0) {
                    let subtotal = 0;
                    (order.kotDetails || []).forEach((k) => {
                        (k.kotItems || []).forEach((i) => {
                            subtotal += computeItemRegularAmount(i, order.decimal || 2);
                        });
                    });
                    if (subtotal > 0) {
                        totalPrice = parseFloat(subtotal.toFixed(order.decimal || 2));
                    }
                }
            }
            const fin = resolveOrderFinancialSummary(order);
            return {
                ...(typeof order.toObject === "function" ? order.toObject() : order),
                paymentstatus,
                totalprice: totalPrice,
                orderDateFormatted: formattedOrderDate,
                membershipDiscount: fin.membershipDiscount,
                membershipPlanDiscount: fin.membershipPlanDiscount,
                membershipAllowanceSavings: fin.membershipAllowanceSavings,
                couponDiscount: fin.couponDiscount,
                loyaltyDiscount: fin.loyaltyDiscount,
                totalDiscount: fin.totalDiscount,
            };
        });

        if (result.isPaginated) {
            return res.status(200).json({
                orders: formattedOrders,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize,
            });
        }

        return res.status(200).json({ orders: formattedOrders, totalRecords: formattedOrders.length, totalPages: 1 });
    } catch (error) {
        console.log("Error fetching order status details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getOrderDetail = async (req, res) => {
    const { ownerId, id } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat;
        const timeFormat = generalSettings?.timeFormat;
        const timeZone = generalSettings?.timeZone;

        const order = await OrderModel.findOne({ _id: id });
        if (!order) return res.status(404).json({ message: "Order not found" });

        const isPaidOrder = String(order.paymentstatus || "").toLowerCase() === "paid" || String(order.paymentstatus || "").toLowerCase() === "refunded";
        const isOrderCancelled = String(order.orderstatus || "").toLowerCase() === "cancelled";

        if (isOrderCancelled) {
            if (order.paymentstatus === "Paid") {
                order.paymentstatus = "Refunded";
                await order.save().catch((err) => console.log("Error updating cancelled order paymentstatus:", err));
            } else if (order.paymentstatus === "UnPaid") {
                order.paymentstatus = "Void";
                await order.save().catch((err) => console.log("Error updating cancelled order paymentstatus:", err));
            }
        }

        const { calculatedRefundAmount, calculatedRefundDetails } = await reconcilePaidOrCancelledOrderDetail({
            ownerDbConnection,
            order,
            isPaidOrder,
            isOrderCancelled,
        });

        const formatDateTime = (dateString) => {
            return dateString ? moment.tz(dateString, timeZone).format(`${dateFormat} ${timeFormat}`) : null;
        };

        const convertedOrderDateTime = formatDateTime(order.createdAt);
        const convertedInvoiceDateTime = moment().tz(timeZone).format(`${dateFormat} ${timeFormat}`);
        const { combinedTaxes, computedTotalTax } = buildCombinedOrderTaxes(order);
        const {
            dealMap,
            businessImageUrl,
            logoBase64,
            branchDetails,
            customerData,
        } = await loadOrderDetailEnrichments(ownerDbConnection, order);

        const orderDetail = {
            orderno: order.orderno,
            currencySymbol: order.currencysymbol,
            currency: order.currency,
            currencyposition: order.currencyposition,
            decimal: order.decimal,
            thousandseparator: order.thousandseparator,
            decimalseparator: order.decimalseparator,
            branchName: order.branchname,
            branchname: order.branchname,
            branchId: order.branchid,
            businessName: order.businessname,
            businessname: order.businessname,
            branchdetails: branchDetails,
            logourl: businessImageUrl || null,
            logobase64: logoBase64 || null,
            customerPhone: customerData?.phone || order.locationdetails?.phone || "",
            customerphone: customerData?.phone || order.locationdetails?.phone || "",
            customerEmail: customerData?.email || "",
            customeremail: customerData?.email || "",
            customerName: order.customername || (customerData ? `${customerData.customerfirstname || ""} ${customerData.customerlastname || ""}`.trim() : ""),
            dateFormat: dateFormat || "DD/MM/YYYY",
            timeFormat: timeFormat || "hh:mm A",
            timeZone: timeZone || "Asia/Kolkata",
            rawCreatedAt: order.createdAt,
            convertedOrderDateTime: convertedOrderDateTime,
            orderDateTime: convertedOrderDateTime,
            convertedInvoiceDateTime: convertedInvoiceDateTime,
            invoiceDateTime: convertedInvoiceDateTime,
            customername: order.customername,
            ordertype: order.ordertype,
            locationdetails: order.locationdetails || null,
            areatabledetails: order.areatabledetails,
            employeename: order.employeename,
            assignedDriverId: order.assignedDriverId || null,
            assignedDriverName: order.assignedDriverName || null,
            driverAssignedAt: order.driverAssignedAt ? formatDateTime(order.driverAssignedAt) : null,
            kotDetails: (order.kotDetails || []).map((kot) => {
                let kotLogs = deduplicateConsecutiveStatusLogs(kot.kotstatusLogs || [], "newkotStatus");
                const hasKotCancelledLog = kotLogs.some((l) => String(l.newkotStatus || "").toLowerCase() === "cancelled");
                const isKotCancelled = Boolean(
                    kot.cancelledat ||
                    kot.cancelreason ||
                    hasKotCancelledLog ||
                    String(kot.kotStatus || "").toLowerCase() === "cancelled"
                );
                if (hasKotCancelledLog) {
                    const idx = kotLogs.findIndex((l) => String(l.newkotStatus || "").toLowerCase() === "cancelled");
                    kotLogs = kotLogs.slice(0, idx + 1);
                }

                return {
                    ...kot.toObject(),
                    kotStatus: isKotCancelled ? "Cancelled" : kot.kotStatus,
                    kotGeneratedAt: formatDateTime(kot.kotGeneratedAt),
                    cancelledat: formatDateTime(kot.cancelledat),
                    cancelreason: kot.cancelreason || "",
                    cancelledby: kot.cancelledby || "",
                    kotItems: (kot.kotItems || []).map((item) => {
                        let itemLogs = deduplicateConsecutiveStatusLogs(item.itemstatusLogs || [], "newitemStatus");
                        const hasItemCancelledLog = itemLogs.some((l) => String(l.newitemStatus || "").toLowerCase() === "cancelled");
                        const isItemCancelled = Boolean(
                            item.cancelledat ||
                            item.cancelreason ||
                            hasItemCancelledLog ||
                            String(item.itemStatus || "").toLowerCase() === "cancelled" ||
                            isKotCancelled
                        );
                        if (hasItemCancelledLog) {
                            const idx = itemLogs.findIndex((l) => String(l.newitemStatus || "").toLowerCase() === "cancelled");
                            itemLogs = itemLogs.slice(0, idx + 1);
                        }

                        let itemAmt = item.amount;
                        if ((order.orderstatus === "Cancelled" || order.paymentstatus === "Paid" || order.paymentstatus === "Refunded") && (!itemAmt || Number(itemAmt) === 0)) {
                            itemAmt = computeItemRegularAmount(item, order.decimal || 2);
                        }

                        let enrichedBundleItems = item.bundleItems;
                        if (item.isDeal && item.dealsbundlesid && dealMap.has(Number(item.dealsbundlesid))) {
                            const deal = dealMap.get(Number(item.dealsbundlesid));
                            const dealItemMap = new Map();
                            (deal.items || []).forEach((di) => dealItemMap.set(Number(di.itemid), di));
                            const baseList = Array.isArray(item.bundleItems) && item.bundleItems.length > 0
                                ? item.bundleItems
                                : (deal.items || []);
                            enrichedBundleItems = baseList.map((bi) => {
                                const di = dealItemMap.get(Number(bi.itemid));
                                const q = di?.quantity != null ? Number(di.quantity) : Number(bi.quantity ?? bi.qty ?? 1);
                                const unlim = di?.isunlimited !== undefined
                                    ? Boolean(di.isunlimited)
                                    : Boolean(bi.isunlimited ?? bi.isUnlimited ?? false);
                                return {
                                    itemid: bi.itemid != null ? Number(bi.itemid) : (di?.itemid != null ? Number(di.itemid) : undefined),
                                    itemname: bi.itemname || di?.itemname || "",
                                    quantity: q,
                                    qty: q,
                                    isunlimited: unlim,
                                };
                            });
                        }

                        return {
                            ...item.toObject(),
                            bundleItems: enrichedBundleItems,
                            amount: itemAmt,
                            itemStatus: isItemCancelled ? "Cancelled" : item.itemStatus,
                            appliedTaxes: item.appliedTaxes || [],
                            cancelledat: formatDateTime(item.cancelledat),
                            cancelreason: item.cancelreason || "",
                            cancelledby: item.cancelledby || "",
                            itemstatusLogs: itemLogs.map((log) => ({
                                ...(log.toObject ? log.toObject() : log),
                                updatedAt: formatDateTime(log.updatedAt),
                            })),
                            itemAssignmentLogs: (item.itemAssignmentLogs || []).map((log) => ({
                                ...(log.toObject ? log.toObject() : log),
                                assignedAt: formatDateTime(log.assignedAt),
                            })),
                        };
                    }),
                    kotstatusLogs: kotLogs.map((log) => ({
                        ...(log.toObject ? log.toObject() : log),
                        updatedAt: formatDateTime(log.updatedAt),
                    })),
                };
            }),
            subtotalPrice: order.subtotalprice,
            subtotalprice: order.subtotalprice,
            membershipDiscountAmount: Number(
                order.membershipDiscountAmount ??
                ((Number(order.membership?.discountamount || 0) + Number(order.membership?.allowanceSavings || 0)) || 0)
            ) || 0,
            membership: order.membership || null,
            discountAmount: Number(order.discountAmount ?? order.coupon?.discountamount ?? 0) || 0,
            coupon: order.coupon || null,
            loyaltyPointsDiscount: Number(
                order.loyaltyPointsDiscount ?? order.loyalty?.discountAmount ?? 0
            ) || 0,
            loyalty: order.loyalty || null,
            additionalCharges: order.additionalCharges || [],
            specialDayCharges: order.specialDayCharges || [],
            taxes: combinedTaxes,
            branchTaxes: order.branchTaxes || [],
            orderTypeTaxes: order.orderTypeTaxes || [],
            itemTaxes: order.itemTaxes || [],
            totaltax: computedTotalTax,
            roundoff: order.roundoff || { status: false, roundtype: null, roundedAmount: 0 },
            roundoffAmount: order.roundoffAmount || order.roundoff?.roundedAmount || 0,
            totalPrice: order.totalprice,
            totalprice: order.totalprice,
            linkedReservationId: order.linkedReservationId ?? null,
            reservationDepositApplied: Number(order.reservationDepositApplied) || 0,
            balanceDue: order.balanceDue != null
                ? Number(order.balanceDue)
                : Math.max(0, (Number(order.totalprice) || 0) - (Number(order.reservationDepositApplied) || 0)),
            inclusiveTaxIncreasesPrice: Boolean(order.inclusiveTaxIncreasesPrice),
            taxApplicationMode: order.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: Boolean(order.itemTaxOverridesBranch),
            itemTaxOverridesOrderType: Boolean(order.itemTaxOverridesOrderType),
            orderTypeTaxOverridesBranch: Boolean(order.orderTypeTaxOverridesBranch),
            paymentMethod: order.paymentmethod,
            remainingPaymentMethod: order.remainingPaymentMethod || "",
            giftCardPaidAmount: Number(order.giftCardPaidAmount) || 0,
            giftCardPayments: Array.isArray(order.giftCardPayments) ? order.giftCardPayments : [],
            walletPaidAmount: Number(order.walletPaidAmount) || 0,
            remainingPaidAmount: Number(order.remainingPaidAmount) || 0,
            cashback: order.cashback || null,
            orderStatus: order.orderstatus,
            paymentStatus: order.paymentstatus,
            paymentTransactionRef: order.paymentTransactionRef || "",
            paymentProvider: order.paymentProvider || "",
            providerPaymentId: order.providerPaymentId || "",
            refundAmount: isPaidOrder ? (Number(order.refundAmount) || calculatedRefundAmount || 0) : 0,
            refundDetails: isPaidOrder ? ((Array.isArray(order.refundDetails) && order.refundDetails.length > 0) ? order.refundDetails : calculatedRefundDetails) : [],
            createdAt: formatDateTime(order.createdAt),
            updatedAt: formatDateTime(order.updatedAt),
            cancelreason: order.cancelreason || "",
            cancelledby: order.cancelledby || "",
            cancelledat: formatDateTime(order.cancelledat),
            statusLogs: deduplicateConsecutiveStatusLogs(order.statusLogs || [], "newStatus").map((log) => ({
                ...(log.toObject ? log.toObject() : log),
                updatedAt: formatDateTime(log.updatedAt),
            })),
        };

        const allKotItems = [];
        (orderDetail.kotDetails || []).forEach((kot) => {
            (kot.kotItems || []).forEach((item) => {
                allKotItems.push(item);
            });
        });
        orderDetail.items = allKotItems;
        orderDetail.products = allKotItems;

        return res.status(200).json({ order: orderDetail });
    } catch (error) {
        console.log("Error fetching order detail:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getAllOrderStatusDetails,
    getOrderDetail,
};
