const { recalculateOrderBilling, calculateOrderBilling } = require("../../../utils/orderBillingRecalculator");
const { buildStationKotDetails } = require("../../../utils/kotStationRouterHelper");
const { validateUnlimitedDealOrder } = require("../../../utils/dealValidation");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { evaluateBranchOperatingHours } = require("../../../utils/branchOperatingHoursHelper");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Item = require("../../../models/Owner/Menu/item-model");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const CustomerModel = require("../../../models/UserType/customer-model");
const ReviewSchema = require("../../../models/Customer/Order/review-model");
const OwnerReviewSchema = require("../../../models/Owner/Home/review-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const Customer = require("../../../models/UserType/customer-model");
const Order = require("../../../models/Owner/Home/Order-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const ManageAddress = require("../../../models/Customer/Profile/manageaddress-model");
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const mongoose = require("mongoose");
const { parseFiscalBoundaryUtc } = require("../../../utils/parseFiscalBoundaryUtc");
const { deductInventoryForKotItems } = require("../../OwnerPanel/Inventory/inventory-deduction-helper");
const {
    notifyOwnerOnNewOrder,
    notifyBranchStaffOnNewOrder,
    notifyStaffOnOrderItemsAdded,
} = require("../../../utils/fcmNotificationService");
const {
    resolveCustomerDateTimeSettings,
    attachOrderDateTime,
    attachTimestampFields,
    formatCalendarDateByCustomerSettings,
} = require("../../../utils/customerDateTimeHelper");

function consolidateDealItems(items, dec = 2) {
    if (!Array.isArray(items) || items.length <= 1) return items || [];

    const hasSplitDeals = items.some(
        (it, idx) => (it.isDeal || it.dealsbundlesid || (Array.isArray(it.bundleItems) && it.bundleItems.length > 0)) &&
            items.slice(idx + 1).some(other =>
                (other.isDeal || other.dealsbundlesid || (Array.isArray(other.bundleItems) && other.bundleItems.length > 0)) &&
                ((it.dealsbundlesid != null && other.dealsbundlesid != null && String(it.dealsbundlesid) === String(other.dealsbundlesid)) ||
                    (String(it.itemname || it.name || it.productname || "").trim().toLowerCase() === String(other.itemname || other.name || other.productname || "").trim().toLowerCase()))
            )
    );

    if (!hasSplitDeals) return items;

    const result = [];
    const dealMap = new Map();

    items.forEach((item) => {
        const isDeal = Boolean(
            item.isDeal ||
            item.isdeal ||
            item.dealsbundlesid ||
            item.bundletype ||
            (Array.isArray(item.bundleItems) && item.bundleItems.length > 0) ||
            (Array.isArray(item.bundleitems) && item.bundleitems.length > 0)
        );

        if (!isDeal) {
            result.push(item);
            return;
        }

        const dId = item.dealsbundlesid != null ? String(item.dealsbundlesid) : null;
        const dName = String(item.itemname || item.name || item.productname || "").trim().toLowerCase();
        const groupKey = dId ? `deal_id_${dId}` : `deal_name_${dName}`;

        if (!dealMap.has(groupKey)) {
            const rawObj = item.toObject ? item.toObject() : item;
            const cloned = {
                ...rawObj,
                bundleItems: Array.isArray(rawObj.bundleItems)
                    ? [...rawObj.bundleItems]
                    : (Array.isArray(rawObj.bundleitems) ? [...rawObj.bundleitems] : []),
                addons: Array.isArray(rawObj.addons) ? [...rawObj.addons] : [],
            };
            dealMap.set(groupKey, cloned);
            result.push(cloned);
        } else {
            const existing = dealMap.get(groupKey);

            // Merge bundleItems
            const incomingBundleItems = Array.isArray(item.bundleItems)
                ? item.bundleItems
                : (Array.isArray(item.bundleitems) ? item.bundleitems : []);
            incomingBundleItems.forEach((bi) => {
                const biName = String(bi.itemname || bi.name || "").trim().toLowerCase();
                const biId = bi.itemid != null ? String(bi.itemid) : null;
                const exists = existing.bundleItems.some((eBi) => {
                    const eBiName = String(eBi.itemname || eBi.name || "").trim().toLowerCase();
                    const eBiId = eBi.itemid != null ? String(eBi.itemid) : null;
                    return (biId && eBiId && biId === eBiId) || (biName && eBiName && biName === eBiName);
                });
                if (!exists) {
                    existing.bundleItems.push(bi);
                }
            });

            // Merge addons
            const incomingAddons = Array.isArray(item.addons) ? item.addons : [];
            incomingAddons.forEach((addon) => {
                const aName = String(addon.addonname || addon.name || "").trim().toLowerCase();
                const aId = addon.addonid != null ? String(addon.addonid) : (addon.id != null ? String(addon.id) : null);
                const exists = existing.addons.some((eAddon) => {
                    const eAName = String(eAddon.addonname || eAddon.name || "").trim().toLowerCase();
                    const eAId = eAddon.addonid != null ? String(eAddon.addonid) : (eAddon.id != null ? String(eAddon.id) : null);
                    return (aId && eAId && aId === eAId) || (aName && eAName && aName === eAName);
                });
                if (!exists) {
                    existing.addons.push(addon);
                }
            });

            // Price: prioritize non-zero price
            if ((!existing.price || Number(existing.price) === 0) && Number(item.price) > 0) {
                existing.price = item.price;
            }

            if (item.itemStatus === "Cancelled") {
                existing.itemStatus = "Cancelled";
                existing.cancelreason = existing.cancelreason || item.cancelreason;
                existing.cancelledby = existing.cancelledby || item.cancelledby;
                existing.cancelledat = existing.cancelledat || item.cancelledat;
            }
        }
    });

    // Re-calculate amounts for merged deals
    result.forEach((it) => {
        const isDeal = Boolean(it.isDeal || it.isdeal || it.dealsbundlesid || it.bundletype);
        if (isDeal) {
            const qty = Number(it.qty ?? it.quantity) || 1;
            const price = parseFloat(it.price || 0);
            const addonsTotal = (it.addons || [])
                .filter((a) => a.selected === true || a.selected === undefined)
                .reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * qty), 0);
            it.amount = parseFloat((price * qty + addonsTotal).toFixed(dec));
        }
    });

    return result;
}

const resolveDeliveryLocation = async (customerDbConnection, customer, locationid) => {
    if (locationid === undefined || locationid === null || locationid === "") {
        return { error: "Location is required for Delivery orders." };
    }

    const ManageAddressModel = ManageAddress(customerDbConnection);
    let manageAddress = null;

    if (typeof locationid === "string" && /^[0-9a-fA-F]{24}$/.test(locationid)) {
        manageAddress = await ManageAddressModel.findOne({
            _id: locationid,
            customerid: customer.customerid,
        });
    }

    if (!manageAddress) {
        const parsedAddressId = parseInt(locationid, 10);
        if (!isNaN(parsedAddressId)) {
            manageAddress = await ManageAddressModel.findOne({
                addressid: parsedAddressId,
                customerid: customer.customerid,
            });
        }
    }

    if (!manageAddress) {
        return { error: "Delivery location not found." };
    }

    return {
        locationid: manageAddress.addressid,
        locationdetails: {
            addressid: manageAddress.addressid,
            address: manageAddress.address,
            addresstype: manageAddress.addresstype,
            city: manageAddress.city,
            state: manageAddress.state,
            country: manageAddress.country,
            postalcode: manageAddress.postalcode,
        },
    };
};


