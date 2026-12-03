const Order = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const Employee_Owner = require("../../../models/Owner/Main/employee-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const Item = require("../../../models/Owner/Menu/item-model");
const { calculateOrderBilling, recalculateOrderBilling } = require("../../../utils/orderBillingRecalculator");
const { restoreInventoryForOrder, restoreInventoryForKotItems } = require("../Inventory/inventory-deduction-helper");
const {
    notifyCustomerOnOrderCancellation,
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnDriverAssigned,
    notifyCustomerOnPaymentStatusUpdate,
    notifyDriverOnOrderAssigned,
    notifyStaffOnOrderCancelled,
    notifyCustomerOnDeliveryStatusUpdate,
    notifyCashiersOnDeliveryStatusUpdate,
} = require("../../../utils/fcmNotificationService");
const moment = require('moment-timezone');
const jwt = require('jsonwebtoken');
const { paginateQuery } = require("../../../utils/paginationHelper");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const { issueGatewayRefund } = require("../../../utils/paymentGatewayService");
const { evaluateAutoTierMembershipsForOrder } = require("../../../utils/membershipHelpers");

/**
 * Processes an automatic online refund via the Business's payment gateway when an
 * online-paid order or KOT item is cancelled. Fails safely so order cancellation
 * always completes even if the gateway returns an error.
 */
const processGatewayRefundForOrder = async ({
    ownerDbConnection,
    order,
    amount,
    reason = "",
    actor = "Owner",
}) => {
    if (!order?.paymentTransactionRef || !order?.providerPaymentId || order.paymentmethod !== "Online") {
        return { attempted: false };
    }

    try {
        const PaymentTransactionModel =
            ownerDbConnection.models.PaymentTransaction ||
            ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const GatewayModel =
            ownerDbConnection.models.OwnerPaymentGateway ||
            ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

        const txn = await PaymentTransactionModel.findOne({ transactionRef: order.paymentTransactionRef });
        if (!txn || !txn.providerPaymentId) {
            return { attempted: false };
        }

        const remainingRefundable = Math.max(0, Number((txn.amount - (txn.refundedTotal || 0)).toFixed(2)));
        const effectiveRefund = Math.min(remainingRefundable, Math.max(0, Number(amount || 0)));
        if (effectiveRefund <= 0) {
            return { attempted: false };
        }

        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(order.ownerid),
            businessid: Number(order.businessid),
        }).lean();

        if (!gatewayDoc) {
            return { attempted: true, ok: false, message: "Business payment gateway configuration not found." };
        }

        const refundRes = await issueGatewayRefund({
            gatewayDoc,
            provider: txn.provider,
            providerPaymentId: txn.providerPaymentId,
            amount: effectiveRefund,
            currency: txn.currency,
            reason: reason || `Order #${order.orderno} cancellation refund`,
        });

        const nowIso = new Date().toISOString();
        txn.refundedTotal = Number(((txn.refundedTotal || 0) + effectiveRefund).toFixed(2));
        txn.status = txn.refundedTotal >= txn.amount ? "refunded" : "partially_refunded";
        txn.refunds.push({
            refundId: `RFD-${Date.now().toString(36).toUpperCase()}`,
            providerRefundId: refundRes.providerRefundId || "",
            amount: effectiveRefund,
            reason: reason || "Order cancellation",
            status: refundRes.status || "succeeded",
            refundedBy: actor,
            refundedAt: nowIso,
        });
        txn.updatedAt = nowIso;
        await txn.save();

        return {
            attempted: true,
            ok: true,
            provider: txn.provider,
            providerRefundId: refundRes.providerRefundId || "",
            amount: effectiveRefund,
            currency: txn.currency,
            status: refundRes.status || "succeeded",
        };
    } catch (gwRefundErr) {
        console.error(`[GatewayRefund] Failed for order #${order.orderno}:`, gwRefundErr.message);
        return {
            attempted: true,
            ok: false,
            message: gwRefundErr.message || "Gateway refund failed.",
        };
    }
};

const pushStatusLogIfNotDuplicate = (logsArray, newLogEntry, statusKey) => {
    if (!Array.isArray(logsArray)) return [newLogEntry];
    const lastEntry = logsArray[logsArray.length - 1];
    if (lastEntry && String(lastEntry[statusKey] || '').toLowerCase() === String(newLogEntry[statusKey] || '').toLowerCase()) {
        return logsArray;
    }
    logsArray.push(newLogEntry);
    return logsArray;
};

const deduplicateConsecutiveStatusLogs = (logs, key) => {
    if (!Array.isArray(logs)) return [];
    return logs.filter((log, idx, arr) => {
        if (idx === 0) return true;
        const prev = String(arr[idx - 1]?.[key] || '').toLowerCase();
        const curr = String(log?.[key] || '').toLowerCase();
        return prev !== curr;
    });
};