const get_order = async (req, res) => {
    try {
        const customer = await CustomerModel(req.db).findOne({ _id: req.params.customerId });
        if (!customer) {
            return res.status(404).json({ message: "Customer not found." });
        }
        const CustomerOrderModel = req.db.model("CustomerOrder", CustomerOrderSchema);
        const [orders, dtSettings] = await Promise.all([
            CustomerOrderModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 }),
            resolveCustomerDateTimeSettings(customer, req.db),
        ]);

        if (!orders) {
            return res.status(404).json({ message: "No orders found for this customer." });
        }

        const formattedOrders = orders.map(order => {
            let totalPrice = order.totalprice;
            if (order.orderstatus === "Cancelled" && (!totalPrice || Number(totalPrice) === 0)) {
                let subtotal = 0;
                (order.items || []).forEach(i => {
                    const itemQty = Number(i.qty ?? i.quantity) || 1;
                    const itemPrice = parseFloat(i.price || 0);
                    const selectedAddons = (i.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    subtotal += (itemPrice * itemQty + addonsTotal);
                });
                if (subtotal > 0) {
                    totalPrice = parseFloat((subtotal + (Number(order.totaltax) || 0)).toFixed(order.decimal || 2));
                }
            }
            return attachOrderDateTime({
                ...order.toObject(),
                totalprice: totalPrice
            }, dtSettings);
        });

        return res.status(200).json(formattedOrders);
    } catch (error) {
        console.log("Error fetching orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const get_orderdetails = async (req, res) => {
    try {
        const CustomerOrderModel = req.db.model("CustomerOrder", CustomerOrderSchema);
        const order = await CustomerOrderModel.findOne({ _id: req.params.orderId });
        if (!order) return res.status(404).json({ message: "No orders found for this customer." });

        try {
            if (order.ownerid && order.orderno) {
                await connectAdminDB();
                const adminDbConnection = getAdminDBConnection() || req.app?.locals?.mainDB;
                const owner = adminDbConnection
                    ? await Owner(adminDbConnection)
                        .findOne({ ownerid: Number(order.ownerid) })
                        .select("dbName")
                        .lean()
                    : null;
                const ownerDbConnection = owner?.dbName
                    ? await getDatabaseConnection(owner.dbName)
                    : null;
                if (ownerDbConnection) {
                    const OrderModel = ownerDbConnection.model("Order", Order);
                    const ownerOrder = await OrderModel.findOne({
                        branchid: order.branchid,
                        orderno: order.orderno,
                    }).select("orderstatus paymentstatus paymentmethod paymentTransactionRef paymentProvider providerPaymentId statusLogs membership membershipDiscountAmount").lean();

                    if (ownerOrder) {
                        let needsSyncSave = false;
                        if (ownerOrder.orderstatus && ownerOrder.orderstatus !== order.orderstatus) {
                            order.orderstatus = ownerOrder.orderstatus;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.paymentstatus && ownerOrder.paymentstatus !== order.paymentstatus) {
                            order.paymentstatus = ownerOrder.paymentstatus;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.paymentmethod && ownerOrder.paymentmethod !== order.paymentmethod) {
                            order.paymentmethod = ownerOrder.paymentmethod;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.paymentTransactionRef && ownerOrder.paymentTransactionRef !== order.paymentTransactionRef) {
                            order.paymentTransactionRef = ownerOrder.paymentTransactionRef;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.paymentProvider && ownerOrder.paymentProvider !== order.paymentProvider) {
                            order.paymentProvider = ownerOrder.paymentProvider;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.providerPaymentId && ownerOrder.providerPaymentId !== order.providerPaymentId) {
                            order.providerPaymentId = ownerOrder.providerPaymentId;
                            needsSyncSave = true;
                        }
                        if (ownerOrder.membership && !order.membership) {
                            order.membership = ownerOrder.membership;
                            order.markModified("membership");
                            needsSyncSave = true;
                        }
                        const ownerMemberDisc = Number(ownerOrder.membershipDiscountAmount || 0);
                        if (ownerMemberDisc > 0 && Number(order.membershipDiscountAmount || 0) !== ownerMemberDisc) {
                            order.membershipDiscountAmount = ownerMemberDisc;
                            needsSyncSave = true;
                        }
                        if (needsSyncSave) {
                            if (Array.isArray(ownerOrder.statusLogs) && ownerOrder.statusLogs.length > 0) {
                                order.statusLogs = ownerOrder.statusLogs;
                            }
                            await order.save().catch(e => console.log("Error auto-syncing customer order status from owner order:", e));
                        }
                    }
                }
            }
        } catch (syncErr) {
            console.log("Error checking owner order in get_orderdetails:", syncErr);
        }

        if (Array.isArray(order.items) && order.items.length > 1) {
            const consolidated = consolidateDealItems(order.items, Number(order.decimal) || 2);
            if (consolidated.length !== order.items.length) {
                order.items = consolidated;
                order.markModified("items");
                await order.save().catch(e => console.log("Error saving consolidated customer items:", e));
            }
        }


        const isCustomerOrderPaid = order.paymentstatus === "Paid" || order.paymentstatus === "Refunded";
        if (isCustomerOrderPaid) {
            let custNeedsSave = false;
            const dec = Number(order.decimal) || 2;
            (order.items || []).forEach(item => {
                const itemQty = Number(item.qty ?? item.quantity) || 1;
                const itemPrice = parseFloat(item.price || 0);
                const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                const regularAmount = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(dec));

                if (!item.amount || Number(item.amount) === 0) {
                    item.amount = regularAmount;
                    custNeedsSave = true;
                }
            });
            if (custNeedsSave) {
                order.markModified("items");
                await order.save().catch(e => console.log("Error saving restored customer items:", e));
            }
        }

        // If order status is Cancelled or Paid with cancelled items, compute and ensure refundAmount
        let computedCustomerRefund = Number(order.refundAmount) || 0;
        let customerRefundDetails = Array.isArray(order.refundDetails) ? [...order.refundDetails] : [];

        if (computedCustomerRefund === 0 && (order.paymentstatus === "Paid" || order.paymentstatus === "Refunded")) {
            if (order.orderstatus === "Cancelled") {
                computedCustomerRefund = Number(order.totalprice) || 0;
                if (computedCustomerRefund > 0) {
                    customerRefundDetails.push({
                        refundType: "order",
                        amount: computedCustomerRefund,
                        reason: order.cancelreason || "",
                        refundedBy: order.cancelledby || "",
                        refundedAt: order.cancelledat || order.updatedAt,
                    });
                }
            } else if (Array.isArray(order.items)) {
                order.items.forEach(item => {
                    if (item.itemStatus === "Cancelled") {
                        const itemQty = Number(item.qty ?? item.quantity) || 1;
                        const itemPrice = parseFloat(item.price || 0);
                        const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                        const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                        const itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                        computedCustomerRefund += itemAmt;
                        customerRefundDetails.push({
                            refundType: "item",
                            itemId: String(item._id || item.itemid || ""),
                            itemname: item.itemname || "",
                            qty: itemQty,
                            amount: itemAmt,
                            reason: item.cancelreason || "",
                            refundedBy: item.cancelledby || "",
                            refundedAt: item.cancelledat || order.updatedAt,
                        });
                    }
                });
            }

            if (computedCustomerRefund > 0) {
                order.refundAmount = Number(computedCustomerRefund.toFixed(order.decimal || 2));
                order.refundDetails = customerRefundDetails;
                order.markModified("refundAmount");
                order.markModified("refundDetails");
                await order.save().catch(e => console.log("Error saving auto-refund in customer order:", e));
            }
        } else if (order.paymentstatus !== "Paid" && order.paymentstatus !== "Refunded") {
            computedCustomerRefund = 0;
            customerRefundDetails = [];
            if (Number(order.refundAmount) > 0 || (Array.isArray(order.refundDetails) && order.refundDetails.length > 0)) {
                order.refundAmount = 0;
                order.refundDetails = [];
                order.markModified("refundAmount");
                order.markModified("refundDetails");
                await order.save().catch(e => console.log("Error clearing unpaid refund in customer order:", e));
            }
        }

        // For Paid or Cancelled orders, ensure billing and item amounts are preserved / restored if previously zeroed or deducted
        const isOrderPaid = String(order.paymentstatus || "").toLowerCase() === "paid" || String(order.paymentstatus || "").toLowerCase() === "refunded";
        const isOrderCancelled = String(order.orderstatus || "").toLowerCase() === "cancelled";

        if (isOrderCancelled || isOrderPaid) {
            let orderNeedsSave = false;
            const dec = Number(order.decimal) || 2;
            let computedSubtotal = 0;
            let anyItemZeroed = false;

            (order.items || []).forEach(item => {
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
                computedSubtotal += (Number(item.amount) || regularAmount);
            });

            computedSubtotal = parseFloat(computedSubtotal.toFixed(dec));

            if (anyItemZeroed || !order.subtotalprice || Math.abs(Number(order.subtotalprice) - computedSubtotal) > 0.01) {
                const prevSubtotal = Number(order.subtotalprice) || 0;
                order.subtotalprice = computedSubtotal;
                orderNeedsSave = true;
                if (order.totalprice && prevSubtotal > 0) {
                    const diff = computedSubtotal - prevSubtotal;
                    order.totalprice = parseFloat((Number(order.totalprice) + diff).toFixed(dec));
                }
            }
            if (!order.totalprice || Number(order.totalprice) === 0) {
                const totalTax = Number(order.totaltax) || 0;
                order.totalprice = parseFloat((order.subtotalprice + totalTax).toFixed(dec));
                orderNeedsSave = true;
            }

            if (orderNeedsSave) {
                order.markModified("items");
                order.markModified("subtotalprice");
                order.markModified("totalprice");
                await order.save().catch(e => console.log("Error saving restored customer order:", e));
            }
        }

        const customer = await CustomerModel(req.db).findOne(
            { customerid: order.customerid },
            "customerfirstname customerlastname phone email"
        );

        if (!customer) {
            return res.status(404).json({ message: "Customer not found." });
        }

        let businessImageUrl = null;
        let branchDetails = null;

        try {
            await connectAdminDB();
            const adminDbConnection = getAdminDBConnection() || req.app?.locals?.mainDB;
            if (adminDbConnection) {
                if (order.businessid != null) {
                    const BusinessAdminModel = Business_Admin(adminDbConnection);
                    const business = await BusinessAdminModel.findOne({
                        businessid: Number(order.businessid),
                        ...(order.ownerid != null ? { ownerid: Number(order.ownerid) } : {})
                    }).select("imageUrl").lean();
                    if (business?.imageUrl) {
                        businessImageUrl = business.imageUrl;
                    }
                }

                if (order.branchid != null) {
                    const BranchAdminModel = Branch_Admin(adminDbConnection);
                    const branch = await BranchAdminModel.findOne({
                        branchid: Number(order.branchid),
                        ...(order.ownerid != null ? { ownerid: Number(order.ownerid) } : {})
                    }).select("phone address cityname statename countryname postalcode").lean();

                    if (branch) {
                        branchDetails = {
                            phone: branch.phone || "",
                            address: branch.address || "",
                            cityname: branch.cityname || "",
                            statename: branch.statename || "",
                            countryname: branch.countryname || "",
                            postalcode: branch.postalcode || ""
                        };
                    }
                }
            }
        } catch (adminErr) {
            console.log("Error fetching business/branch details from admin database:", adminErr);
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
                console.log("Could not convert business image to base64:", imgErr.message);
            }
        }

        const orderObj = order.toObject();
        if (order.orderstatus === "Cancelled" && Array.isArray(orderObj.items)) {
            orderObj.items = orderObj.items.map(item => {
                let itemAmt = item.amount;
                if (!itemAmt || Number(itemAmt) === 0) {
                    const itemQty = Number(item.qty ?? item.quantity) || 1;
                    const itemPrice = parseFloat(item.price || 0);
                    const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
                    const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * itemQty), 0);
                    itemAmt = parseFloat((itemPrice * itemQty + addonsTotal).toFixed(order.decimal || 2));
                }
                return {
                    ...item,
                    amount: itemAmt
                };
            });
        }

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: order.customerid },
            req.db
        );

        const orderDetails = attachOrderDateTime({
            ...orderObj,
            customer: {
                firstName: customer.customerfirstname,
                lastName: customer.customerlastname,
                phone: customer.phone,
                email: customer.email
            },
            logourl: businessImageUrl || null,
            logobase64: logoBase64 || null,
            branchdetails: branchDetails
        }, dtSettings);

        return res.status(200).json(orderDetails);
    } catch (error) {
        console.log("Error fetching orders:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

/**
 * Validates customer order inputs, operating hours, table availability, items,
 * and coupon rules, returning everything required to either create a payment
 * session (`redeemCoupon: false`) or persist the order (`redeemCoupon: true`).
 */
const prepareCustomerOrderContext = async ({
    adminDb,
    customerid,
    branchid,
    reqBody = {},
    originalUrl = "",
    redeemCoupon = true,
}) => {
    const { currency, currencySymbol, items, tableid, ordertype, paymentmethod, locationid } = reqBody;

    const dealValidation = validateUnlimitedDealOrder({
        items,
        ordertype,
        isQuickOrder: false,
        hasTable: Boolean(tableid),
    });
    if (!dealValidation.isValid) {
        return { errorStatus: 400, errorMessage: dealValidation.message };
    }

    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    if (!customerDbConnection) {
        return { errorStatus: 500, errorMessage: "Failed to connect to customer database." };
    }
    const CustomerModel = Customer(customerDbConnection);
    const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

    let customer = null;
    if (typeof customerid === "string" && /^[0-9a-fA-F]{24}$/.test(customerid)) {
        customer = await CustomerModel.findOne({ _id: customerid });
    }
    if (!customer && customerid !== undefined && customerid !== null && customerid !== "") {
        const numCustId = parseInt(customerid, 10);
        if (!isNaN(numCustId)) {
            customer = await CustomerModel.findOne({ customerid: numCustId });
        }
    }
    if (!customer && reqBody?.phone) {
        customer = await CustomerModel.findOne({ phone: String(reqBody.phone).trim() });
    }
    if (!customer) {
        customer = await CustomerModel.findOne({});
    }
    if (!customer) {
        console.log("Customer not found in the customer database.");
        return { errorStatus: 404, errorMessage: "Customer not found in the customer database." };
    }

    const branchIdNum = parseInt(branchid, 10) || branchid;
    const branch = await Branch_Admin(adminDb).findOne({ branchid: branchIdNum });
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found in admin database." };

    const owner = await Owner(adminDb).findOne({ ownerid: branch.ownerid });
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const OrderModel = ownerDbConnection.model("Order", Order);
    const BranchModel = ownerDbConnection.model("Branch", Branch);
    const TableModel = ownerDbConnection.model("Table", Table);
    const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

    const branchData = await BranchModel.findOne({ branchid: branchIdNum });
    if (!branchData) return { errorStatus: 404, errorMessage: "Branch not found" };

    const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
    const branchSetting = await BranchSettingModel.findOne({
        branchid: branchData.branchid,
        businessid: branchData.businessid,
    }).lean() || await BranchSettingModel.findOne({ branchid: branchData.branchid }).lean();

    const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
    const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchData.branchid }).lean();
    if (branchHoursDoc) {
        const operatingEval = evaluateBranchOperatingHours({
            branchHoursDoc,
            branchSetting,
            requestedOrderType: ordertype,
        });

        if (!operatingEval.canOrder) {
            return {
                errorStatus: 400,
                errorMessage: operatingEval.statusMessage || "Branch is currently closed for orders.",
            };
        }
    }

    const isDineIn = ordertype === "Dine-in";
    const isDelivery = ordertype === "Delivery";
    let deliveryLocationFields = {};

    if (isDelivery) {
        if (locationid) {
            const locationResult = await resolveDeliveryLocation(customerDbConnection, customer, locationid);
            if (!locationResult.error) {
                deliveryLocationFields = {
                    locationid: locationResult.locationid,
                    locationdetails: locationResult.locationdetails,
                };
            }
        }
        if (!deliveryLocationFields.locationid && (reqBody.deliveryAddress || reqBody.address)) {
            deliveryLocationFields = {
                locationid: 1,
                locationdetails: {
                    addressid: 1,
                    address: String(reqBody.deliveryAddress || reqBody.address),
                },
            };
        }
    }

    const normalizedPaymentMethod = ["Cash", "Online"].includes(paymentmethod) ? paymentmethod : "Cash";
    const isOnlinePayment = normalizedPaymentMethod === "Online";
    const orderStatus = "Pending";
    const paymentStatus = isOnlinePayment ? "Paid" : (reqBody.paymentstatus || "UnPaid");
    const orderCreatedAt = new Date().toISOString();

    let areatabledetails = [];
    let table = null;

    if (isDineIn) {
        if (tableid) {
            if (typeof tableid === "string" && /^[0-9a-fA-F]{24}$/.test(tableid)) {
                table = await TableModel.findOne({ _id: tableid });
            }
            if (!table) {
                const numTableId = parseInt(tableid, 10);
                if (!isNaN(numTableId)) {
                    table = await TableModel.findOne({ tableid: numTableId });
                }
            }
        }

        if (!table) {
            return { errorStatus: 404, errorMessage: "Table No. not found. Please Scan the Table Qr Code" };
        }

        const tableAvailability = String(table.availiblity || "").trim().toLowerCase();
        if (tableAvailability === "occupied" || table.availiblity !== "Available") {
            return {
                errorStatus: 400,
                errorMessage: "This table is already Occupied, you cannot add a new order",
            };
        }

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
    }

    const statusLogs = [{ newStatus: "Pending", updatedAt: orderCreatedAt }];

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

    if (!fiscalYear) {
        return { errorStatus: 404, errorMessage: "No active fiscal year found for the current date." };
    }

    const decimalPlaces = branchData.decimal || 2;
    const ItemModel = ownerDbConnection.model("Item", Item);
    const catalogItems = await ItemModel.find().lean();

    const processedItems = (items || []).map((item) => {
        const newItemId = new mongoose.Types.ObjectId();
        const itemPrice = parseFloat(item.price || 0);
        const itemQuantity = item.quantity || item.qty || 1;

        const selectedAddons = (item.addons || [])
            .filter((addon) => addon.selected === true || addon.selected === undefined)
            .map((addon) => {
                const addonPrice = parseFloat(addon.price || addon.addonprice || 0);
                const rawAddonId = addon.addonid != null ? addon.addonid : (addon.id != null ? addon.id : undefined);
                return {
                    addonid: rawAddonId != null && !isNaN(Number(rawAddonId)) ? Number(rawAddonId) : undefined,
                    addonname: addon.addonname || addon.name,
                    addonprice: addonPrice,
                    selected: true,
                };
            });

        let resolvedItemId = undefined;
        if (item.itemid != null && !isNaN(Number(item.itemid))) {
            resolvedItemId = Number(item.itemid);
        } else if (item.itemId != null && !isNaN(Number(item.itemId))) {
            resolvedItemId = Number(item.itemId);
        } else if (item.id != null && !isNaN(Number(item.id))) {
            resolvedItemId = Number(item.id);
        }

        if (resolvedItemId === undefined && Array.isArray(catalogItems)) {
            const matched = catalogItems.find((ci) =>
                (item.itemId && String(ci._id) === String(item.itemId)) ||
                (item.id && String(ci._id) === String(item.id)) ||
                (item._id && String(ci._id) === String(item._id)) ||
                (item.name && ci.itemname && ci.itemname.trim().toLowerCase() === String(item.name).trim().toLowerCase()) ||
                (item.itemname && ci.itemname && ci.itemname.trim().toLowerCase() === String(item.itemname).trim().toLowerCase())
            );
            if (matched && matched.itemid != null) {
                resolvedItemId = Number(matched.itemid);
            }
        }

        const matchedCatalogItem = catalogItems?.find((ci) => Number(ci.itemid) === Number(resolvedItemId));
        const resolvedMenuId = item.menuid != null
            ? Number(item.menuid)
            : (matchedCatalogItem?.menuid != null ? Number(matchedCatalogItem.menuid) : undefined);

        const rawBundleItems = Array.isArray(item.bundleItems)
            ? item.bundleItems
            : (Array.isArray(item.bundleitems) ? item.bundleitems : (Array.isArray(item.items) ? item.items : []));
        const mappedBundleItems = rawBundleItems.map((bi) => {
            const q = Number(bi.quantity ?? bi.qty ?? 1);
            const biId = bi.itemid != null ? Number(bi.itemid) : undefined;
            const matchedCat = biId && Array.isArray(catalogItems)
                ? catalogItems.find((ci) => Number(ci.itemid) === biId)
                : null;
            return {
                itemid: biId,
                itemname: bi.itemname || bi.name || matchedCat?.itemname || "",
                menuid: bi.menuid != null ? Number(bi.menuid) : (matchedCat?.menuid != null ? Number(matchedCat.menuid) : undefined),
                quantity: q,
                qty: q,
                isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited ?? false),
            };
        });

        const isDeal = Boolean(
            item.isDeal ||
            item.isdeal ||
            item.dealsbundlesid != null ||
            item.bundletype ||
            item.bundleType ||
            rawBundleItems.length > 0
        );
        const resolvedBundleType = item.bundletype || item.bundleType || (
            isDeal ? (item.isUnlimited || rawBundleItems.some((b) => b.isunlimited) ? "Unlimited" : "Combo") : undefined
        );

        return {
            _id: newItemId,
            itemid: resolvedItemId,
            itemname: item.name || item.itemname,
            menuid: resolvedMenuId,
            isDeal,
            dealsbundlesid: item.dealsbundlesid != null ? Number(item.dealsbundlesid) : undefined,
            bundletype: resolvedBundleType,
            bundleItems: mappedBundleItems,
            qty: itemQuantity,
            price: itemPrice,
            addons: selectedAddons,
            taxes: item.taxes || [],
            appliedTaxes: item.appliedTaxes || [],
            itemtype: item.itemtype || "Veg",
            specialInstructions: item.specialInstructions || "",
            itemStatus: "Pending",
            itemstatusLogs: [
                {
                    newitemStatus: "Pending",
                    updatedAt: orderCreatedAt,
                },
            ],
        };
    });

    const baseBilling = calculateOrderBilling({
        items: processedItems,
        ordertype,
        branchSetting,
        branchData,
        catalogItems,
        reqBody,
        decimalPlaces,
    });

    const requestedCouponCode = reqBody.couponcode ?? reqBody.couponCode ?? "";
    const { prepareAndRedeemOrderDiscounts } = require("../../../utils/orderCouponHelper");
    const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();

    const defaultChannel = String(originalUrl || "").startsWith("/Website") ? "website" : "user_app";
    const discountPrep = await prepareAndRedeemOrderDiscounts({
        ownerDbConnection,
        adminDb,
        ownerId: owner.ownerid,
        couponCode: requestedCouponCode,
        memberCode: reqBody.memberCode ?? reqBody.membercode ?? "",
        membershipId: reqBody.membershipId ?? reqBody.membershipid ?? null,
        removeMembership: reqBody.removeMembership === true,
        businessId: branchData.businessid,
        branchId: branchData.branchid,
        branchCurrency: branchData.currency || currency || "",
        branchCurrencySymbol: branchData.currencysymbol || currencySymbol || "",
        currencyConfig: branchData,
        orderType: ordertype,
        channel: reqBody.channel || defaultChannel,
        subtotalprice: baseBilling.subtotalprice,
        items: processedItems,
        branchSetting,
        reqBody,
        customerId: customer?.customerid ?? null,
        customerName: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim(),
        customerPhone: customer?.phone || reqBody?.phone || "",
        timeZone: miscSetting?.timeZone || branchHoursDoc?.timezone || "UTC",
        decimalPlaces,
        redeemCoupon: Boolean(redeemCoupon),
        redeemMembership: Boolean(redeemCoupon),
    });

    if (discountPrep.errorStatus) {
        return { errorStatus: discountPrep.errorStatus, errorMessage: discountPrep.errorMessage };
    }

    const { couponPrep, membershipPrep } = discountPrep;

    const billingResult = couponPrep.applied || membershipPrep.applied
        ? calculateOrderBilling({
            items: processedItems,
            ordertype,
            branchSetting,
            branchData,
            catalogItems,
            reqBody,
            decimalPlaces,
            coupon: couponPrep.applied ? couponPrep.couponSnapshot : undefined,
            membership: membershipPrep.applied ? membershipPrep.membershipSnapshot : undefined,
        })
        : baseBilling;

    return {
        adminDb,
        customerDbConnection,
        CustomerOrderModel,
        customer,
        branchIdNum,
        branch,
        owner,
        ownerDbConnection,
        OrderModel,
        TableModel,
        branchData,
        fiscalYear,
        isDineIn,
        table,
        areatabledetails,
        deliveryLocationFields,
        ordertype,
        normalizedPaymentMethod,
        paymentStatus,
        orderStatus,
        orderCreatedAt,
        statusLogs,
        processedItems,
        billingResult,
        couponPrep,
        membershipPrep,
        currency: currency || branchData.currency,
        currencySymbol: currencySymbol || branchData.currencysymbol,
    };
};

/**
 * Persists a validated customer order in both OwnerDB & CustomerDB, deducts
 * inventory, updates Dine-in table occupancy, syncs CRM, and dispatches alerts.
 */
const createCustomerOrderFromPrepared = async (prepared, paymentMeta = {}) => {
    const {
        adminDb,
        CustomerOrderModel,
        customer,
        branchIdNum,
        branch,
        owner,
        ownerDbConnection,
        OrderModel,
        TableModel,
        branchData,
        fiscalYear,
        isDineIn,
        table,
        areatabledetails,
        deliveryLocationFields,
        ordertype,
        normalizedPaymentMethod,
        paymentStatus,
        orderStatus,
        orderCreatedAt,
        statusLogs,
        processedItems,
        billingResult,
        couponPrep,
        membershipPrep,
        currency,
        currencySymbol,
    } = prepared;

    const { finalizeOrRollbackOrderDiscounts } = require("../../../utils/orderCouponHelper");
    const lastOrder = await OrderModel.findOne({ branchid: branchIdNum, fiscalyearid: fiscalYear.fiscalyearid }).sort({ orderno: -1 });
    const newOrderNo = lastOrder ? parseInt(lastOrder.orderno, 10) + 1 : 1;

    let newOrder = null;
    let newKotEntry = null;

    try {
        const lastKotOverall = await OrderModel.findOne(
            { branchid: branchIdNum, fiscalyearid: fiscalYear.fiscalyearid, "kotDetails.kotNo": { $exists: true } }
        ).sort({ "kotDetails.kotNo": -1 });

        let newKotNo = 1;
        if (lastKotOverall && lastKotOverall.kotDetails && lastKotOverall.kotDetails.length > 0) {
            const maxKotNo = lastKotOverall.kotDetails.reduce((max, kot) => Math.max(max, kot.kotNo), 0);
            newKotNo = maxKotNo + 1;
        }

        const kotDetailsList = await buildStationKotDetails({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branchId: branchIdNum,
            processedItems,
            startingKotNo: newKotNo,
            now: orderCreatedAt,
            kotStatus: "Open",
        });
        newKotEntry = kotDetailsList[0] || {
            kotNo: newKotNo,
            kotGeneratedAt: orderCreatedAt,
            kotItems: [],
            kotStatus: "Open",
            kotstatusLogs: [
                {
                    newkotStatus: "Open",
                    updatedAt: orderCreatedAt,
                },
            ],
        };

        newOrder = new OrderModel({
            ownerid: owner.ownerid,
            fiscalyearid: fiscalYear.fiscalyearid,
            currencyid: branchData.currencyid,
            customerid: customer.customerid,
            customername: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim(),
            phone: customer.phone,
            branchid: branchIdNum,
            branchname: branchData.branchname,
            businessname: branchData.businessname,
            businessid: branchData.businessid,
            subtotalprice: billingResult.subtotalprice,
            discountAmount: billingResult.discountAmount || 0,
            coupon: billingResult.coupon || null,
            membershipDiscountAmount: billingResult.membershipDiscountAmount || 0,
            membership: billingResult.membership || null,
            totalprice: billingResult.totalprice,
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
            ordertype,
            ...deliveryLocationFields,
            orderstatus: orderStatus,
            paymentmethod: normalizedPaymentMethod,
            paymentstatus: paymentStatus,
            paymentTransactionRef: paymentMeta.paymentTransactionRef || "",
            paymentProvider: paymentMeta.paymentProvider || "",
            providerPaymentId: paymentMeta.providerPaymentId || "",
            currencysymbol: currencySymbol,
            currency,
            currencyposition: branchData.currencyposition,
            decimal: branchData.decimal,
            thousandseparator: branchData.thousandseparator,
            decimalseparator: branchData.decimalseparator,
            createdBy: "Customer",
            statusLogs,
            createdAt: orderCreatedAt,
            updatedAt: orderCreatedAt,
        });

        await newOrder.save();
        if (couponPrep?.applied || membershipPrep?.applied) {
            await finalizeOrRollbackOrderDiscounts({
                ownerDbConnection,
                couponPrep,
                membershipPrep,
                orderDoc: newOrder,
            });
        }
    } catch (orderSaveErr) {
        if (couponPrep?.applied || membershipPrep?.applied) {
            await finalizeOrRollbackOrderDiscounts({
                ownerDbConnection,
                couponPrep,
                membershipPrep,
                rollbackOnly: true,
            }).catch(() => { });
        }
        throw orderSaveErr;
    }

    try {
        const deductResult = await deductInventoryForKotItems(
            ownerDbConnection,
            owner.ownerid,
            branchIdNum,
            newKotEntry.kotItems,
            newOrderNo,
            newKotEntry.kotNo,
            adminDb,
            { fiscalyearid: fiscalYear.fiscalyearid }
        );
        if (deductResult && deductResult.success) {
            await OrderModel.updateOne(
                { _id: newOrder._id },
                { $set: { inventoryDeducted: true, "kotDetails.0.inventoryDeducted": true, "kotDetails.0.kotItems": newKotEntry.kotItems } }
            );
        }
    } catch (invErr) {
        console.error("Inventory deduction error in Customer Order:", invErr);
    }

    if (isDineIn && table) {
        await TableModel.updateOne({ _id: table._id }, { $set: { availiblity: "Occupied" } });
    }

    const customerOrderData = {
        customerid: customer.customerid,
        fiscalyearid: fiscalYear.fiscalyearid,
        ordertype,
        ...deliveryLocationFields,
        orderno: newOrderNo,
        ownerid: owner.ownerid,
        branchid: branchIdNum,
        businessid: branchData.businessid,
        branchname: branchData.branchname,
        businessname: branchData.businessname,
        areatabledetails,
        subtotalprice: billingResult.subtotalprice,
        discountAmount: billingResult.discountAmount || 0,
        coupon: billingResult.coupon || null,
        membershipDiscountAmount: billingResult.membershipDiscountAmount || 0,
        membership: billingResult.membership || null,
        totalprice: billingResult.totalprice,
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
        paymentmethod: normalizedPaymentMethod,
        paymentstatus: paymentStatus,
        paymentTransactionRef: paymentMeta.paymentTransactionRef || "",
        paymentProvider: paymentMeta.paymentProvider || "",
        providerPaymentId: paymentMeta.providerPaymentId || "",
        createdBy: "Customer",
        statusLogs,
        createdAt: orderCreatedAt,
        updatedAt: orderCreatedAt,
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

    try {
        const customerFullName = [customer.customerfirstname, customer.customerlastname]
            .filter(Boolean)
            .join(" ")
            .trim() || "Customer";
        const totalItemCount = processedItems.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);

        const newOrderDetails = {
            orderId: newOrder._id,
            orderNo: newOrderNo,
            kotNo: newKotEntry.kotNo,
            orderType: ordertype,
            tableNo: table?.tableno || "",
            branchId: branchIdNum,
            branchName: branchData.branchname || branch.branchname || "",
            customerName: customerFullName,
            customerPhone: customer.phone || "",
            totalPrice: billingResult.totalprice,
            currencySymbol: currencySymbol || branchData.currencysymbol || "$",
            currencyPosition: branchData.currencyposition,
            decimal: branchData.decimal,
            thousandSeparator: branchData.thousandseparator,
            decimalSeparator: branchData.decimalseparator,
            paymentMethod: normalizedPaymentMethod,
            paymentStatus,
            itemCount: totalItemCount,
        };

        const notifyResults = await Promise.allSettled([
            notifyOwnerOnNewOrder(owner, newOrderDetails, adminDb),
            notifyBranchStaffOnNewOrder(owner, newOrderDetails, {
                ownerDbConnection,
                includeCashiers: true,
            }),
        ]);

        notifyResults.forEach((result, idx) => {
            if (result.status === "rejected") {
                const target = idx === 0 ? "owner" : "branch staff";
                console.error(
                    `[Notification] Error notifying ${target} on new customer order:`,
                    result.reason?.message || result.reason
                );
            }
        });
    } catch (notifyErr) {
        console.error("[Notification] Error notifying on new customer order:", notifyErr.message || notifyErr);
    }

    return { order: newOrder, customerOrder: newCustomerOrder };
};