const syncCustomerOrderCancellation = async ({
    order,
    cancelledItemId = null,
    cancelledItem = null,
    trimmedReason = "",
    actor = "Owner",
    now = new Date().toISOString(),
    allKotsCancelled = false,
}) => {
    try {
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) {
            console.warn("Customer DB connection unavailable for order cancellation sync.");
            return;
        }

        const CustomerOrder = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        const query = {
            orderno: Number(order.orderno),
            branchid: Number(order.branchid),
            fiscalyearid: Number(order.fiscalyearid),
        };
        if (order.customerid) {
            query.customerid = Number(order.customerid);
        }

        let customerOrder = await CustomerOrder.findOne(query);
        if (!customerOrder && order.customerid) {
            customerOrder = await CustomerOrder.findOne({
                orderno: Number(order.orderno),
                branchid: Number(order.branchid),
                fiscalyearid: Number(order.fiscalyearid),
            });
        }

        if (!customerOrder) {
            console.log(`CustomerOrder not found for order #${order.orderno} in CustomerDB.`);
            return;
        }

        // 1. Gather all items that are cancelled in the owner's order and active items
        const cancelledItemsMap = new Map();
        const activeKotItemsMap = new Map();
        (order.kotDetails || []).forEach(k => {
            const isKotCancelled = k.kotStatus === "Cancelled";
            (k.kotItems || []).forEach(ki => {
                if (isKotCancelled || ki.itemStatus === "Cancelled") {
                    cancelledItemsMap.set(String(ki._id), {
                        itemname: ki.itemname,
                        price: ki.price,
                        reason: ki.cancelreason || k.cancelreason || trimmedReason,
                        by: ki.cancelledby || k.cancelledby || actor,
                        at: ki.cancelledat || k.cancelledat || now,
                    });
                } else {
                    activeKotItemsMap.set(String(ki._id), ki);
                }
            });
        });

        // 2. If single item cancellation specified
        if (cancelledItemId || cancelledItem) {
            const idStr = cancelledItemId ? String(cancelledItemId) : (cancelledItem?._id ? String(cancelledItem._id) : null);
            if (idStr) {
                cancelledItemsMap.set(idStr, {
                    itemname: cancelledItem?.itemname || "",
                    price: cancelledItem?.price,
                    reason: trimmedReason,
                    by: actor,
                    at: now,
                });
                activeKotItemsMap.delete(idStr);
            }
        }

        if (Array.isArray(customerOrder.items)) {
            // First pass: mark by matching _id
            customerOrder.items.forEach(ci => {
                const idStr = String(ci._id);
                const match = cancelledItemsMap.get(idStr);
                if (match) {
                    ci.itemStatus = "Cancelled";
                    ci.cancelreason = match.reason;
                    ci.cancelledby = match.by;
                    ci.cancelledat = match.at;
                    if (!allKotsCancelled) {
                        ci.amount = 0;
                        ci.appliedTaxes = [];
                    }
                } else if (activeKotItemsMap.has(idStr)) {
                    const activeKi = activeKotItemsMap.get(idStr);
                    if (Array.isArray(activeKi.appliedTaxes)) {
                        ci.appliedTaxes = activeKi.appliedTaxes;
                    }
                }
            });

            // Second pass: if item was cancelled in owner order but its _id didn't match any in CustomerDB, match by itemname
            cancelledItemsMap.forEach((info, ownerItemId) => {
                const alreadyMatched = customerOrder.items.some(ci => String(ci._id) === ownerItemId && ci.itemStatus === "Cancelled");
                if (!alreadyMatched && info.itemname) {
                    const fallbackMatch = customerOrder.items.find(ci => ci.itemname === info.itemname && ci.itemStatus !== "Cancelled");
                    if (fallbackMatch) {
                        fallbackMatch.itemStatus = "Cancelled";
                        fallbackMatch.cancelreason = info.reason;
                        fallbackMatch.cancelledby = info.by;
                        fallbackMatch.cancelledat = info.at;
                        if (!allKotsCancelled) {
                            fallbackMatch.amount = 0;
                            fallbackMatch.appliedTaxes = [];
                        }
                    }
                }
            });
        }

        const allCustomerItemsCancelled = (customerOrder.items || []).every(i => i.itemStatus === "Cancelled");

        if (allKotsCancelled || allCustomerItemsCancelled) {
            customerOrder.orderstatus = "Cancelled";
            customerOrder.cancelreason = trimmedReason;
            customerOrder.cancelledby = actor;
            customerOrder.cancelledat = now;
            customerOrder.paymentstatus = (customerOrder.paymentstatus === "Paid" || order.paymentstatus === "Refunded") ? "Refunded" : "Void";
            if (!Array.isArray(customerOrder.statusLogs)) {
                customerOrder.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                newStatus: "Cancelled",
                updatedByEmployeeName: actor,
                updatedAt: now,
            }, "newStatus");
        }

        customerOrder.subtotalprice = parseFloat(order.subtotalprice) || 0;
        customerOrder.discountAmount = parseFloat(order.discountAmount) || 0;
        customerOrder.coupon = order.coupon
            ? (typeof order.coupon.toObject === "function" ? order.coupon.toObject() : { ...order.coupon })
            : null;
        customerOrder.totaltax = parseFloat(order.totaltax) || 0;
        customerOrder.totalprice = parseFloat(order.totalprice) || 0;
        customerOrder.taxes = order.taxes || [];
        customerOrder.branchTaxes = order.branchTaxes || [];
        customerOrder.orderTypeTaxes = order.orderTypeTaxes || [];
        customerOrder.itemTaxes = order.itemTaxes || [];
        customerOrder.additionalCharges = order.additionalCharges || [];
        customerOrder.specialDayCharges = order.specialDayCharges || [];
        customerOrder.roundoff = order.roundoff || { status: false, roundtype: null, roundedAmount: 0 };
        customerOrder.roundoffAmount = parseFloat(order.roundoffAmount) || 0;
        customerOrder.refundAmount = parseFloat(order.refundAmount) || 0;
        customerOrder.refundDetails = Array.isArray(order.refundDetails) ? order.refundDetails : [];
        customerOrder.markModified('refundAmount');
        customerOrder.markModified('refundDetails');
        customerOrder.inclusiveTaxIncreasesPrice = order.inclusiveTaxIncreasesPrice;
        customerOrder.taxApplicationMode = order.taxApplicationMode;
        customerOrder.itemTaxOverridesBranch = order.itemTaxOverridesBranch;
        customerOrder.itemTaxOverridesOrderType = order.itemTaxOverridesOrderType;
        customerOrder.orderTypeTaxOverridesBranch = order.orderTypeTaxOverridesBranch;
        customerOrder.updatedAt = now;

        customerOrder.markModified('items');
        customerOrder.markModified('statusLogs');
        customerOrder.markModified('taxes');
        customerOrder.markModified('branchTaxes');
        customerOrder.markModified('orderTypeTaxes');
        customerOrder.markModified('itemTaxes');
        customerOrder.markModified('additionalCharges');
        customerOrder.markModified('specialDayCharges');
        customerOrder.markModified('roundoff');
        customerOrder.markModified('subtotalprice');
        customerOrder.markModified('totaltax');
        customerOrder.markModified('totalprice');
        customerOrder.markModified('roundoffAmount');

        await customerOrder.save();
        return customerOrder;
    } catch (error) {
        console.error("Error syncing customer order cancellation to CustomerDB:", error);
        return null;
    }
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
            searchFields: ['customername', 'employeename', 'orderstatus', 'paymentstatus', 'ordertype', 'branchname', 'businessname'],
            defaultSort: { orderno: -1 },
            customFilter: (filter, queryParams) => {
                if (queryParams.search) {
                    const raw = String(queryParams.search).trim();
                    const num = parseInt(raw.replace('#', ''), 10);
                    if (!isNaN(num) && String(num) === raw.replace('#', '')) {
                        if (filter.$or) {
                            filter.$or.push({ orderno: num });
                        }
                    }
                }
                return filter;
            }
        });

        const rawOrders = result.data || [];
        const formattedOrders = rawOrders.map(order => {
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
                    (order.kotDetails || []).forEach(k => {
                        (k.kotItems || []).forEach(i => {
                            const itemQty = Number(i.qty ?? i.quantity) || 1;
                            const itemPrice = parseFloat(i.price || 0);
                            const selectedAddons = (i.addons || []).filter(a => a.selected === true || a.selected === undefined);
                            const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                            subtotal += (itemPrice * itemQty + addonsTotal);
                        });
                    });
                    if (subtotal > 0) {
                        totalPrice = parseFloat(subtotal.toFixed(order.decimal || 2));
                    }
                }
            }
            return {
                ...(typeof order.toObject === 'function' ? order.toObject() : order),
                paymentstatus,
                totalprice: totalPrice,
                orderDateFormatted: formattedOrderDate
            };
        });

        if (result.isPaginated) {
            return res.status(200).json({
                orders: formattedOrders,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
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

        // Auto-update paymentstatus for cancelled orders
        if (isOrderCancelled) {
            if (order.paymentstatus === "Paid") {
                order.paymentstatus = "Refunded";
                await order.save().catch(err => console.log("Error updating cancelled order paymentstatus:", err));
            } else if (order.paymentstatus === "UnPaid") {
                order.paymentstatus = "Void";
                await order.save().catch(err => console.log("Error updating cancelled order paymentstatus:", err));
            }
        }

        let calculatedRefundAmount = Number(order.refundAmount) || 0;
        let calculatedRefundDetails = Array.isArray(order.refundDetails) ? [...order.refundDetails] : [];

        // For Paid or Cancelled orders: ensure full billing and item amounts are NOT deducted and show as originally paid
        if (isPaidOrder || isOrderCancelled) {
            let orderNeedsSave = false;
            const dec = Number(order.decimal) || 2;
            let fullItemsSubtotal = 0;
            let anyItemZeroed = false;

            (order.kotDetails || []).forEach(kot => {
                (kot.kotItems || []).forEach(item => {
                    const itemQty = Number(item.qty ?? item.quantity) || 1;
                    const itemPrice = parseFloat(item.price || 0);
                    const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    const regularAmount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(dec));

                    if (!item.amount || Number(item.amount) === 0) {
                        item.amount = regularAmount;
                        anyItemZeroed = true;
                        orderNeedsSave = true;
                    }
                    fullItemsSubtotal += (Number(item.amount) || regularAmount);
                });
            });

            fullItemsSubtotal = parseFloat(fullItemsSubtotal.toFixed(dec));

            // If subtotal was deducted (less than full items subtotal) or any item had been zeroed out:
            if (anyItemZeroed || (Number(order.subtotalprice || 0) < fullItemsSubtotal - 0.01) || !order.totalprice || Number(order.totalprice) === 0) {
                try {
                    const Branch = require("../../../models/Owner/Main/branch-model");
                    const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
                    const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
                    const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

                    const branchData = await BranchModel.findOne({ branchid: order.branchid }).lean() || {};
                    const branchSetting = await BranchSettingModel.findOne({ branchid: order.branchid }).lean() || {};
                    const ItemModel = ownerDbConnection.model("Item", Item);
                    const catalogItems = await ItemModel.find().lean();

                    const allItems = (order.kotDetails || []).flatMap(k => k.kotItems || []);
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

            // Calculate / restore refund amount ONLY for Paid or Refunded orders!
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

                    (order.kotDetails || []).forEach(kot => {
                        const isKotCancelled = kot.kotStatus === "Cancelled";
                        (kot.kotItems || []).forEach(item => {
                            if (isKotCancelled || item.itemStatus === "Cancelled") {
                                const itemQty = Number(item.qty ?? item.quantity) || 1;
                                const itemPrice = parseFloat(item.price || 0);
                                const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                                const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                                const itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(dec));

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
                // If unpaid or void, there is NO refund!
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
                await order.save().catch(e => console.log("Error saving restored full paid order:", e));

                syncCustomerOrderCancellation({
                    order,
                    trimmedReason: order.cancelreason || "",
                    actor: order.cancelledby || "System",
                    now: new Date().toISOString(),
                    allKotsCancelled: isOrderCancelled,
                }).catch(err => console.log("Error syncing restored full paid order to CustomerDB:", err));
            }
        }

        const formatDateTime = (dateString) => {
            return dateString ? moment.tz(dateString, timeZone).format(`${dateFormat} ${timeFormat}`) : null;
        };

        const convertedOrderDateTime = formatDateTime(order.createdAt);
        const convertedInvoiceDateTime = moment().tz(timeZone).format(`${dateFormat} ${timeFormat}`);

        const isAllCancelled =
            order.orderstatus === "Cancelled" ||
            (Array.isArray(order.kotDetails) && order.kotDetails.length > 0 &&
                order.kotDetails.every(k =>
                    k.kotStatus === "Cancelled" ||
                    (Array.isArray(k.kotItems) && k.kotItems.every(i => i.itemStatus === "Cancelled"))
                )
            );

        let combinedTaxes = (order.taxes || []).map((t) => typeof t.toObject === "function" ? t.toObject() : t);
        if (combinedTaxes.length === 0) {
            const branch = (order.branchTaxes || []).map((t) => typeof t.toObject === "function" ? t.toObject() : t);
            const orderType = (order.orderTypeTaxes || []).map((t) => typeof t.toObject === "function" ? t.toObject() : t);
            const itemLvl = (order.itemTaxes || []).map((t) => typeof t.toObject === "function" ? t.toObject() : t);
            combinedTaxes = [...branch, ...orderType, ...itemLvl];
        }

        if (combinedTaxes.length === 0 && Array.isArray(order.kotDetails)) {
            const itemTaxMap = new Map();
            for (const kot of order.kotDetails) {
                if (!isAllCancelled && kot.kotStatus === "Cancelled") continue;
                for (const item of (kot.kotItems || [])) {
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

        const dealIds = new Set();
        (order.kotDetails || []).forEach(k => {
            (k.kotItems || []).forEach(it => {
                if (it.isDeal && it.dealsbundlesid) dealIds.add(Number(it.dealsbundlesid));
            });
        });
        const dealMap = new Map();
        if (dealIds.size > 0) {
            try {
                const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
                const DealsBundlesModel = ownerDbConnection.models.DealsBundles || ownerDbConnection.model("DealsBundles", DealsBundles);
                const deals = await DealsBundlesModel.find({ dealsbundlesid: { $in: Array.from(dealIds) } }).lean();
                deals.forEach(d => dealMap.set(Number(d.dealsbundlesid), d));
            } catch (dealErr) {
                console.log("Error loading deals in getOrderDetail:", dealErr);
            }
        }

        let businessImageUrl = null;
        let branchDetails = null;
        let customerData = null;

        try {
            const Business = require("../../../models/Owner/Main/business-model");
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
            const Branch = require("../../../models/Owner/Main/branch-model");
            const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
            if (order.branchid != null) {
                const branch = await BranchModel.findOne({ branchid: Number(order.branchid) }).select("phone address cityname statename countryname postalcode imageUrl").lean();
                if (branch) {
                    branchDetails = {
                        phone: branch.phone || "",
                        address: branch.address || "",
                        cityname: branch.cityname || "",
                        statename: branch.statename || "",
                        countryname: branch.countryname || "",
                        postalcode: branch.postalcode || ""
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
                const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
                const OwnerCustomerModel = ownerDbConnection.models.OwnerCustomer || ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
                customerData = await OwnerCustomerModel.findOne({ customerid: Number(order.customerid) }).select("phone email customerfirstname customerlastname").lean();

                if (!customerData?.phone) {
                    try {
                        await connectCustomerDB();
                        const customerDbConnection = getCustomerDBConnection();
                        if (customerDbConnection) {
                            const CustomerUserType = require("../../../models/UserType/customer-model");
                            const CustomerUserModel = CustomerUserType(customerDbConnection);
                            const custFromCustomerDb = await CustomerUserModel.findOne({ customerid: Number(order.customerid) }).select("phone email customerfirstname customerlastname").lean();
                            if (custFromCustomerDb) {
                                customerData = {
                                    ...customerData,
                                    phone: custFromCustomerDb.phone || customerData?.phone || "",
                                    email: custFromCustomerDb.email || customerData?.email || "",
                                    customerfirstname: custFromCustomerDb.customerfirstname || customerData?.customerfirstname || "",
                                    customerlastname: custFromCustomerDb.customerlastname || customerData?.customerlastname || ""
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
            createdAt: convertedOrderDateTime,
            customername: order.customername,
            ordertype: order.ordertype,
            locationdetails: order.locationdetails || null,
            areatabledetails: order.areatabledetails,
            employeename: order.employeename,
            assignedDriverId: order.assignedDriverId || null,
            assignedDriverName: order.assignedDriverName || null,
            driverAssignedAt: order.driverAssignedAt ? formatDateTime(order.driverAssignedAt) : null,
            kotDetails: (order.kotDetails || []).map(kot => {
                let kotLogs = deduplicateConsecutiveStatusLogs(kot.kotstatusLogs || [], 'newkotStatus');
                const hasKotCancelledLog = kotLogs.some(l => String(l.newkotStatus || '').toLowerCase() === 'cancelled');
                const isKotCancelled = Boolean(
                    kot.cancelledat ||
                    kot.cancelreason ||
                    hasKotCancelledLog ||
                    String(kot.kotStatus || '').toLowerCase() === 'cancelled'
                );
                if (hasKotCancelledLog) {
                    const idx = kotLogs.findIndex(l => String(l.newkotStatus || '').toLowerCase() === 'cancelled');
                    kotLogs = kotLogs.slice(0, idx + 1);
                }

                return {
                    ...kot.toObject(),
                    kotStatus: isKotCancelled ? "Cancelled" : kot.kotStatus,
                    kotGeneratedAt: formatDateTime(kot.kotGeneratedAt),
                    cancelledat: formatDateTime(kot.cancelledat),
                    cancelreason: kot.cancelreason || "",
                    cancelledby: kot.cancelledby || "",
                    kotItems: (kot.kotItems || []).map(item => {
                        let itemLogs = deduplicateConsecutiveStatusLogs(item.itemstatusLogs || [], 'newitemStatus');
                        const hasItemCancelledLog = itemLogs.some(l => String(l.newitemStatus || '').toLowerCase() === 'cancelled');
                        const isItemCancelled = Boolean(
                            item.cancelledat ||
                            item.cancelreason ||
                            hasItemCancelledLog ||
                            String(item.itemStatus || '').toLowerCase() === 'cancelled' ||
                            isKotCancelled
                        );
                        if (hasItemCancelledLog) {
                            const idx = itemLogs.findIndex(l => String(l.newitemStatus || '').toLowerCase() === 'cancelled');
                            itemLogs = itemLogs.slice(0, idx + 1);
                        }

                        let itemAmt = item.amount;
                        if ((order.orderstatus === "Cancelled" || order.paymentstatus === "Paid" || order.paymentstatus === "Refunded") && (!itemAmt || Number(itemAmt) === 0)) {
                            const itemQty = Number(item.qty ?? item.quantity) || 1;
                            const itemPrice = parseFloat(item.price || 0);
                            const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                            const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                            itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                        }

                        let enrichedBundleItems = item.bundleItems;
                        if (item.isDeal && item.dealsbundlesid && dealMap.has(Number(item.dealsbundlesid))) {
                            const deal = dealMap.get(Number(item.dealsbundlesid));
                            const dealItemMap = new Map();
                            (deal.items || []).forEach(di => dealItemMap.set(Number(di.itemid), di));
                            const baseList = Array.isArray(item.bundleItems) && item.bundleItems.length > 0
                                ? item.bundleItems
                                : (deal.items || []);
                            enrichedBundleItems = baseList.map(bi => {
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
                            itemstatusLogs: itemLogs.map(log => ({
                                ...(log.toObject ? log.toObject() : log),
                                updatedAt: formatDateTime(log.updatedAt),
                            })),
                            itemAssignmentLogs: (item.itemAssignmentLogs || []).map(log => ({
                                ...(log.toObject ? log.toObject() : log),
                                assignedAt: formatDateTime(log.assignedAt)
                            }))
                        };
                    }),
                    kotstatusLogs: kotLogs.map(log => ({
                        ...(log.toObject ? log.toObject() : log),
                        updatedAt: formatDateTime(log.updatedAt),
                    }))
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
            inclusiveTaxIncreasesPrice: Boolean(order.inclusiveTaxIncreasesPrice),
            taxApplicationMode: order.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: Boolean(order.itemTaxOverridesBranch),
            itemTaxOverridesOrderType: Boolean(order.itemTaxOverridesOrderType),
            orderTypeTaxOverridesBranch: Boolean(order.orderTypeTaxOverridesBranch),
            paymentMethod: order.paymentmethod,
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
            statusLogs: deduplicateConsecutiveStatusLogs(order.statusLogs || [], 'newStatus').map(log => ({
                ...(log.toObject ? log.toObject() : log),
                updatedAt: formatDateTime(log.updatedAt)
            }))
        };

        const allKotItems = [];
        (orderDetail.kotDetails || []).forEach(kot => {
            (kot.kotItems || []).forEach(item => {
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

const cancel_order = async (req, res) => {
    const { ownerId, id } = req.params;
    const { cancelReason } = req.body;

    try {
        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel the order" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: id });
        if (!order) return res.status(404).json({ message: "Order not found" });

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }
        const now = new Date().toISOString();

        const previousPaymentStatus = order.paymentstatus;
        const newPaymentStatus = previousPaymentStatus === "Paid" ? "Refunded" : "Void";

        order.orderstatus = "Cancelled";
        order.cancelreason = trimmedReason;
        order.cancelledby = actor;
        order.cancelledat = now;
        order.updatedAt = now;
        order.paymentstatus = newPaymentStatus;

        // Record refund if order was paid
        let refundDelta = 0;
        if (previousPaymentStatus === "Paid") {
            const orderPrice = Number(order.totalprice) || 0;
            const remainingToRefund = Math.max(0, Number((orderPrice - (Number(order.refundAmount) || 0)).toFixed(order.decimal || 2)));
            refundDelta = remainingToRefund || orderPrice;
            order.refundAmount = Number(((order.refundAmount || 0) + remainingToRefund).toFixed(order.decimal || 2));
            if (!Array.isArray(order.refundDetails)) {
                order.refundDetails = [];
            }
            order.refundDetails.push({
                refundType: "order",
                amount: refundDelta,
                reason: trimmedReason,
                refundedBy: actor,
                refundedAt: now,
            });
            order.markModified("refundAmount");
            order.markModified("refundDetails");
        }

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: "Cancelled",
            updatedByEmployeeName: actor,
            updatedAt: now
        }, "newStatus");

        // Cancel all uncompleted and non-cancelled KOTs & items
        if (Array.isArray(order.kotDetails)) {
            order.kotDetails.forEach((kot) => {
                if (kot.kotStatus !== "Completed" && kot.kotStatus !== "Cancelled") {
                    kot.kotStatus = "Cancelled";
                    kot.cancelreason = trimmedReason;
                    kot.cancelledby = actor;
                    kot.cancelledat = now;
                    if (!Array.isArray(kot.kotstatusLogs)) {
                        kot.kotstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(kot.kotstatusLogs, {
                        newkotStatus: "Cancelled",
                        updatedAt: now,
                    }, "newkotStatus");
                }
                if (Array.isArray(kot.kotItems)) {
                    kot.kotItems.forEach((item) => {
                        if (item.itemStatus !== "Completed" && item.itemStatus !== "Cancelled") {
                            item.itemStatus = "Cancelled";
                            if (!item.amount || Number(item.amount) === 0) {
                                const itemQty = Number(item.qty ?? item.quantity) || 1;
                                const itemPrice = parseFloat(item.price || 0);
                                const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                                const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                                item.amount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                            }
                            item.cancelreason = trimmedReason;
                            item.cancelledby = actor;
                            item.cancelledat = now;
                            if (!Array.isArray(item.itemstatusLogs)) {
                                item.itemstatusLogs = [];
                            }
                            pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                                newitemStatus: "Cancelled",
                                updatedAt: now,
                            }, "newitemStatus");
                        }
                    });
                }
            });
        }

        // Release tables if Dine-in
        try {
            const Table = require("../../../models/Owner/ManageTable/table-model");
            const TableModel = ownerDbConnection.model("Table", Table);
            const tableIds = (order.areatabledetails || []).flatMap(area =>
                (area.tables || []).map(t => t.tableid)
            );
            if (tableIds.length > 0) {
                await TableModel.updateMany(
                    { branchid: order.branchid, tableid: { $in: tableIds } },
                    { availiblity: "Available" }
                );
            }
        } catch (tableErr) {
            console.log("Error releasing table upon order cancellation:", tableErr);
        }

        try {
            await restoreInventoryForOrder(ownerDbConnection, owner.ownerid, order.branchid, order, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
        } catch (invErr) {
            console.error("Error restoring inventory on order cancellation:", invErr);
        }

        order.markModified("kotDetails");
        await order.save();

        if (order.coupon?.couponcode || order.coupon?.couponid) {
            try {
                const { releaseCouponAtomic } = require("../../../utils/couponValidator");
                await releaseCouponAtomic(ownerDbConnection, order.coupon, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (couponErr) {
                console.error("Error releasing coupon on order cancellation:", couponErr);
            }
        }

        if (order.membership?.membershipid || order.membership?.memberCode) {
            try {
                const { releaseMembershipAtomic } = require("../../../utils/membershipValidator");
                await releaseMembershipAtomic(ownerDbConnection, order.membership, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (memberErr) {
                console.error("Error releasing membership on order cancellation:", memberErr);
            }
        }

        let gatewayRefund = { attempted: false };
        if (refundDelta > 0 && req.body?.refundViaGateway !== false) {
            gatewayRefund = await processGatewayRefundForOrder({
                ownerDbConnection,
                order,
                amount: refundDelta,
                reason: trimmedReason,
                actor,
            });
        }

        // Customer DB order sync
        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            trimmedReason,
            actor,
            now,
            allKotsCancelled: true,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "order",
            allKotsCancelled: true,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on order cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "order",
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on order cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Order cancelled successfully",
            gatewayRefund,
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
                cancelreason: order.cancelreason,
                cancelledby: order.cancelledby,
                cancelledat: order.cancelledat,
                paymentStatus: order.paymentstatus,
            }
        });
    } catch (error) {
        console.log("Error cancelling order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_kot = async (req, res) => {
    const { ownerId, orderId } = req.params;
    const { kotNo, cancelReason } = req.body;

    try {
        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel KOT" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: orderId });
        if (!order) return res.status(404).json({ message: "Order not found" });

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        const targetKot = (order.kotDetails || []).find(k => Number(k.kotNo) === Number(kotNo));
        if (!targetKot) {
            return res.status(404).json({ message: `KOT #${kotNo} not found in order` });
        }

        if (targetKot.kotStatus === "Cancelled") {
            return res.status(400).json({ message: `KOT #${kotNo} is already cancelled` });
        }

        if (targetKot.kotStatus === "Completed") {
            return res.status(400).json({ message: `Completed KOT #${kotNo} cannot be cancelled` });
        }

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }
        const now = new Date().toISOString();

        targetKot.kotStatus = "Cancelled";
        targetKot.cancelreason = trimmedReason;
        targetKot.cancelledby = actor;
        targetKot.cancelledat = now;
        if (!Array.isArray(targetKot.kotstatusLogs)) {
            targetKot.kotstatusLogs = [];
        }
        pushStatusLogIfNotDuplicate(targetKot.kotstatusLogs, {
            newkotStatus: "Cancelled",
            updatedAt: now,
        }, "newkotStatus");

        const isPaidOrder = order.paymentstatus === "Paid" || order.paymentstatus === "Refunded";

        if (Array.isArray(targetKot.kotItems)) {
            targetKot.kotItems.forEach(item => {
                if (item.itemStatus !== "Completed" && item.itemStatus !== "Cancelled") {
                    item.itemStatus = "Cancelled";
                    const itemQty = Number(item.qty ?? item.quantity) || 1;
                    const itemPrice = parseFloat(item.price || 0);
                    const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    const regularAmount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));

                    if (isPaidOrder) {
                        item.amount = regularAmount;
                    } else {
                        item.amount = 0;
                        if (Array.isArray(item.appliedTaxes)) {
                            item.appliedTaxes.forEach(t => { t.calculatedAmount = 0; });
                        }
                    }

                    item.cancelreason = trimmedReason;
                    item.cancelledby = actor;
                    item.cancelledat = now;
                    if (!Array.isArray(item.itemstatusLogs)) {
                        item.itemstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                        newitemStatus: "Cancelled",
                        updatedAt: now,
                    }, "newitemStatus");
                }
            });
        }

        // Calculate KOT items refund
        const kotRefundItems = [];
        (targetKot.kotItems || []).forEach(item => {
            const itemQty = Number(item.qty ?? item.quantity) || 1;
            const itemPrice = parseFloat(item.price || 0);
            const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
            const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
            const itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
            kotRefundItems.push({
                refundType: "kot",
                itemId: String(item._id || item.itemid || ""),
                itemname: item.itemname || "",
                kotNo: Number(targetKot.kotNo),
                qty: itemQty,
                amount: itemAmt,
                reason: trimmedReason,
                refundedBy: actor,
                refundedAt: now,
            });
        });

        const allKotsCancelled = (order.kotDetails || []).every(k => k.kotStatus === "Cancelled");
        let kotRefundDelta = 0;

        if (allKotsCancelled) {
            const previousPaymentStatus = order.paymentstatus;
            const newPaymentStatus = previousPaymentStatus === "Paid" ? "Refunded" : "Void";

            order.orderstatus = "Cancelled";
            order.cancelreason = trimmedReason;
            order.cancelledby = actor;
            order.cancelledat = now;
            order.updatedAt = now;
            order.paymentstatus = newPaymentStatus;

            if (previousPaymentStatus === "Paid") {
                const totalPaid = Number(order.totalprice) || 0;
                kotRefundDelta = Math.max(0, Number((totalPaid - (Number(order.refundAmount) || 0)).toFixed(order.decimal || 2)));
                order.refundAmount = totalPaid;
                order.refundDetails = [{
                    refundType: "order",
                    amount: totalPaid,
                    reason: trimmedReason,
                    refundedBy: actor,
                    refundedAt: now,
                }];
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            } else {
                order.refundAmount = 0;
                order.refundDetails = [];
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            }

            if (!Array.isArray(order.statusLogs)) {
                order.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(order.statusLogs, {
                newStatus: "Cancelled",
                updatedByEmployeeName: actor,
                updatedAt: now
            }, "newStatus");

            try {
                const Table = require("../../../models/Owner/ManageTable/table-model");
                const TableModel = ownerDbConnection.model("Table", Table);
                const tableIds = (order.areatabledetails || []).flatMap(area =>
                    (area.tables || []).map(t => t.tableid)
                );
                if (tableIds.length > 0) {
                    await TableModel.updateMany(
                        { branchid: order.branchid, tableid: { $in: tableIds } },
                        { availiblity: "Available" }
                    );
                }
            } catch (tableErr) {
                console.log("Error releasing table upon KOT cancellation:", tableErr);
            }

            // When all KOTs are cancelled, ensure all items retain their full regular amounts
            (order.kotDetails || []).forEach(k => {
                (k.kotItems || []).forEach(item => {
                    const itemQty = Number(item.qty ?? item.quantity) || 1;
                    const itemPrice = parseFloat(item.price || 0);
                    const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    item.amount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                });
            });
        } else {
            if (isPaidOrder) {
                // For Paid orders: do NOT deduct billing! Keep subtotal and totalprice as paid.
                // Add cancelled KOT items to refundDetails
                if (!Array.isArray(order.refundDetails)) {
                    order.refundDetails = [];
                }
                kotRefundItems.forEach(kItem => {
                    const alreadyRefunded = order.refundDetails.some(r => r.itemId === kItem.itemId);
                    if (!alreadyRefunded) {
                        kotRefundDelta = Number((kotRefundDelta + kItem.amount).toFixed(order.decimal || 2));
                        order.refundAmount = Number(((Number(order.refundAmount) || 0) + kItem.amount).toFixed(order.decimal || 2));
                        order.refundDetails.push(kItem);
                    }
                });
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            } else {
                // For UnPaid orders: recalculate order billing so this cancelled KOT's items are removed from subtotal, taxes, and total price.
                try {
                    const Branch = require("../../../models/Owner/Main/branch-model");
                    const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
                    const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
                    const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

                    const branchData = await BranchModel.findOne({ branchid: order.branchid }).lean() || {};
                    const branchSetting = await BranchSettingModel.findOne({ branchid: order.branchid }).lean() || {};
                    const ItemModel = ownerDbConnection.model("Item", Item);
                    const catalogItems = await ItemModel.find().lean();

                    recalculateOrderBilling(order, branchSetting, branchData, {}, branchData.decimal || 2, catalogItems);
                } catch (calcErr) {
                    console.log("Error recalculating order billing after KOT cancellation:", calcErr);
                }
            }
        }

        order.updatedAt = now;

        try {
            if (!targetKot.inventoryRestored) {
                await restoreInventoryForKotItems(ownerDbConnection, owner.ownerid, order.branchid, targetKot.kotItems, order.orderno, targetKot.kotNo, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
                targetKot.inventoryRestored = true;
                targetKot.inventoryDeducted = false;
            }
        } catch (invErr) {
            console.error("Error restoring inventory on KOT cancellation:", invErr);
        }

        await order.save();

        if (allKotsCancelled && (order.coupon?.couponcode || order.coupon?.couponid)) {
            try {
                const { releaseCouponAtomic } = require("../../../utils/couponValidator");
                await releaseCouponAtomic(ownerDbConnection, order.coupon, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (couponErr) {
                console.error("Error releasing coupon on KOT cancellation:", couponErr);
            }
        }

        if (allKotsCancelled && (order.membership?.membershipid || order.membership?.memberCode)) {
            try {
                const { releaseMembershipAtomic } = require("../../../utils/membershipValidator");
                await releaseMembershipAtomic(ownerDbConnection, order.membership, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (memberErr) {
                console.error("Error releasing membership on KOT cancellation:", memberErr);
            }
        }

        let gatewayRefund = { attempted: false };
        if (kotRefundDelta > 0 && req.body?.refundViaGateway !== false) {
            gatewayRefund = await processGatewayRefundForOrder({
                ownerDbConnection,
                order,
                amount: kotRefundDelta,
                reason: trimmedReason,
                actor,
            });
        }

        // Customer DB order sync
        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            cancelledKot: targetKot,
            trimmedReason,
            actor,
            now,
            allKotsCancelled,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "kot",
            cancelledKot: targetKot,
            allKotsCancelled,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on KOT cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "kot",
            cancelledKot: targetKot,
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on KOT cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "KOT cancelled successfully",
            gatewayRefund,
            order: order.toObject()
        });
    } catch (error) {
        console.log("Error cancelling KOT:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_kot_item = async (req, res) => {
    const { ownerId, orderId } = req.params;
    const { kotNo, itemId, cancelReason } = req.body;

    try {
        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to cancel item" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: orderId });
        if (!order) return res.status(404).json({ message: "Order not found" });

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Order is already cancelled" });
        }

        if ((order.orderstatus === "Completed" || order.orderstatus === "Delivered") && order.paymentstatus === "Paid") {
            return res.status(400).json({ message: "Completed and paid orders cannot be cancelled" });
        }

        const trimmedReason = cancelReason ? String(cancelReason).trim() : "";
        if (!trimmedReason) {
            return res.status(400).json({ message: "Cancellation reason is required" });
        }

        const targetKot = (order.kotDetails || []).find(k => Number(k.kotNo) === Number(kotNo));
        if (!targetKot) {
            return res.status(404).json({ message: `KOT #${kotNo} not found in order` });
        }

        const targetItem = (targetKot.kotItems || []).find(i => String(i._id) === String(itemId) || String(i.itemid) === String(itemId));
        if (!targetItem) {
            return res.status(404).json({ message: "Item not found in KOT" });
        }

        if (targetItem.itemStatus === "Cancelled") {
            return res.status(400).json({ message: "Item is already cancelled" });
        }

        if (targetItem.itemStatus === "Completed") {
            return res.status(400).json({ message: "Completed item cannot be cancelled" });
        }

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }
        const now = new Date().toISOString();

        const isPaidOrder = order.paymentstatus === "Paid" || order.paymentstatus === "Refunded";

        targetItem.itemStatus = "Cancelled";
        const itemQty = Number(targetItem.qty ?? targetItem.quantity) || 1;
        const itemPrice = parseFloat(targetItem.price || 0);
        const selectedAddons = (targetItem.addons || []).filter(a => a.selected === true || a.selected === undefined);
        const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
        const targetItemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));

        if (isPaidOrder) {
            targetItem.amount = targetItemAmt;
        } else {
            targetItem.amount = 0;
            if (Array.isArray(targetItem.appliedTaxes)) {
                targetItem.appliedTaxes.forEach(t => { t.calculatedAmount = 0; });
            }
        }

        targetItem.cancelreason = trimmedReason;
        targetItem.cancelledby = actor;
        targetItem.cancelledat = now;
        if (!Array.isArray(targetItem.itemstatusLogs)) {
            targetItem.itemstatusLogs = [];
        }
        pushStatusLogIfNotDuplicate(targetItem.itemstatusLogs, {
            newitemStatus: "Cancelled",
            updatedAt: now,
        }, "newitemStatus");

        const allItemsInKotCancelled = (targetKot.kotItems || []).every(i => i.itemStatus === "Cancelled");
        if (allItemsInKotCancelled && targetKot.kotStatus !== "Cancelled") {
            targetKot.kotStatus = "Cancelled";
            targetKot.cancelreason = trimmedReason;
            targetKot.cancelledby = actor;
            targetKot.cancelledat = now;
            if (!Array.isArray(targetKot.kotstatusLogs)) {
                targetKot.kotstatusLogs = [];
            }
            pushStatusLogIfNotDuplicate(targetKot.kotstatusLogs, {
                newkotStatus: "Cancelled",
                updatedAt: now,
            }, "newkotStatus");
        }

        const allKotsCancelled = (order.kotDetails || []).every(k => k.kotStatus === "Cancelled");
        let kotRefundDelta = 0;

        if (allKotsCancelled) {
            const previousPaymentStatus = order.paymentstatus;
            const newPaymentStatus = previousPaymentStatus === "Paid" ? "Refunded" : "Void";

            order.orderstatus = "Cancelled";
            order.cancelreason = trimmedReason;
            order.cancelledby = actor;
            order.cancelledat = now;
            order.updatedAt = now;
            order.paymentstatus = newPaymentStatus;

            if (previousPaymentStatus === "Paid") {
                const totalPaid = Number(order.totalprice) || 0;
                kotRefundDelta = Math.max(0, Number((totalPaid - (Number(order.refundAmount) || 0)).toFixed(order.decimal || 2)));
                order.refundAmount = totalPaid;
                order.refundDetails = [{
                    refundType: "order",
                    amount: totalPaid,
                    reason: trimmedReason,
                    refundedBy: actor,
                    refundedAt: now,
                }];
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            } else {
                order.refundAmount = 0;
                order.refundDetails = [];
                order.markModified("refundAmount");
                order.markModified("refundDetails");
            }

            if (!Array.isArray(order.statusLogs)) {
                order.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(order.statusLogs, {
                newStatus: "Cancelled",
                updatedByEmployeeName: actor,
                updatedAt: now
            }, "newStatus");

            try {
                const Table = require("../../../models/Owner/ManageTable/table-model");
                const TableModel = ownerDbConnection.model("Table", Table);
                const tableIds = (order.areatabledetails || []).flatMap(area =>
                    (area.tables || []).map(t => t.tableid)
                );
                if (tableIds.length > 0) {
                    await TableModel.updateMany(
                        { branchid: order.branchid, tableid: { $in: tableIds } },
                        { availiblity: "Available" }
                    );
                }
            } catch (tableErr) {
                console.log("Error releasing table upon item cancellation:", tableErr);
            }

            // When all items/KOTs are cancelled, ensure all items retain their amounts
            (order.kotDetails || []).forEach(k => {
                (k.kotItems || []).forEach(item => {
                    const iQty = Number(item.qty ?? item.quantity) || 1;
                    const iPrice = parseFloat(item.price || 0);
                    const iAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const iAddonsTotal = iAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * iQty), 0);
                    item.amount = parseFloat((iPrice * iQty + iAddonsTotal).toFixed(order.decimal || 2));
                });
            });
        } else {
            if (isPaidOrder) {
                // For Paid orders: do NOT recalculate or deduct billing! Keep subtotal and totalprice as paid.
                // Instead, add this item to refundAmount & refundDetails!
                if (!Array.isArray(order.refundDetails)) {
                    order.refundDetails = [];
                }
                const alreadyRefunded = order.refundDetails.some(r => r.itemId === String(targetItem._id || targetItem.itemid));
                if (!alreadyRefunded) {
                    kotRefundDelta = Number((kotRefundDelta + targetItemAmt).toFixed(order.decimal || 2));
                    order.refundAmount = Number(((Number(order.refundAmount) || 0) + targetItemAmt).toFixed(order.decimal || 2));
                    order.refundDetails.push({
                        refundType: "item",
                        itemId: String(targetItem._id || targetItem.itemid || ""),
                        itemname: targetItem.itemname || "",
                        kotNo: Number(targetKot.kotNo),
                        qty: itemQty,
                        amount: targetItemAmt,
                        reason: trimmedReason,
                        refundedBy: actor,
                        refundedAt: now,
                    });
                    order.markModified("refundAmount");
                    order.markModified("refundDetails");
                }
            } else {
                // For UnPaid orders: recalculate order billing so this cancelled item is removed from subtotal, taxes, and total price.
                try {
                    const Branch = require("../../../models/Owner/Main/branch-model");
                    const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
                    const BranchModel = ownerDbConnection.model("Branch", Branch, "branches");
                    const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

                    const branchData = await BranchModel.findOne({ branchid: order.branchid }).lean() || {};
                    const branchSetting = await BranchSettingModel.findOne({ branchid: order.branchid }).lean() || {};
                    const ItemModel = ownerDbConnection.model("Item", Item);
                    const catalogItems = await ItemModel.find().lean();

                    recalculateOrderBilling(order, branchSetting, branchData, {}, branchData.decimal || 2, catalogItems);
                } catch (calcErr) {
                    console.log("Error recalculating order billing after item cancellation:", calcErr);
                }
            }
        }

        order.updatedAt = now;

        try {
            if (!targetItem.inventoryRestored) {
                await restoreInventoryForKotItems(ownerDbConnection, owner.ownerid, order.branchid, [targetItem], order.orderno, targetKot.kotNo, trimmedReason, req.db, { fiscalyearid: order.fiscalyearid });
                targetItem.inventoryRestored = true;
                targetItem.inventoryDeducted = false;
            }
        } catch (invErr) {
            console.error("Error restoring inventory on KOT item cancellation:", invErr);
        }

        await order.save();

        if (allKotsCancelled && (order.coupon?.couponcode || order.coupon?.couponid)) {
            try {
                const { releaseCouponAtomic } = require("../../../utils/couponValidator");
                await releaseCouponAtomic(ownerDbConnection, order.coupon, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (couponErr) {
                console.error("Error releasing coupon on KOT item cancellation:", couponErr);
            }
        }

        if (allKotsCancelled && (order.membership?.membershipid || order.membership?.memberCode)) {
            try {
                const { releaseMembershipAtomic } = require("../../../utils/membershipValidator");
                await releaseMembershipAtomic(ownerDbConnection, order.membership, {
                    orderId: String(order._id),
                    orderno: order.orderno,
                    branchid: order.branchid,
                });
            } catch (memberErr) {
                console.error("Error releasing membership on KOT item cancellation:", memberErr);
            }
        }

        let gatewayRefund = { attempted: false };
        if (kotRefundDelta > 0 && req.body?.refundViaGateway !== false) {
            gatewayRefund = await processGatewayRefundForOrder({
                ownerDbConnection,
                order,
                amount: kotRefundDelta,
                reason: trimmedReason,
                actor,
            });
        }

        // Customer DB order sync
        const syncedCustomerOrder = await syncCustomerOrderCancellation({
            order,
            cancelledItemId: targetItem._id,
            cancelledItem: targetItem,
            cancelledKot: targetKot,
            trimmedReason,
            actor,
            now,
            allKotsCancelled,
        });

        notifyCustomerOnOrderCancellation({
            order,
            customerOrder: syncedCustomerOrder,
            cancelScope: "item",
            cancelledKot: targetKot,
            cancelledItem: targetItem,
            allKotsCancelled,
            cancelReason: trimmedReason,
            owner,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on item cancellation:", notifyErr.message || notifyErr);
        });

        notifyStaffOnOrderCancelled({
            owner,
            order,
            cancelScope: "item",
            cancelledKot: targetKot,
            cancelledItem: targetItem,
            cancelReason: trimmedReason,
            actorEmployeeId: req.user?.employeeid || null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on item cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Item cancelled successfully",
            gatewayRefund,
            order: order.toObject()
        });
    } catch (error) {
        console.log("Error cancelling item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatePaymentStatus = async (req, res) => {
    const { ownerId, id } = req.params;
    const { paymentStatus } = req.body;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: id });
        if (!order) return res.status(404).json({ message: "Order not found" });

        if (order.orderstatus === "Complete" || order.orderstatus === "Completed") {
            let decodedToken = null;
            if (req.token) {
                try {
                    decodedToken = jwt.decode(req.token);
                } catch { }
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

            const isOwner =
                !isManager &&
                (
                    req.userType === "Owner" ||
                    req.userType === "Admin" ||
                    Boolean(req.user && req.user.ownerfirstname != null)
                );

            let actor = "Owner";
            if (isManager) {
                const mgrFirst = req.user?.employeefirstname || "";
                const mgrLast = req.user?.employeelastname || "";
                actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
            } else if (isOwner) {
                const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
                const last = req.user?.ownerlastname || owner?.ownerlastname || "";
                actor = `${first} ${last}`.trim() || "Owner";
            } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
                const empFirst = req.user?.employeefirstname || "";
                const empLast = req.user?.employeelastname || "";
                actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
            }

            const now = new Date().toISOString();
            if (!Array.isArray(order.statusLogs)) {
                order.statusLogs = [];
            }
            pushStatusLogIfNotDuplicate(order.statusLogs, {
                newStatus: paymentStatus,
                updatedByEmployeeName: actor,
                updatedAt: now
            }, "newStatus");

            const previousPaymentStatus = order.paymentstatus;
            order.paymentstatus = paymentStatus;
            order.paymentconfirmemployee = actor;
            order.updatedAt = now;

            // Release tables if Dine-in
            try {
                const Table = require("../../../models/Owner/ManageTable/table-model");
                const TableModel = ownerDbConnection.model("Table", Table);
                const tableIds = (order.areatabledetails || []).flatMap(area =>
                    (area.tables || []).map(t => t.tableid)
                );
                if (tableIds.length > 0) {
                    for (const tId of tableIds) {
                        const otherActive = await OrderModel.findOne({
                            _id: { $ne: order._id },
                            branchid: order.branchid,
                            orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] },
                            "areatabledetails.tables.tableid": tId
                        });
                        if (!otherActive) {
                            await TableModel.updateOne(
                                { branchid: order.branchid, tableid: tId },
                                { availiblity: "Available" }
                            );
                        }
                    }
                }
            } catch (tableErr) {
                console.log("Error releasing table upon payment update:", tableErr);
            }

            await order.save();

            // Customer DB order sync
            let syncedCustomerDb = null;
            let syncedCustomerOrder = null;
            try {
                await connectCustomerDB();
                const customerDbConnection = getCustomerDBConnection();
                if (customerDbConnection) {
                    syncedCustomerDb = customerDbConnection;
                    const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                    const baseCustQuery = {
                        orderno: Number(order.orderno),
                        branchid: Number(order.branchid),
                        fiscalyearid: Number(order.fiscalyearid),
                    };
                    const custQuery = order.customerid
                        ? { ...baseCustQuery, customerid: Number(order.customerid) }
                        : baseCustQuery;
                    let customerOrder = await CustomerOrderModel.findOne(custQuery);
                    if (!customerOrder && order.customerid) {
                        customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
                    }
                    if (customerOrder) {
                        customerOrder.paymentstatus = paymentStatus;
                        customerOrder.paymentconfirmemployee = actor;
                        customerOrder.updatedAt = now;
                        if (!Array.isArray(customerOrder.statusLogs)) {
                            customerOrder.statusLogs = [];
                        }
                        pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                            newStatus: paymentStatus,
                            updatedByEmployeeName: actor,
                            updatedAt: now
                        }, "newStatus");

                        await customerOrder.save();
                        syncedCustomerOrder = customerOrder;
                    } else {
                        console.warn(`Customer order #${order.orderno} not found in CustomerDB for payment update.`);
                    }
                }
            } catch (custErr) {
                console.log("Error syncing customer order payment status:", custErr);
            }

            if (
                String(previousPaymentStatus || "").trim().toLowerCase()
                !== String(paymentStatus || "").trim().toLowerCase()
            ) {
                notifyCustomerOnPaymentStatusUpdate({
                    order,
                    customerOrder: syncedCustomerOrder,
                    previousPaymentStatus,
                    paymentStatus,
                    owner,
                    ownerDbConnection,
                    customerDb: syncedCustomerDb,
                }).catch((notifyErr) => {
                    console.error("[Notification] Error notifying customer on payment status update:", notifyErr.message || notifyErr);
                });
            }

            return res.status(200).json({
                message: `Payment status updated to ${paymentStatus}`,
                order: {
                    ...order.toObject(),
                    orderStatus: order.orderstatus,
                    paymentStatus: order.paymentstatus,
                }
            });
        } else {
            return res.status(400).json({ message: "Payment can only be marked as Paid when order is Complete" });
        }
    } catch (error) {
        console.log("Error updating payment status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_delivery_driver_employees = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) {
            return res.status(400).json({ message: "Owner ID and Branch ID are required." });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const drivers = await EmployeeModel.find(
            {
                ownerid: parseInt(owner.ownerid),
                branchid: parseInt(branchId),
                role: "Delivery Driver",
                status: true,
                availabilitystatus: "Active",
            },
            {
                employeeid: 1,
                employeefirstname: 1,
                employeelastname: 1,
                phone: 1,
                profileurl: 1,
                branchid: 1,
                ownerid: 1,
                role: 1,
            }
        );

        return res.status(200).json({ drivers });
    } catch (error) {
        console.log("Error fetching delivery driver employees:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assign_driver_to_order = async (req, res) => {
    try {
        const { orderId, ownerId, branchId } = req.params;
        const { employeeId } = req.body;

        if (!orderId || !ownerId || !branchId || !employeeId) {
            return res.status(400).json({ message: "orderId, ownerId, branchId, and employeeId are required." });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);

        const driver = await EmployeeModel.findOne({
            employeeid: employeeId,
            ownerid: parseInt(owner.ownerid),
            branchid: parseInt(branchId),
            role: "Delivery Driver",
            status: true,
            availabilitystatus: "Active",
        });

        if (!driver) {
            return res.status(404).json({ message: "Delivery driver not found or not active for this branch." });
        }

        const driverFullName = `${driver.employeefirstname || ''} ${driver.employeelastname || ''}`.trim() || driver.employeename || 'Delivery Driver';
        const assignedAt = new Date().toISOString();

        const existingOrder = await OrderModel.findOne({
            _id: orderId,
            ownerid: parseInt(owner.ownerid),
            branchid: parseInt(branchId),
        });

        if (!existingOrder) {
            return res.status(404).json({ message: "Order not found." });
        }

        if (existingOrder.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cannot assign driver to a cancelled order." });
        }

        if (existingOrder.ordertype !== "Delivery") {
            return res.status(400).json({ message: "Driver can only be assigned to Delivery orders." });
        }

        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }

        const previousDriverId = existingOrder.assignedDriverId;
        const previousOrderStatus = existingOrder.orderstatus;
        const isReassigned = Boolean(previousDriverId && Number(previousDriverId) !== Number(driver.employeeid));
        const shouldNotifyDriverAssigned =
            !previousDriverId ||
            Number(previousDriverId) !== Number(driver.employeeid) ||
            previousOrderStatus !== "Driver Assigned";

        existingOrder.orderstatus = "Driver Assigned";
        if (!existingOrder.employeename) {
            existingOrder.employeeid = req.user?.employeeid || owner?.ownerid;
            existingOrder.employeename = actor;
        }
        existingOrder.assignedDriverId = driver.employeeid;
        existingOrder.assignedDriverName = driverFullName;
        existingOrder.driverAssignedAt = assignedAt;
        existingOrder.updatedAt = assignedAt;

        if (!Array.isArray(existingOrder.statusLogs)) {
            existingOrder.statusLogs = [];
        }
        existingOrder.statusLogs.push({
            newStatus: "Driver Assigned",
            updatedByEmployeeName: actor,
            updatedAt: assignedAt,
        });

        (existingOrder.kotDetails || []).forEach((kot) => {
            const isKotCancelled = String(kot.kotStatus || "").toLowerCase() === "cancelled";
            if (!isKotCancelled && kot.kotStatus !== "Completed") {
                kot.kotStatus = "Completed";
                if (!Array.isArray(kot.kotstatusLogs)) kot.kotstatusLogs = [];
                kot.kotstatusLogs.push({
                    newkotStatus: "Completed",
                    updatedAt: assignedAt,
                });
            }

            if (!isKotCancelled) {
                (kot.kotItems || []).forEach((item) => {
                    const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled";
                    if (!isItemCancelled && item.itemStatus !== "Completed") {
                        item.itemStatus = "Completed";
                        if (!Array.isArray(item.itemstatusLogs)) item.itemstatusLogs = [];
                        item.itemstatusLogs.push({
                            newitemStatus: "Completed",
                            updatedAt: assignedAt,
                        });
                    }
                });
            }
        });

        await existingOrder.save();

        const updatedOwnerOrder = existingOrder;

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        let updatedCustomerOrder = null;

        if (customerDbConnection) {
            const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
            const baseCustQuery = {
                orderno: updatedOwnerOrder.orderno,
                fiscalyearid: updatedOwnerOrder.fiscalyearid,
                branchid: updatedOwnerOrder.branchid,
            };
            const custQuery = updatedOwnerOrder.customerid
                ? { ...baseCustQuery, customerid: updatedOwnerOrder.customerid }
                : baseCustQuery;
            let customerOrder = await CustomerOrderModel.findOne(custQuery);
            if (!customerOrder && updatedOwnerOrder.customerid) {
                customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
            }

            if (customerOrder) {
                customerOrder.orderstatus = "Driver Assigned";
                if (!customerOrder.employeename) {
                    customerOrder.employeeid = req.user?.employeeid || owner?.ownerid;
                    customerOrder.employeename = actor;
                }
                customerOrder.assignedDriverId = driver.employeeid;
                customerOrder.assignedDriverName = driverFullName;
                customerOrder.driverAssignedAt = assignedAt;
                customerOrder.updatedAt = assignedAt;

                if (!Array.isArray(customerOrder.statusLogs)) {
                    customerOrder.statusLogs = [];
                }
                customerOrder.statusLogs.push({
                    newStatus: "Driver Assigned",
                    updatedByEmployeeName: actor,
                    updatedAt: assignedAt,
                });

                (customerOrder.items || []).forEach((item) => {
                    if (String(item.itemStatus || "").toLowerCase() !== "cancelled") {
                        item.itemStatus = "Completed";
                    }
                });

                updatedCustomerOrder = await customerOrder.save();
            } else {
                console.warn(`Customer order (orderno: ${updatedOwnerOrder.orderno}) not found in customer DB.`);
            }
        }

        if (shouldNotifyDriverAssigned) {
            notifyCustomerOnDriverAssigned({
                order: updatedOwnerOrder,
                customerOrder: updatedCustomerOrder,
                driverName: driverFullName,
                driverId: driver.employeeid,
                isReassigned,
                owner,
                ownerDbConnection,
                customerDb: customerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on driver assignment:", notifyErr.message || notifyErr);
            });

            notifyDriverOnOrderAssigned({
                owner,
                order: updatedOwnerOrder,
                driverId: driver.employeeid,
                driverName: driverFullName,
                previousDriverId,
                isReassigned,
                assignedByName: actor,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying driver on driver assignment:", notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            message: `Driver ${driverFullName} assigned to order successfully.`,
            order: updatedOwnerOrder,
            customerOrder: updatedCustomerOrder,
        });
    } catch (error) {
        console.log("Error assigning driver to order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const complete_order = async (req, res) => {
    const { ownerId, id } = req.params;

    try {
        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to complete the order" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: id });
        if (!order) return res.status(404).json({ message: "Order not found" });

        const isDelivery = String(order.ordertype || "").trim().toLowerCase() === "delivery";
        const targetStatus = isDelivery ? "Delivered" : "Completed";

        if (order.orderstatus === "Completed" || order.orderstatus === "Complete") {
            return res.status(400).json({ message: "Order is already completed" });
        }

        if (order.orderstatus === "Delivered") {
            return res.status(400).json({ message: "Order is already delivered" });
        }

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: isDelivery ? "Cancelled order cannot be marked as delivered" : "Cancelled order cannot be completed" });
        }

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }
        const now = new Date().toISOString();

        order.orderstatus = targetStatus;
        order.updatedAt = now;

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: targetStatus,
            updatedByEmployeeName: actor,
            updatedAt: now
        }, "newStatus");

        // Complete all uncompleted and non-cancelled KOTs & items
        if (Array.isArray(order.kotDetails)) {
            order.kotDetails.forEach((kot) => {
                const isKotCancelled = String(kot.kotStatus || "").toLowerCase() === "cancelled";
                if (!isKotCancelled && kot.kotStatus !== "Completed") {
                    kot.kotStatus = "Completed";
                    if (!Array.isArray(kot.kotstatusLogs)) {
                        kot.kotstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(kot.kotstatusLogs, {
                        newkotStatus: "Completed",
                        updatedAt: now,
                    }, "newkotStatus");
                }
                if (!isKotCancelled && Array.isArray(kot.kotItems)) {
                    kot.kotItems.forEach((item) => {
                        const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled";
                        if (!isItemCancelled && item.itemStatus !== "Completed") {
                            item.itemStatus = "Completed";
                            if (!Array.isArray(item.itemstatusLogs)) {
                                item.itemstatusLogs = [];
                            }
                            pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                                newitemStatus: "Completed",
                                updatedAt: now,
                            }, "newitemStatus");
                        }
                    });
                }
            });
        }

        // Release tables if Dine-in
        try {
            const Table = require("../../../models/Owner/ManageTable/table-model");
            const TableModel = ownerDbConnection.model("Table", Table);
            const tableIds = (order.areatabledetails || []).flatMap(area =>
                (area.tables || []).map(t => t.tableid)
            );
            if (tableIds.length > 0) {
                for (const tId of tableIds) {
                    const otherActive = await OrderModel.findOne({
                        _id: { $ne: order._id },
                        branchid: order.branchid,
                        orderstatus: { $nin: ["Completed", "Complete", "Cancelled", "Canceled", "Delivered"] },
                        "areatabledetails.tables.tableid": tId
                    });
                    if (!otherActive) {
                        await TableModel.updateOne(
                            { branchid: order.branchid, tableid: tId },
                            { availiblity: "Available" }
                        );
                    }
                }
            }
        } catch (tableErr) {
            console.log("Error releasing table upon order completion:", tableErr);
        }

        await order.save();

        // Customer DB order sync
        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;
        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                syncedCustomerDb = customerDbConnection;
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const baseCustQuery = {
                    orderno: Number(order.orderno),
                    branchid: Number(order.branchid),
                    fiscalyearid: Number(order.fiscalyearid),
                };
                const custQuery = order.customerid
                    ? { ...baseCustQuery, customerid: Number(order.customerid) }
                    : baseCustQuery;
                let customerOrder = await CustomerOrderModel.findOne(custQuery);
                if (!customerOrder && order.customerid) {
                    customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
                }
                if (customerOrder) {
                    customerOrder.orderstatus = targetStatus;
                    customerOrder.updatedAt = now;
                    if (!Array.isArray(customerOrder.statusLogs)) {
                        customerOrder.statusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                        newStatus: targetStatus,
                        updatedByEmployeeName: actor,
                        updatedAt: now
                    }, "newStatus");

                    (customerOrder.items || []).forEach((item) => {
                        if (item.itemStatus !== "Cancelled") {
                            item.itemStatus = "Completed";
                        }
                    });

                    await customerOrder.save();
                    syncedCustomerOrder = customerOrder;
                }
            }
        } catch (custErr) {
            console.log("Error syncing customer order completion:", custErr);
        }

        if (isDelivery) {
            notifyCustomerOnDeliveryStatusUpdate({
                order,
                customerOrder: syncedCustomerOrder,
                orderStatus: "Delivered",
                driverName: order.assignedDriverName || actor,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on delivery status update:", notifyErr.message || notifyErr);
            });

            notifyCashiersOnDeliveryStatusUpdate({
                owner,
                order,
                orderStatus: "Delivered",
                driverName: order.assignedDriverName || actor,
                actorEmployeeId: null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying cashiers on delivery status update:", notifyErr.message || notifyErr);
            });
        } else {
            notifyCustomerOnOrderCompletion({
                order,
                customerOrder: syncedCustomerOrder,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying customer on order completion:", notifyErr.message || notifyErr);
            });
        }

        evaluateAutoTierMembershipsForOrder({
            ownerDbConnection,
            owner,
            order,
            customerDb: syncedCustomerDb,
        }).catch((tierErr) => {
            console.error("[AutoTier] Error evaluating tier on order completion:", tierErr.message || tierErr);
        });

        return res.status(200).json({
            message: isDelivery ? "Order delivered successfully" : "Order completed successfully",
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
            }
        });
    } catch (error) {
        console.log("Error completing order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const mark_order_on_the_way = async (req, res) => {
    const { ownerId, id } = req.params;

    try {
        let decodedToken = null;
        if (req.token) {
            try {
                decodedToken = jwt.decode(req.token);
            } catch { }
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

        const isOwner =
            !isManager &&
            (
                req.userType === "Owner" ||
                req.userType === "Admin" ||
                Boolean(req.user && req.user.ownerfirstname != null)
            );

        if (!isOwner && !isManager) {
            return res.status(403).json({ message: "Only owner and manager have access to update order status" });
        }

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const order = await OrderModel.findOne({ _id: id });
        if (!order) return res.status(404).json({ message: "Order not found" });

        const isDelivery = String(order.ordertype || "").trim().toLowerCase() === "delivery";
        if (!isDelivery) {
            return res.status(400).json({ message: "Only delivery orders can be marked as On the Way" });
        }

        if (order.orderstatus === "On the Way") {
            return res.status(400).json({ message: "Order is already on the way" });
        }

        if (order.orderstatus === "Delivered" || order.orderstatus === "Completed" || order.orderstatus === "Complete") {
            return res.status(400).json({ message: "Order is already completed or delivered" });
        }

        if (order.orderstatus === "Cancelled") {
            return res.status(400).json({ message: "Cancelled order cannot be marked as on the way" });
        }

        let actor = "Owner";
        if (isManager) {
            const mgrFirst = req.user?.employeefirstname || "";
            const mgrLast = req.user?.employeelastname || "";
            actor = `${mgrFirst} ${mgrLast}`.trim() || req.user?.employeename || decodedToken?.name || "Manager";
        } else if (isOwner) {
            const first = req.user?.ownerfirstname || owner?.ownerfirstname || "";
            const last = req.user?.ownerlastname || owner?.ownerlastname || "";
            actor = `${first} ${last}`.trim() || "Owner";
        } else if (req.user?.employeefirstname || req.user?.employeelastname || req.user?.employeename) {
            const empFirst = req.user?.employeefirstname || "";
            const empLast = req.user?.employeelastname || "";
            actor = `${empFirst} ${empLast}`.trim() || req.user?.employeename || "Employee";
        }
        const now = new Date().toISOString();

        order.orderstatus = "On the Way";
        order.updatedAt = now;

        if (!Array.isArray(order.statusLogs)) {
            order.statusLogs = [];
        }
        pushStatusLogIfNotDuplicate(order.statusLogs, {
            newStatus: "On the Way",
            updatedByEmployeeName: actor,
            updatedAt: now
        }, "newStatus");

        // Mark any non-cancelled KOTs and items as Completed if not already
        if (Array.isArray(order.kotDetails)) {
            order.kotDetails.forEach((kot) => {
                const isKotCancelled = String(kot.kotStatus || "").toLowerCase() === "cancelled";
                if (!isKotCancelled && kot.kotStatus !== "Completed") {
                    kot.kotStatus = "Completed";
                    if (!Array.isArray(kot.kotstatusLogs)) {
                        kot.kotstatusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(kot.kotstatusLogs, {
                        newkotStatus: "Completed",
                        updatedAt: now,
                    }, "newkotStatus");
                }
                if (!isKotCancelled && Array.isArray(kot.kotItems)) {
                    kot.kotItems.forEach((item) => {
                        const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled";
                        if (!isItemCancelled && item.itemStatus !== "Completed") {
                            item.itemStatus = "Completed";
                            if (!Array.isArray(item.itemstatusLogs)) {
                                item.itemstatusLogs = [];
                            }
                            pushStatusLogIfNotDuplicate(item.itemstatusLogs, {
                                newitemStatus: "Completed",
                                updatedAt: now,
                            }, "newitemStatus");
                        }
                    });
                }
            });
        }

        await order.save();

        // Customer DB order sync
        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;
        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                syncedCustomerDb = customerDbConnection;
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const baseCustQuery = {
                    orderno: Number(order.orderno),
                    branchid: Number(order.branchid),
                    fiscalyearid: Number(order.fiscalyearid),
                };
                const custQuery = order.customerid
                    ? { ...baseCustQuery, customerid: Number(order.customerid) }
                    : baseCustQuery;
                let customerOrder = await CustomerOrderModel.findOne(custQuery);
                if (!customerOrder && order.customerid) {
                    customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
                }
                if (customerOrder) {
                    customerOrder.orderstatus = "On the Way";
                    customerOrder.updatedAt = now;
                    if (!Array.isArray(customerOrder.statusLogs)) {
                        customerOrder.statusLogs = [];
                    }
                    pushStatusLogIfNotDuplicate(customerOrder.statusLogs, {
                        newStatus: "On the Way",
                        updatedByEmployeeName: actor,
                        updatedAt: now
                    }, "newStatus");

                    await customerOrder.save();
                    syncedCustomerOrder = customerOrder;
                }
            }
        } catch (custErr) {
            console.log("Error syncing customer order On the Way status:", custErr);
        }

        notifyCustomerOnDeliveryStatusUpdate({
            order,
            customerOrder: syncedCustomerOrder,
            orderStatus: "On the Way",
            driverName: order.assignedDriverName || actor,
            owner,
            ownerDbConnection,
            customerDb: syncedCustomerDb,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying customer on delivery status update:", notifyErr.message || notifyErr);
        });

        notifyCashiersOnDeliveryStatusUpdate({
            owner,
            order,
            orderStatus: "On the Way",
            driverName: order.assignedDriverName || actor,
            actorEmployeeId: null,
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying cashiers on delivery status update:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: "Order marked as On the Way successfully",
            order: {
                ...order.toObject(),
                orderStatus: order.orderstatus,
            }
        });
    } catch (error) {
        console.log("Error marking order on the way:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const apply_coupon_to_order = async (req, res) => {
    try {
        const { ownerId, orderId } = req.params;
        const { couponcode, couponCode, removeCoupon = false, channel = "pos" } = req.body;

        if (!/^[0-9a-fA-F]{24}$/.test(String(orderId || ""))) {
            return res.status(400).json({ message: "Invalid order ID." });
        }

        const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const {
            applyOrRemoveCouponOnOrder,
            syncBillingFieldsToCustomerOrder,
        } = require("../../../utils/orderCouponHelper");
        const Branch = require("../../../models/Owner/Main/branch-model");
        const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");

        const adminDb = await resolveAdminConnection(req);
        const ownerQuery = /^[0-9a-fA-F]{24}$/.test(String(ownerId))
            ? { _id: ownerId }
            : { ownerid: Number(ownerId) };
        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);

        const existingOrder = await OrderModel.findOne({ _id: orderId });
        if (!existingOrder) return res.status(404).json({ message: "Order not found." });

        const [branchData, branchSetting, miscSetting, catalogItems] = await Promise.all([
            BranchModel.findOne({ branchid: existingOrder.branchid }).lean(),
            BranchSettingModel.findOne({ branchid: existingOrder.branchid, businessid: existingOrder.businessid }).lean()
                || BranchSettingModel.findOne({ branchid: existingOrder.branchid }).lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            ItemModel.find().lean(),
        ]);

        const applyResult = await applyOrRemoveCouponOnOrder({
            ownerDbConnection,
            adminDb,
            ownerId: owner.ownerid,
            order: existingOrder,
            branchSetting: branchSetting || {},
            branchData: branchData || {},
            catalogItems,
            couponCode: couponcode ?? couponCode ?? "",
            removeCoupon: Boolean(removeCoupon),
            channel,
            timeZone: miscSetting?.timeZone || "UTC",
            decimalPlaces: branchData?.decimal ?? existingOrder.decimal ?? 2,
        });

        if (applyResult.errorStatus) {
            return res.status(applyResult.errorStatus).json({ message: applyResult.errorMessage });
        }

        const updatedOrder = applyResult.order;

        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection && updatedOrder.customerid) {
                const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                const custOrder = await CustomerOrderModel.findOne({
                    orderno: updatedOrder.orderno,
                    customerid: updatedOrder.customerid,
                    fiscalyearid: updatedOrder.fiscalyearid,
                    branchid: updatedOrder.branchid,
                });
                if (custOrder) {
                    syncBillingFieldsToCustomerOrder(updatedOrder, custOrder);
                    custOrder.updatedAt = updatedOrder.updatedAt;
                    await custOrder.save();
                }
            }
        } catch (syncErr) {
            console.warn("CustomerOrder coupon sync warning in Owner:", syncErr.message || syncErr);
        }

        return res.status(200).json({
            message: applyResult.message,
            order: updatedOrder,
            discountAmount: updatedOrder.discountAmount || 0,
            coupon: updatedOrder.coupon || null,
            membershipDiscountAmount: updatedOrder.membershipDiscountAmount || 0,
            membership: updatedOrder.membership || null,
        });
    } catch (error) {
        console.log("Error applying coupon to order:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    complete_order,
    mark_order_on_the_way,
    getAllOrderStatusDetails,
    getOrderDetail,
    updatePaymentStatus,
    cancel_order,
    cancel_kot,
    cancel_kot_item,
    get_delivery_driver_employees,
    assign_driver_to_order,
    apply_coupon_to_order,
};