const add_order = async (req, res) => {
    const { customerid, branchid } = req.params;

    try {
        const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const adminDb = (await resolveAdminConnection(req)) || req.db;
        const prepared = await prepareCustomerOrderContext({
            adminDb,
            customerid,
            branchid,
            reqBody: req.body,
            originalUrl: req.originalUrl,
            redeemCoupon: true,
        });

        if (prepared.errorStatus) {
            return res.status(prepared.errorStatus).json({ message: prepared.errorMessage });
        }

        const { order, customerOrder } = await createCustomerOrderFromPrepared(prepared);
        return res.status(201).json({ message: "Order created successfully", order, customerOrder });
    } catch (error) {
        console.log("Error fetching order status details:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

const update_order = async (req, res) => {
    const { customerid, branchid, orderNo } = req.params;
    const { items: newItems } = req.body;

    try {
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);

        let customer = null;
        if (typeof customerid === "string" && /^[0-9a-fA-F]{24}$/.test(customerid)) {
            customer = await CustomerModel.findOne({ _id: customerid });
        }
        if (!customer) {
            const numCustId = parseInt(customerid, 10);
            if (!isNaN(numCustId)) {
                customer = await CustomerModel.findOne({ customerid: numCustId });
            }
        }
        if (!customer && req.body?.phone) {
            customer = await CustomerModel.findOne({ phone: String(req.body.phone).trim() });
        }
        if (!customer) {
            customer = await CustomerModel.findOne({});
        }
        if (!customer) return res.status(404).json({ message: "Customer not found in the customer database." });

        const branchIdNum = parseInt(branchid, 10) || branchid;
        const branch = await Branch_Admin(req.db).findOne({ branchid: branchIdNum });
        if (!branch) return res.status(404).json({ message: "Branch not found in admin database." });

        const owner = await Owner(req.db).findOne({ ownerid: branch.ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const branchData = await BranchModel.findOne({ branchid: branchIdNum });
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

        const orderNoNum = isNaN(parseInt(orderNo, 10)) ? orderNo : parseInt(orderNo, 10);
        let targetFiscalYearId = req.body?.fiscalyearid ? parseInt(req.body.fiscalyearid, 10) : undefined;

        if (targetFiscalYearId == null && customer?.customerid) {
            const custOrderDoc = await CustomerOrderModel.findOne({
                customerid: customer.customerid,
                branchid: branchIdNum,
                orderno: orderNoNum,
            }).lean();
            if (custOrderDoc && custOrderDoc.fiscalyearid != null) {
                targetFiscalYearId = custOrderDoc.fiscalyearid;
            }
        }

        if (targetFiscalYearId == null && fiscalYear) {
            targetFiscalYearId = fiscalYear.fiscalyearid;
        }

        let existingOrder = null;
        if (targetFiscalYearId != null) {
            existingOrder = await OrderModel.findOne({
                ownerid: owner.ownerid,
                branchid: branchIdNum,
                orderno: orderNoNum,
                fiscalyearid: targetFiscalYearId,
            });
        }
        if (!existingOrder) {
            existingOrder = await OrderModel.findOne({
                ownerid: owner.ownerid,
                branchid: branchIdNum,
                orderno: orderNoNum,
            });
        }
        if (!existingOrder) {
            return res.status(404).json({ message: `Order with number ${orderNo} not found for this branch and active fiscal year.` });
        }

        if (!fiscalYear && existingOrder.fiscalyearid != null) {
            fiscalYear = fiscalYears.find((fy) => fy.fiscalyearid === existingOrder.fiscalyearid)
                || await FiscalYearModel.findOne({ ownerid: owner.ownerid, fiscalyearid: existingOrder.fiscalyearid });
        }

        // Evaluate Branch Operating Hours and After-Hours Ordering
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);
        const branchHoursDoc = await BranchHoursModel.findOne({ branchid: branchData.branchid }).lean();
        if (branchHoursDoc) {
            const operatingEval = evaluateBranchOperatingHours({
                branchHoursDoc,
                branchSetting,
                requestedOrderType: existingOrder.ordertype
            });

            if (!operatingEval.canOrder) {
                return res.status(400).json({
                    message: operatingEval.statusMessage || "Branch is currently closed for orders."
                });
            }
        }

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

        const ItemModel = ownerDbConnection.model("Item", Item);
        const DealsBundlesModel = ownerDbConnection.model("DealsBundles", DealsBundles);
        const [catalogItems, catalogDeals] = await Promise.all([
            ItemModel.find().lean(),
            DealsBundlesModel.find().lean().catch(() => [])
        ]);

        const processedNewItems = (newItems || []).map(item => {
            const newItemId = new mongoose.Types.ObjectId();
            const itemPrice = parseFloat(item.price || 0);
            const itemQuantity = item.quantity || item.qty || 1;

            const selectedAddons = (item.addons || [])
                .filter(addon => addon.selected === true || addon.selected === undefined)
                .map(addon => {
                    const addonPrice = parseFloat(addon.price || addon.addonprice || 0);
                    const rawAddonId = addon.addonid != null ? addon.addonid : (addon.id != null ? addon.id : undefined);
                    return {
                        addonid: rawAddonId != null && !isNaN(Number(rawAddonId)) ? Number(rawAddonId) : undefined,
                        addonname: addon.addonname || addon.name,
                        addonprice: addonPrice,
                        selected: true,
                    };
                });

            let dealsbundlesidNum = item.dealsbundlesid != null && !isNaN(Number(item.dealsbundlesid))
                ? Number(item.dealsbundlesid)
                : (item.dealsBundlesId != null && !isNaN(Number(item.dealsBundlesId)) ? Number(item.dealsBundlesId) : undefined);

            const rawBundleItems = Array.isArray(item.bundleItems) && item.bundleItems.length > 0
                ? item.bundleItems
                : (Array.isArray(item.bundleitems) && item.bundleitems.length > 0
                    ? item.bundleitems
                    : (Array.isArray(item.items) && item.items.length > 0 ? item.items : []));

            let matchedDeal = null;
            if (Array.isArray(catalogDeals) && catalogDeals.length > 0) {
                if (dealsbundlesidNum != null) {
                    matchedDeal = catalogDeals.find(d => Number(d.dealsbundlesid) === Number(dealsbundlesidNum));
                }
                if (!matchedDeal) {
                    matchedDeal = catalogDeals.find(d =>
                        (item.itemId && String(d._id) === String(item.itemId)) ||
                        (item.id && String(d._id) === String(item.id)) ||
                        (item._id && String(d._id) === String(item._id)) ||
                        (item.name && d.dealsbundlesname && d.dealsbundlesname.trim().toLowerCase() === String(item.name).trim().toLowerCase()) ||
                        (item.itemname && d.dealsbundlesname && d.dealsbundlesname.trim().toLowerCase() === String(item.itemname).trim().toLowerCase())
                    );
                    if (matchedDeal && dealsbundlesidNum === undefined && matchedDeal.dealsbundlesid != null) {
                        dealsbundlesidNum = Number(matchedDeal.dealsbundlesid);
                    }
                }
            }

            const isDeal = Boolean(
                item.isDeal ||
                item.isdeal ||
                dealsbundlesidNum != null ||
                item.bundletype ||
                item.bundleType ||
                rawBundleItems.length > 0 ||
                matchedDeal != null
            );

            const resolvedBundleType = item.bundletype ||
                item.bundleType ||
                matchedDeal?.bundletype ||
                (isDeal ? (item.isUnlimited ? "Unlimited" : (rawBundleItems.some(b => b.isunlimited) ? "Unlimited" : "Combo")) : undefined);

            const effectiveBundleItems = rawBundleItems.length > 0
                ? rawBundleItems
                : (Array.isArray(matchedDeal?.items) ? matchedDeal.items : []);

            const mappedBundleItems = effectiveBundleItems.map((bi) => {
                const q = Number(bi.quantity ?? bi.qty ?? 1);
                const biId = bi.itemid != null && !isNaN(Number(bi.itemid))
                    ? Number(bi.itemid)
                    : (bi.itemId != null && !isNaN(Number(bi.itemId))
                        ? Number(bi.itemId)
                        : (bi.id != null && !isNaN(Number(bi.id)) ? Number(bi.id) : undefined));
                const matchedCat = biId && Array.isArray(catalogItems) ? catalogItems.find(ci => Number(ci.itemid) === biId) : null;
                return {
                    itemid: biId,
                    itemname: bi.itemname || bi.name || matchedCat?.itemname || "",
                    menuid: bi.menuid != null && !isNaN(Number(bi.menuid)) ? Number(bi.menuid) : (matchedCat?.menuid != null ? Number(matchedCat.menuid) : undefined),
                    quantity: q,
                    qty: q,
                    isunlimited: Boolean(bi.isunlimited ?? bi.isUnlimited ?? false),
                };
            });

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

            if (!isDeal && resolvedItemId === undefined && Array.isArray(catalogItems)) {
                const matched = catalogItems.find(ci =>
                    (item.itemId && String(ci._id) === String(item.itemId)) ||
                    (item.id && String(ci._id) === String(item.id)) ||
                    (item._id && String(ci._id) === String(item._id)) ||
                    (item.name && ci.itemname && ci.itemname.trim().toLowerCase() === String(item.name).trim().toLowerCase()) ||
                    (item.itemname && ci.itemname && ci.itemname.trim().toLowerCase() === String(item.itemname).trim().toLowerCase())
                );
                if (matched && matched.itemid != null) {
                    resolvedItemId = Number(matched.itemid);
                }
            }

            const matchedCatalogItem = catalogItems?.find(ci => Number(ci.itemid) === Number(resolvedItemId));
            const resolvedMenuId = item.menuid != null && !isNaN(Number(item.menuid))
                ? Number(item.menuid)
                : (matchedCatalogItem?.menuid != null ? Number(matchedCatalogItem.menuid) : undefined);

            return {
                _id: newItemId,
                itemId: item.itemId || item.id || item._id || (resolvedItemId != null ? String(resolvedItemId) : ""),
                itemid: resolvedItemId,
                itemname: item.name || item.itemname || matchedDeal?.dealsbundlesname,
                menuid: resolvedMenuId,
                qty: itemQuantity,
                price: itemPrice,
                amount: parseFloat(((itemPrice * itemQuantity) + selectedAddons.reduce((s, a) => s + a.addonprice * itemQuantity, 0)).toFixed(decimalPlaces)),
                addons: selectedAddons,
                taxes: item.taxes || [],
                appliedTaxes: item.appliedTaxes || [],
                itemtype: item.itemtype || matchedDeal?.itemtype || "Veg",
                specialInstructions: item.specialInstructions || "",
                isDeal,
                dealsbundlesid: dealsbundlesidNum,
                bundletype: resolvedBundleType,
                bundleItems: mappedBundleItems,
                itemStatus: "Pending",
                itemstatusLogs: [{
                    newitemStatus: "Pending",
                    updatedAt: new Date().toISOString()
                }]
            };
        });

        const activeFiscalYearId = existingOrder.fiscalyearid || (fiscalYear ? fiscalYear.fiscalyearid : targetFiscalYearId);
        const lastKotOverall = await OrderModel.findOne(
            { branchid: existingOrder.branchid, fiscalyearid: activeFiscalYearId, "kotDetails.kotNo": { $exists: true } }
        ).sort({ "kotDetails.kotNo": -1 }).select("kotDetails.kotNo");

        let newKotNo = 1;
        if (lastKotOverall && lastKotOverall.kotDetails && lastKotOverall.kotDetails.length > 0) {
            const allKotNumbersInLastOrder = lastKotOverall.kotDetails.map(kot => kot.kotNo);
            const maxKotNoInLastOrder = Math.max(...allKotNumbersInLastOrder);
            newKotNo = maxKotNoInLastOrder + 1;
        }

        const newKotEntries = await buildStationKotDetails({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branchId: existingOrder.branchid,
            processedItems: processedNewItems,
            startingKotNo: newKotNo,
            now: new Date().toISOString(),
            kotStatus: "Open",
        });
        const newKotEntry = newKotEntries[0] || {
            kotNo: newKotNo,
            kotGeneratedAt: new Date().toISOString(),
            kotItems: processedNewItems,
            kotStatus: "Open",
            kotstatusLogs: [{
                newkotStatus: "Open",
                updatedAt: new Date().toISOString()
            }]
        };

        existingOrder.items = consolidateDealItems([...(existingOrder.items || []), ...processedNewItems], decimalPlaces);
        existingOrder.kotDetails = [...(existingOrder.kotDetails || []), ...newKotEntries];

        recalculateOrderBilling(existingOrder, branchSetting, branchData, req.body, decimalPlaces, catalogItems);

        existingOrder.updatedAt = new Date().toISOString();
        const newStatusLogEntry = {
            newStatus: "Items Added",
            updatedAt: new Date().toISOString()
        };
        existingOrder.statusLogs = [...(existingOrder.statusLogs || []), newStatusLogEntry];

        try {
            await existingOrder.save();
        } catch (ownerSaveError) {
            console.log("Failed to save owner's order:", ownerSaveError);
            return res.status(500).json({ message: "Failed to update owner's order.", error: ownerSaveError.message });
        }

        const addedItemCount = processedNewItems.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
        const updateCustomerName = existingOrder.customername
            || `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim()
            || "Customer";
        notifyStaffOnOrderItemsAdded(owner, {
            orderId: existingOrder._id,
            orderNo,
            kotNo: newKotEntry.kotNo,
            branchId: branchIdNum,
            orderType: existingOrder.ordertype,
            tableNo: existingOrder.areatabledetails?.[0]?.tables?.[0]?.tableno || "",
            customerName: updateCustomerName,
            itemCount: addedItemCount,
            assignedWaiterId: existingOrder.createdBy === "Waiter" ? existingOrder.createdByEmployeeId : null,
        }, {
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying staff on customer order update:", notifyErr.message || notifyErr);
        });

        try {
            const deductResult = await deductInventoryForKotItems(
                ownerDbConnection,
                owner.ownerid,
                branchIdNum,
                newKotEntry.kotItems,
                orderNo,
                newKotEntry.kotNo,
                req.db,
                { fiscalyearid: existingOrder.fiscalyearid || (fiscalYear && fiscalYear.fiscalyearid) }
            );
            if (deductResult && deductResult.success) {
                const kotIndex = (existingOrder.kotDetails || []).length - 1;
                await OrderModel.updateOne(
                    { _id: existingOrder._id },
                    { $set: { [`kotDetails.${kotIndex}.inventoryDeducted`]: true, [`kotDetails.${kotIndex}.kotItems`]: newKotEntry.kotItems } }
                );
            }
        } catch (invErr) {
            console.error("Inventory deduction error in Customer Order Update:", invErr);
        }

        let existingCustomerOrder = null;
        try {
            existingCustomerOrder = await CustomerOrderModel.findOne({
                customerid: customer.customerid,
                branchid: existingOrder.branchid,
                fiscalyearid: existingOrder.fiscalyearid,
                orderno: orderNoNum,
            });

            if (!existingCustomerOrder) {
                existingCustomerOrder = await CustomerOrderModel.findOne({
                    customerid: customer.customerid,
                    branchid: existingOrder.branchid,
                    orderno: orderNoNum,
                });
            }

            if (!existingCustomerOrder) {
                console.log(`Warning: Customer order for orderNo ${orderNo} not found. Owner's order updated.`);
                return res.status(200).json({ message: "Order updated successfully in owner's system, but customer order was not found. Please check logs for reconciliation." });
            }

            const mergedCustomerItems = [...(existingCustomerOrder.items || []), ...processedNewItems];
            existingCustomerOrder.items = consolidateDealItems(mergedCustomerItems, decimalPlaces);
            const { syncBillingFieldsToCustomerOrder } = require("../../../utils/orderCouponHelper");
            syncBillingFieldsToCustomerOrder(existingOrder, existingCustomerOrder);
            existingCustomerOrder.updatedAt = new Date().toISOString();

            const customerNewStatusLogEntry = {
                newStatus: "Items Added",
                updatedAt: new Date().toISOString()
            };
            existingCustomerOrder.statusLogs = [...(existingCustomerOrder.statusLogs || []), customerNewStatusLogEntry];

            await existingCustomerOrder.save();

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

const save_order_review = async (req, res) => {
    try {
        const { ownerId, orderId } = req.params;
        const { rating, review } = req.body;

        if (!rating || !review) {
            return res.status(400).json({ message: "All fields are required" });
        }

        if (rating < 1 || rating > 5) {
            return res.status(400).json({ message: "Rating must be between 1 and 5" });
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });
        const CustomerModel = Customer(customerDbConnection);
        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
        const ReviewModel = customerDbConnection.model("Review", ReviewSchema);

        const existingCustomerOrderModel = await CustomerOrderModel.findOne({ _id: orderId });

        if (!existingCustomerOrderModel) {
            return res.status(404).json({ message: "Order not found" });
        }

        const customer = await CustomerModel.findOne({ customerid: existingCustomerOrderModel.customerid });
        if (!customer) {
            console.log("Customer not found in the customer database.");
            return res.status(404).json({ message: "Customer not found in the customer database." });
        }

        const existingReview = await ReviewModel.findOne({ orderno: existingCustomerOrderModel.orderno });

        if (existingReview) {
            return res.status(409).json({ message: "Review already exists for this order" });
        }

        const lastReview = await ReviewModel.findOne().sort({ ratingid: -1 });
        const newRatingId = lastReview ? parseInt(lastReview.ratingid) + 1 : 1;

        // Create review for customer database
        const newReview = new ReviewModel({
            ratingid: newRatingId,
            ownerid: ownerId,
            fiscalyearid: existingCustomerOrderModel.fiscalyearid,
            customerid: existingCustomerOrderModel.customerid,
            businessid: existingCustomerOrderModel.businessid,
            branchid: existingCustomerOrderModel.branchid,
            businessname: existingCustomerOrderModel.businessname,
            branchname: existingCustomerOrderModel.branchname,
            orderno: existingCustomerOrderModel.orderno,
            rating,
            review,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const savedReview = await newReview.save();

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerReviewModel = ownerDbConnection.model("OwnerReview", OwnerReviewSchema);

        // Create review for owner database
        const newOwnerReview = new OwnerReviewModel({
            ownerid: ownerId,
            fiscalyearid: existingCustomerOrderModel.fiscalyearid,
            customerid: existingCustomerOrderModel.customerid,
            customername: customer.customerfirstname + " " + customer.customerlastname,
            businessid: existingCustomerOrderModel.businessid,
            branchid: existingCustomerOrderModel.branchid,
            businessname: existingCustomerOrderModel.businessname,
            branchname: existingCustomerOrderModel.branchname,
            orderno: existingCustomerOrderModel.orderno,
            rating,
            review,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        const savedOwnerReview = await newOwnerReview.save();

        await CustomerOrderModel.findByIdAndUpdate(
            orderId,
            {
                ratingid: newRatingId,
                updatedAt: new Date().toISOString()
            }
        );

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: existingCustomerOrderModel.customerid },
            customerDbConnection
        );

        return res.status(201).json({
            message: "Review saved successfully in both customer and owner databases",
            review: attachTimestampFields(savedReview, dtSettings),
            ownerReview: savedOwnerReview,
            orderUpdated: true,
        });

    } catch (error) {
        console.log("Error saving review:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_order_review = async (req, res) => {
    try {
        const { reviewId, ownerId } = req.params;
        const { rating, review } = req.body;

        if (!rating || !review) {
            return res.status(400).json({ message: "Rating and review are required" });
        }

        if (rating < 1 || rating > 5) {
            return res.status(400).json({ message: "Rating must be between 1 and 5" });
        }

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });
        const ReviewModel = customerDbConnection.model("Review", ReviewSchema);

        const updatedReview = await ReviewModel.findByIdAndUpdate(
            reviewId,
            {
                rating,
                review,
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );

        if (!updatedReview) {
            return res.status(404).json({ message: "Review not found" });
        }

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerReviewModel = ownerDbConnection.model("OwnerReview", OwnerReviewSchema);

        // Update the corresponding review in owner database using multiple criteria
        const updatedOwnerReview = await OwnerReviewModel.findOneAndUpdate(
            {
                orderno: updatedReview.orderno,
                businessid: updatedReview.businessid,
                branchid: updatedReview.branchid,
                fiscalyearid: updatedReview.fiscalyearid
            },
            {
                rating,
                review,
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: updatedReview.customerid },
            customerDbConnection
        );

        return res.status(200).json({
            message: "Review updated successfully in both databases",
            review: attachTimestampFields(updatedReview, dtSettings),
            ownerReview: updatedOwnerReview,
        });

    } catch (error) {
        console.log("Error updating review:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_order_review = async (req, res) => {
    try {
        const { reviewId, ownerId } = req.params;

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
        const ReviewModel = customerDbConnection.model("Review", ReviewSchema);

        const reviewToDelete = await ReviewModel.findById(reviewId);

        if (!reviewToDelete) {
            return res.status(404).json({ message: "Review not found" });
        }

        // Delete from customer database
        await ReviewModel.findByIdAndDelete(reviewId);

        // Get owner database connection
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerReviewModel = ownerDbConnection.model("OwnerReview", OwnerReviewSchema);

        // Delete from owner database using multiple criteria
        await OwnerReviewModel.findOneAndDelete({
            orderno: reviewToDelete.orderno,
            businessid: reviewToDelete.businessid,
            branchid: reviewToDelete.branchid,
            fiscalyearid: reviewToDelete.fiscalyearid
        });

        await CustomerOrderModel.findOneAndUpdate(
            { orderno: reviewToDelete.orderno },
            {
                $unset: { ratingid: 1 },
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );

        return res.status(200).json({ message: "Review deleted successfully from both databases", orderUpdated: true });

    } catch (error) {
        console.log("Error deleting review:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_order_review = async (req, res) => {
    try {
        const { orderId } = req.params;

        const CustomerOrderModel = req.db.model("CustomerOrder", CustomerOrderSchema);
        const ReviewModel = req.db.model("Review", ReviewSchema);

        const order = await CustomerOrderModel.findOne({ _id: orderId });

        if (!order) {
            return res.status(404).json({ message: "Order not found." });
        }

        const review = await ReviewModel.findOne({ ratingid: order.ratingid });

        if (!review) {
            return res.status(404).json({ message: "No review found for this order." });
        }

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: review.customerid ?? order.customerid },
            req.db
        );

        return res.status(200).json(attachTimestampFields(review, dtSettings));
    } catch (error) {
        console.log("Error fetching order review:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Resolves branch, owner, customer, timezone, and channel for Customer App / Website coupon endpoints.
 */
const resolveCustomerCouponRequestContext = async (req) => {
    const branchParam = req.params.branchid || req.query.branchid || req.body?.branchid;
    const customerParam = req.params.customerid || req.query.customerid || req.body?.customerid || null;
    const phoneParam = req.query.phone || req.body?.phone || "";
    const defaultChannel = String(req.originalUrl || "").startsWith("/Website") ? "website" : "user_app";

    const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }

    const branchQuery = /^[0-9a-fA-F]{24}$/.test(String(branchParam || "").trim())
        ? { _id: String(branchParam).trim() }
        : (Number.isFinite(Number(branchParam)) ? { branchid: Number(branchParam) } : null);

    if (!branchQuery) {
        return { errorStatus: 400, errorMessage: "Valid branchid is required." };
    }

    const branchAdmin = await Branch_Admin(adminDb).findOne(branchQuery).lean();
    if (!branchAdmin) {
        return { errorStatus: 404, errorMessage: "Branch not found in admin database." };
    }

    const owner = await Owner(adminDb).findOne({ ownerid: branchAdmin.ownerid }).lean();
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner database not found." };
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
    const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

    const [branchData, miscSetting, branchHoursDoc] = await Promise.all([
        BranchModel.findOne({ branchid: branchAdmin.branchid }).lean(),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        BranchHoursModel.findOne({ branchid: branchAdmin.branchid }).lean(),
    ]);

    if (!branchData) {
        return { errorStatus: 404, errorMessage: "Branch not found." };
    }

    let resolvedCustomerId = null;
    let resolvedCustomerPhone = String(phoneParam || "").trim();

    if (customerParam || resolvedCustomerPhone) {
        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                const CustomerCol = Customer(customerDbConnection);
                let customer = null;
                if (customerParam && /^[0-9a-fA-F]{24}$/.test(String(customerParam).trim())) {
                    customer = await CustomerCol.findOne({ _id: String(customerParam).trim() }).lean();
                } else if (customerParam && Number.isFinite(Number(customerParam))) {
                    customer = await CustomerCol.findOne({ customerid: Number(customerParam) }).lean();
                }
                if (!customer && resolvedCustomerPhone) {
                    customer = await CustomerCol.findOne({ phone: resolvedCustomerPhone }).lean();
                }
                if (customer) {
                    resolvedCustomerId = customer.customerid;
                    if (!resolvedCustomerPhone && customer.phone) {
                        resolvedCustomerPhone = customer.phone;
                    }
                }
            }
        } catch (custErr) {
            console.warn("Customer lookup warning in coupon context:", custErr.message || custErr);
        }
    }

    return {
        adminDb,
        owner,
        ownerDbConnection,
        branchData,
        defaultChannel,
        resolvedCustomerId,
        resolvedCustomerPhone,
        timeZone: miscSetting?.timeZone || branchHoursDoc?.timezone || "UTC",
        decimalPlaces: branchData.decimal ?? 2,
    };
};

const get_available_coupons = async (req, res) => {
    try {
        const ctx = await resolveCustomerCouponRequestContext(req);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const { getAvailableCouponsForContext } = require("../../../utils/couponValidator");
        const {
            ordertype = "",
            channel = ctx.defaultChannel,
        } = req.query;
        const subtotalprice = req.query.subtotalprice ?? req.query.subtotal ?? req.query.subTotal ?? 0;

        const result = await getAvailableCouponsForContext({
            ownerDbConnection: ctx.ownerDbConnection,
            adminDb: ctx.adminDb,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.branchData.businessid,
            branchId: ctx.branchData.branchid,
            branchCurrency: ctx.branchData.currency || "",
            branchCurrencySymbol: ctx.branchData.currencysymbol || "",
            currencyConfig: ctx.branchData,
            orderType: ordertype,
            channel,
            subtotalprice: Number(subtotalprice) || 0,
            customerId: ctx.resolvedCustomerId,
            customerPhone: ctx.resolvedCustomerPhone,
            timeZone: ctx.timeZone,
            decimalPlaces: ctx.decimalPlaces,
        });

        const dtSettings = ctx.resolvedCustomerId != null
            ? await resolveCustomerDateTimeSettings({ customerid: ctx.resolvedCustomerId }, req.db)
            : null;
        const coupons = Array.isArray(result.coupons) && dtSettings
            ? result.coupons.map((c) => ({
                ...c,
                ...(c.endDate ? { endDateFormatted: formatCalendarDateByCustomerSettings(c.endDate, dtSettings) } : {}),
            }))
            : result.coupons;

        return res.status(200).json({
            enabled: result.enabled,
            coupons,
            currencyMeta: result.currencyMeta || null,
            dateTimeSettings: dtSettings || null,
        });
    } catch (error) {
        console.error("Error fetching customer/website available coupons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const validate_coupon = async (req, res) => {
    try {
        const ctx = await resolveCustomerCouponRequestContext(req);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const { validateAndComputeCoupon } = require("../../../utils/couponValidator");
        const {
            couponcode,
            couponCode,
            ordertype = "",
            channel = ctx.defaultChannel,
            excludeOrderId = null,
        } = req.body;
        const subtotalprice = req.body.subtotalprice ?? req.body.subtotal ?? req.body.subTotal ?? 0;

        const validation = await validateAndComputeCoupon({
            ownerDbConnection: ctx.ownerDbConnection,
            adminDb: ctx.adminDb,
            ownerId: ctx.owner.ownerid,
            couponCode: couponcode ?? couponCode,
            businessId: ctx.branchData.businessid,
            branchId: ctx.branchData.branchid,
            branchCurrency: ctx.branchData.currency || "",
            branchCurrencySymbol: ctx.branchData.currencysymbol || "",
            currencyConfig: ctx.branchData,
            orderType: ordertype,
            channel,
            subtotalprice: Number(subtotalprice) || 0,
            customerId: ctx.resolvedCustomerId,
            customerPhone: ctx.resolvedCustomerPhone,
            timeZone: ctx.timeZone,
            decimalPlaces: ctx.decimalPlaces,
            excludeOrderId,
        });

        if (!validation.valid) {
            return res.status(validation.statusCode || 400).json({
                valid: false,
                message: validation.message,
            });
        }

        return res.status(200).json({
            valid: true,
            message: validation.message,
            discountAmount: validation.discountAmount,
            coupon: validation.couponSnapshot,
        });
    } catch (error) {
        console.error("Error validating customer/website coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_order,
    get_orderdetails,
    add_order,
    update_order,
    save_order_review,
    edit_order_review,
    delete_order_review,
    get_order_review,
    get_available_coupons,
    validate_coupon,
    prepareCustomerOrderContext,
    createCustomerOrderFromPrepared,
};