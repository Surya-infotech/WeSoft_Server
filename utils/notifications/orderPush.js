"use strict";

const {
    Owner,
    CustomerOrderSchema,
    formatCurrencyAmount,
    notifyCustomerOnWhatsAppOrderCompleted,
    notifyCustomerOnWhatsAppOrderDelivered,
    notifyCustomerOnWhatsAppOrderCancelled,
    buildOwnerWorkspaceUrl,
    buildCustomerWebsiteUrl,
    DEFAULT_NOTIFICATION_ICON,
    normalizeCurrencyPosition,
    dispatchOwnerNotification,
    isDineInOrderType,
    buildOrderDetailsSnapshot,
    dispatchEmployeeNotifications,
    dispatchCustomerNotification,
} = require("./pushTransport");

function buildNewOrderSummary(details = {}) {
    const orderId = details.orderId ? String(details.orderId) : "";
    const orderNo = details.orderNo != null ? String(details.orderNo) : "";
    const kotNo = details.kotNo != null ? String(details.kotNo) : "";
    const orderType = details.orderType ? String(details.orderType).trim() : "";
    const tableNo = details.tableNo != null ? String(details.tableNo).trim() : "";
    const branchId = details.branchId != null ? String(details.branchId) : "";
    const branchName = details.branchName ? String(details.branchName).trim() : "";
    const customerName = details.customerName ? String(details.customerName).trim() : "Customer";
    const itemCount = Number(details.itemCount) || 0;

    const formattedTotal = formatCurrencyAmount(details.totalPrice || 0, {
        currencysymbol: details.currencySymbol || "$",
        currencyposition: normalizeCurrencyPosition(details.currencyPosition),
        decimal: details.decimal,
        thousandseparator: details.thousandSeparator,
        decimalseparator: details.decimalSeparator,
    });

    const orderTypeLabel = isDineInOrderType(orderType) && tableNo
        ? `${orderType} (Table ${tableNo})`
        : (orderType || "New");

    const itemSummary = itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "";
    const summaryDetails = [itemSummary, formattedTotal].filter(Boolean).join(" • ");
    const branchSuffix = branchName ? ` at ${branchName}` : "";

    const title = orderNo ? `New Order #${orderNo} Received! 🛎️` : "New Order Received! 🛎️";
    const body = `${customerName} placed a ${orderTypeLabel} order (${summaryDetails})${branchSuffix}.`;

    return {
        orderId,
        orderNo,
        title,
        body,
        baseData: {
            orderId,
            orderNo,
            kotNo,
            orderType,
            tableNo,
            branchId,
            branchName,
            customerName,
            customerPhone: details.customerPhone || "",
            totalPrice: details.totalPrice != null ? String(details.totalPrice) : "0",
            formattedTotal,
            currencySymbol: details.currencySymbol || "$",
            paymentMethod: details.paymentMethod || "",
            paymentStatus: details.paymentStatus || "",
            itemCount: String(itemCount),
        },
    };
}

async function notifyOwnerOnNewOrder(owner, details = {}, adminDb = null) {
    if (!owner) return;

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(owner);
    const summary = buildNewOrderSummary(details);
    const inAppUrl = summary.orderId ? `/Home/OrderDetail/${summary.orderId}` : "/Home/Order";
    const uniqueTag = `owner_new_order_${summary.orderId || summary.orderNo || Date.now()}`;

    await dispatchOwnerNotification({
        owner,
        title: summary.title,
        body: summary.body,
        type: "ORDER",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_NEW_ORDER",
            tag: uniqueTag,
            ...summary.baseData,
            subdomain: owner.subdomain || "",
        },
        adminDb,
        waitForPush: false,
    });
}


async function notifyBranchStaffOnNewOrder(
    owner,
    details = {},
    {
        ownerDbConnection = null,
        employeeDbConnection = null,
        includeCashiers = false,
        waitForPush = false,
    } = {}
) {
    if (!owner || details.branchId == null || details.branchId === "") return;

    const summary = buildNewOrderSummary(details);
    const isDineIn = isDineInOrderType(details.orderType);
    const roles = ["Head Chef"];
    if (isDineIn) roles.push("Waiter");
    if (includeCashiers) roles.push("Cashier");

    const kotLabel = summary.baseData.kotNo ? `KOT #${summary.baseData.kotNo}` : "New KOT";
    const orderNoSuffix = summary.orderNo ? ` (Order #${summary.orderNo})` : "";
    const orderTypeLabel = isDineIn && details.tableNo
        ? `${details.orderType} (Table ${details.tableNo})`
        : (details.orderType || "Order");
    const itemCountNum = Number(details.itemCount) || 0;
    const itemLabel = itemCountNum > 0 ? `${itemCountNum} item${itemCountNum === 1 ? "" : "s"}` : "items";

    await dispatchEmployeeNotifications({
        owner,
        branchId: details.branchId,
        roles,
        excludeEmployeeIds: details.actorEmployeeId ? [details.actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyBranchStaffOnNewOrder",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            if (roleLower === "head chef") {
                return {
                    title: `${kotLabel} Received${orderNoSuffix}`,
                    body: `${orderTypeLabel} • ${itemLabel} from ${details.customerName || "Customer"}. Ready for kitchen confirmation.`,
                    type: "KOT",
                    inAppUrl: "/Kitchen",
                    data: {
                        type: "HEADCHEF_NEW_KOT",
                        screen: "Kitchen",
                        tag: `headchef_new_kot_${summary.orderId}_${summary.baseData.kotNo}`,
                        ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                        ...summary.baseData,
                    },
                };
            }
            if (roleLower === "cashier" || roleLower === "pos operator") {
                return {
                    title: summary.title,
                    body: summary.body,
                    type: "ORDER",
                    inAppUrl: summary.orderId ? `/OrderDetail_Cashier/${summary.orderId}` : "/Order",
                    data: {
                        type: "CASHIER_NEW_ORDER",
                        screen: "OrderDetail_Cashier",
                        tag: `cashier_new_order_${summary.orderId || summary.orderNo || Date.now()}`,
                        ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                        ...summary.baseData,
                    },
                };
            }
            // Waiter (Dine-in)
            return {
                title: summary.title,
                body: summary.body,
                type: "ORDER",
                inAppUrl: summary.orderId ? `/OrderDetail/${summary.orderId}` : "/Order",
                data: {
                    type: "WAITER_NEW_ORDER",
                    screen: "OrderDetail",
                    tag: `waiter_new_order_${summary.orderId || summary.orderNo || Date.now()}`,
                    ownerId: owner.ownerid != null ? String(owner.ownerid) : "",
                    ...summary.baseData,
                },
            };
        },
    });
}

/**
 * Notify Head Chef, Cashier, and Waiter when items (new KOT) are added to an existing order.
 */
async function notifyStaffOnOrderItemsAdded(
    owner,
    details = {},
    {
        ownerDbConnection = null,
        employeeDbConnection = null,
        waitForPush = false,
    } = {}
) {
    if (!owner || details.branchId == null || details.branchId === "") return;

    const orderId = details.orderId ? String(details.orderId) : "";
    const orderNo = details.orderNo != null ? String(details.orderNo) : "";
    const kotNo = details.kotNo != null ? String(details.kotNo) : "";
    const itemCountNum = Number(details.itemCount) || 0;
    const itemLabel = itemCountNum > 0 ? `${itemCountNum} new item${itemCountNum === 1 ? "" : "s"}` : "New items";
    const customerName = details.customerName || "Customer";
    const roles = ["Head Chef", "Cashier"];
    const employeeIds = [];
    if (isDineInOrderType(details.orderType)) {
        // Always include branch Waiter role (plus assignedWaiterId if provided, deduplicated) so active waiters are reliably notified
        roles.push("Waiter");
        if (details.assignedWaiterId) {
            employeeIds.push(details.assignedWaiterId);
        }
    }

    await dispatchEmployeeNotifications({
        owner,
        branchId: details.branchId,
        roles,
        employeeIds,
        excludeEmployeeIds: details.actorEmployeeId ? [details.actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnOrderItemsAdded",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            const isHeadChef = roleLower === "head chef";
            const isCashier = roleLower === "cashier" || roleLower === "pos operator";
            const screen = isHeadChef ? "Kitchen" : (isCashier ? "OrderDetail_Cashier" : "OrderDetail");
            return {
                title: orderNo
                    ? `Items Added to Order #${orderNo}${kotNo ? ` (KOT #${kotNo})` : ""}`
                    : `New Items Added${kotNo ? ` (KOT #${kotNo})` : ""}`,
                body: `${itemLabel} added by ${customerName}${details.tableNo ? ` at Table ${details.tableNo}` : ""}.`,
                type: isHeadChef ? "KOT" : "ORDER",
                inAppUrl: isHeadChef ? "/Kitchen" : `/${screen}/${orderId}`,
                data: {
                    type: isHeadChef ? "KOT_ITEMS_ADDED" : "ORDER_ITEMS_ADDED",
                    screen,
                    orderId,
                    orderNo,
                    kotNo,
                    tableNo: details.tableNo ? String(details.tableNo) : "",
                    orderType: details.orderType || "",
                    branchId: String(details.branchId),
                    tag: `order_items_added_${orderId}_${kotNo}`,
                },
            };
        },
    });
}

/**
 * Notify a Chef when a KOT or specific KOT item is assigned to them by the Head Chef.
 */
async function notifyChefOnKotAssignment({
    owner,
    order,
    kotNo,
    assignedEmployeeId,
    itemId = "",
    itemName = "",
    itemCount = 0,
    assignedByName = "Head Chef",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || assignedEmployeeId == null) return;

    const snap = buildOrderDetailsSnapshot(order);
    const normalizedItemId = itemId != null ? String(itemId) : "";
    const title = itemName
        ? `Item Assigned - KOT #${kotNo}`
        : `KOT #${kotNo} Assigned to You`;
    const detailLabel = itemName
        ? `"${itemName}"`
        : `${itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "KOT items"}`;
    const body = `${detailLabel} in Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) assigned by ${assignedByName}.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        employeeIds: [assignedEmployeeId],
        title,
        body,
        type: "KOT",
        inAppUrl: "/MyAssignments",
        data: {
            type: "CHEF_KOT_ASSIGNED",
            screen: "MyAssignments",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            kotNo: kotNo != null ? String(kotNo) : "",
            itemId: normalizedItemId,
            itemName: itemName ? String(itemName) : "",
            orderType: snap.orderType,
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            assignedToEmployeeId: String(assignedEmployeeId),
            tag: normalizedItemId
                ? `chef_assigned_${snap.orderId}_${kotNo}_${normalizedItemId}_${assignedEmployeeId}`
                : `chef_assigned_${snap.orderId}_${kotNo}_${assignedEmployeeId}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyChefOnKotAssignment",
    });
}

/**
 * Convenience wrapper to notify Head Chef (and floor staff) from a saved Order containing an Open KOT.
 */
async function notifyBranchStaffOnOpenKot({
    owner,
    order,
    kotNo = null,
    actorEmployeeId = null,
    includeCashiers = false,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const kots = Array.isArray(order.kotDetails) ? order.kotDetails : [];
    const targetKot = kotNo != null
        ? kots.find((k) => k?.kotNo == kotNo)
        : (kots[kots.length - 1] || null);
    const resolvedKotNo = kotNo != null ? kotNo : (targetKot?.kotNo ?? "");
    const kotItems = Array.isArray(targetKot?.kotItems) ? targetKot.kotItems : [];
    const itemCount = kotItems.reduce((sum, item) => sum + (Number(item?.qty) || 1), 0);

    await notifyBranchStaffOnNewOrder(
        owner,
        {
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            kotNo: resolvedKotNo,
            orderType: snap.orderType,
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            branchName: snap.branchName,
            customerName: snap.customerName,
            customerPhone: order.phone || order.customerphone || "",
            totalPrice: order.totalprice,
            currencySymbol: order.currencysymbol || "$",
            currencyPosition: order.currencyposition,
            decimal: order.decimal,
            thousandSeparator: order.thousandseparator,
            decimalSeparator: order.decimalseparator,
            paymentMethod: order.paymentmethod || "",
            paymentStatus: order.paymentstatus || "",
            itemCount,
            actorEmployeeId,
        },
        {
            ownerDbConnection,
            employeeDbConnection,
            includeCashiers,
            waitForPush,
        }
    );
}

/**
 * Notify Head Chef(s) and, for Dine-in orders, Waiter(s) when a Chef marks a KOT item as "Ready to Serve".
 */
async function notifyHeadChefOnItemReady({
    owner,
    order,
    kotNo,
    item = null,
    chefName = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const isDineIn = isDineInOrderType(snap.orderType);
    const roles = isDineIn ? ["Head Chef", "Waiter"] : ["Head Chef"];
    const cleanItemName = item?.itemname ? String(item.itemname).trim() : "Item";
    const cleanChefName = String(chefName || item?.assignedToEmployeeName || "").trim();
    const kotLabel = kotNo != null && kotNo !== "" ? `KOT #${kotNo}` : "KOT";
    const title = `Item Ready to Serve - ${kotLabel}`;
    const chefSuffix = cleanChefName ? ` by ${cleanChefName}` : "";
    const body = `${cleanItemName} for Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) is ready to serve${chefSuffix}.`;
    const itemIdStr = item?._id ? String(item._id) : "";
    const sharedItemData = {
        orderId: snap.orderId,
        orderNo: snap.orderNo,
        kotNo: kotNo != null ? String(kotNo) : "",
        itemId: itemIdStr,
        itemName: cleanItemName,
        itemStatus: "Ready to Serve",
        orderType: snap.orderType,
        tableNo: snap.tableNo,
        branchId: snap.branchId,
    };

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyHeadChefOnItemReady",
        resolveRecipientPayload: ({ role }) => {
            const isHeadChef = String(role || "").trim().toLowerCase() === "head chef";
            if (isHeadChef) {
                return {
                    title,
                    body,
                    type: "KOT",
                    inAppUrl: "/Kitchen",
                    data: {
                        type: "HEADCHEF_ITEM_READY_TO_SERVE",
                        screen: "Kitchen",
                        ...sharedItemData,
                        tag: `headchef_item_ready_${snap.orderId}_${kotNo}_${itemIdStr || cleanItemName}`,
                    },
                };
            }
            return {
                title,
                body,
                type: "KOT",
                inAppUrl: snap.orderId ? `/OrderDetail/${snap.orderId}` : "/Order",
                data: {
                    type: "ITEM_READY_TO_SERVE",
                    screen: "OrderDetail",
                    ...sharedItemData,
                    tag: `waiter_item_ready_${snap.orderId}_${kotNo}_${itemIdStr || cleanItemName}`,
                },
            };
        },
    });
}

/**
 * Notify Waiters / Cashiers when a KOT is Ready to Serve or Completed.
 */
async function notifyStaffOnKotReady({
    owner,
    order,
    kotNo,
    isCompleted = false,
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const isDineIn = isDineInOrderType(snap.orderType);
    const roles = isDineIn ? ["Waiter"] : ["Cashier"];
    const employeeIds = [];
    if (
        isDineIn &&
        order.employeeid != null &&
        (!order.createdBy || String(order.createdBy).trim().toLowerCase() === "waiter")
    ) {
        employeeIds.push(order.employeeid);
    }

    const statusLabel = isCompleted ? "Completed" : "Ready to Serve";
    const kotLabel = kotNo != null && kotNo !== "" ? `KOT #${kotNo}` : "KOT";
    const title = `${kotLabel} is ${statusLabel}`;
    const body = `${kotLabel} for Order #${snap.orderNo || "-"} (${snap.orderTypeLabel}) is ${statusLabel.toLowerCase()}.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles,
        employeeIds,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnKotReady",
        resolveRecipientPayload: ({ role }) => {
            const isCashier = String(role || "").toLowerCase() === "cashier";
            const screen = isCashier ? "OrderDetail_Cashier" : "OrderDetail";
            return {
                title,
                body,
                type: "KOT",
                inAppUrl: snap.orderId ? `/${screen}/${snap.orderId}` : "/Order",
                data: {
                    type: isCompleted ? "KOT_COMPLETED" : "KOT_READY_TO_SERVE",
                    screen,
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    kotNo: kotNo != null ? String(kotNo) : "",
                    kotStatus: statusLabel,
                    orderType: snap.orderType,
                    tableNo: snap.tableNo,
                    branchId: snap.branchId,
                    tag: `kot_${isCompleted ? "completed" : "ready"}_${snap.orderId}_${kotNo}`,
                },
            };
        },
    });
}

/**
 * Notify a Delivery Driver when a Delivery order is assigned or reassigned to them,
 * and notify the previous driver when an order is reassigned away.
 */
async function notifyDriverOnOrderAssigned({
    owner,
    order,
    driverId,
    driverName = "",
    previousDriverId = null,
    isReassigned = false,
    assignedByName = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || driverId == null) return;

    const snap = buildOrderDetailsSnapshot(order);
    const addressText =
        order.locationdetails?.address ||
        order.deliveryaddress ||
        order.customeraddress ||
        "";
    const formattedTotal = formatCurrencyAmount(order.totalprice || 0, {
        currencysymbol: order.currencysymbol || "$",
        currencyposition: normalizeCurrencyPosition(order.currencyposition),
        decimal: order.decimal,
        thousandseparator: order.thousandseparator,
        decimalseparator: order.decimalseparator,
    });

    const title = isReassigned
        ? `Delivery Order #${snap.orderNo || "-"} Assigned to You`
        : `New Delivery Assigned - Order #${snap.orderNo || "-"}`;
    const detailsParts = [snap.customerName, addressText || snap.branchName, formattedTotal].filter(Boolean);
    const body = `${detailsParts.join(" • ")}${assignedByName ? ` (Assigned by ${assignedByName})` : ""}.`;

    const dispatches = [
        dispatchEmployeeNotifications({
            owner,
            branchId: snap.branchId,
            employeeIds: [driverId],
            title,
            body,
            type: "DELIVERY",
            inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/DeliveryOrders",
            data: {
                type: "DRIVER_ORDER_ASSIGNED",
                screen: "OrderDetail_Cashier",
                orderId: snap.orderId,
                orderNo: snap.orderNo,
                orderType: "Delivery",
                isReassigned: String(Boolean(isReassigned)),
                branchId: snap.branchId,
                branchName: snap.branchName,
                customerName: snap.customerName,
                formattedTotal,
                driverId: String(driverId),
                tag: `driver_${isReassigned ? "reassigned" : "assigned"}_${snap.orderId}_${driverId}`,
            },
            ownerDbConnection,
            employeeDbConnection,
            waitForPush,
            logLabel: "notifyDriverOnOrderAssigned",
        }),
    ];

    if (
        isReassigned &&
        previousDriverId != null &&
        String(previousDriverId) !== String(driverId)
    ) {
        const cleanNewDriver = driverName || order.assignedDriverName || "another driver";
        const actorSuffix = assignedByName ? ` by ${assignedByName}` : "";
        dispatches.push(
            dispatchEmployeeNotifications({
                owner,
                branchId: snap.branchId,
                employeeIds: [previousDriverId],
                title: `Delivery Order #${snap.orderNo || "-"} Reassigned`,
                body: `Order #${snap.orderNo || "-"} (${snap.customerName}) has been reassigned to ${cleanNewDriver}${actorSuffix}.`,
                type: "DELIVERY",
                inAppUrl: "/DeliveryOrders",
                data: {
                    type: "DRIVER_ORDER_REASSIGNED",
                    screen: "DeliveryOrders",
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    orderType: "Delivery",
                    branchId: snap.branchId,
                    branchName: snap.branchName,
                    driverId: String(driverId),
                    previousDriverId: String(previousDriverId),
                    tag: `driver_unassigned_${snap.orderId}_${previousDriverId}`,
                },
                ownerDbConnection,
                employeeDbConnection,
                waitForPush,
                logLabel: "notifyPreviousDriverOnReassignment",
            })
        );
    }

    await Promise.all(dispatches);
}

/**
 * Notify branch Cashiers when a Delivery Driver updates order delivery status.
 */
async function notifyCashiersOnDeliveryStatusUpdate({
    owner,
    order,
    orderStatus = "",
    driverName = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order || !orderStatus) return;

    const snap = buildOrderDetailsSnapshot(order);
    const driverLabel = driverName || order.assignedDriverName || "Delivery Driver";

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title: `Order #${snap.orderNo || "-"} - ${orderStatus}`,
        body: `${driverLabel} marked delivery for ${snap.customerName} as ${orderStatus}.`,
        type: "DELIVERY",
        inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/Order",
        data: {
            type: "DELIVERY_STATUS_UPDATED",
            screen: "OrderDetail_Cashier",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            orderType: "Delivery",
            orderStatus,
            branchId: snap.branchId,
            tag: `delivery_status_${snap.orderId}_${orderStatus}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyCashiersOnDeliveryStatusUpdate",
    });
}

/**
 * Notify branch Cashiers when an employee (e.g., Waiter) completes an order.
 */
async function notifyCashiersOnOrderCompleted({
    owner,
    order,
    actorEmployeeId = null,
    actorName = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const orderLabel = snap.orderNo ? `Order #${snap.orderNo}` : "Order";
    const cleanActorName = String(actorName || "").trim();
    const body = cleanActorName
        ? `${cleanActorName} completed ${orderLabel} (${snap.orderTypeLabel}) for ${snap.customerName}.`
        : `${orderLabel} (${snap.orderTypeLabel}) for ${snap.customerName} has been completed.`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier"],
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        title: `${orderLabel} Completed`,
        body,
        type: "ORDER",
        inAppUrl: snap.orderId ? `/OrderDetail_Cashier/${snap.orderId}` : "/Order",
        data: {
            type: "CASHIER_ORDER_COMPLETED",
            screen: "OrderDetail_Cashier",
            orderId: snap.orderId,
            orderNo: snap.orderNo,
            orderType: snap.orderType,
            orderStatus: "Completed",
            tableNo: snap.tableNo,
            branchId: snap.branchId,
            tag: `cashier_order_completed_${snap.orderId || snap.orderNo}`,
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyCashiersOnOrderCompleted",
    });
}

function classifyInventoryStockState(currentStock, lowStockThreshold) {
    const stock = Number(currentStock) || 0;
    const threshold = Math.max(0, Number(lowStockThreshold) || 0);
    if (stock <= 0) return "out_of_stock";
    if (threshold > 0 && stock <= threshold) return "low_stock";
    return "in_stock";
}

/**
 * Notify Owner Panel (in-app + Web Push) when an ingredient transitions to Low Stock or Out of Stock.
 */
async function notifyOwnerOnInventoryStockAlert({
    owner = null,
    ownerId = null,
    ingredient = null,
    branchId = null,
    branchName = "",
    previousStock = null,
    currentStock = 0,
    previousLowStockThreshold = null,
    lowStockThreshold = 0,
    baseUnit = "",
    adminDb = null,
    waitForPush = false,
} = {}) {
    if (ingredient?.status === false) {
        return { skipped: true, reason: "ingredient_inactive" };
    }

    const effectiveThreshold = Math.max(0, Number(lowStockThreshold) || 0);
    const prevThreshold = previousLowStockThreshold != null
        ? Math.max(0, Number(previousLowStockThreshold) || 0)
        : effectiveThreshold;

    const nextState = classifyInventoryStockState(currentStock, effectiveThreshold);
    if (nextState !== "low_stock" && nextState !== "out_of_stock") {
        return { skipped: true, reason: "stock_healthy", state: nextState };
    }

    const prevState = previousStock !== null && previousStock !== undefined
        ? classifyInventoryStockState(previousStock, prevThreshold)
        : null;
    if (prevState === nextState) {
        return { skipped: true, reason: "unchanged_alert_state", state: nextState };
    }

    let resolvedOwner = owner;
    if (!resolvedOwner && ownerId != null && adminDb) {
        try {
            resolvedOwner = await Owner(adminDb).findOne({ ownerid: Number(ownerId) });
        } catch (err) {
            console.warn("[Notification] Could not resolve owner for inventory alert:", err.message || err);
        }
    }
    if (!resolvedOwner) {
        return { skipped: true, reason: "owner_not_found", state: nextState };
    }

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(resolvedOwner);
    const ingName = ingredient?.ingredientname ? String(ingredient.ingredientname).trim() : "Ingredient";
    const ingId = ingredient?.ingredientid != null ? String(ingredient.ingredientid) : "";
    const ingMongoId = ingredient?._id ? String(ingredient._id) : "";
    const cleanBranchName = String(branchName || "").trim();
    const branchParen = cleanBranchName ? ` (${cleanBranchName})` : "";
    const branchAt = cleanBranchName ? ` at ${cleanBranchName}` : "";
    const cleanUnit = String(baseUnit || ingredient?.baseunit || "").trim();
    const unitSuffix = cleanUnit ? ` ${cleanUnit}` : "";
    const stockNum = Number(currentStock) || 0;

    const isOutOfStock = nextState === "out_of_stock";
    const title = isOutOfStock
        ? `Out of Stock: ${ingName}${branchParen}`
        : `Low Stock Alert: ${ingName}${branchParen}`;
    const body = isOutOfStock
        ? `${ingName} is out of stock (current: ${stockNum}${unitSuffix})${branchAt}. Please restock immediately.`
        : `${ingName} is running low (${stockNum}${unitSuffix} left, threshold: ${effectiveThreshold}${unitSuffix})${branchAt}.`;

    const inAppUrl = ingMongoId
        ? `/Inventory/EditIngredient/${ingMongoId}`
        : (ingId ? `/Inventory/EditIngredient/${ingId}` : "/Report/LowStockReport");
    const notificationType = isOutOfStock ? "OWNER_INVENTORY_OUT_OF_STOCK" : "OWNER_INVENTORY_LOW_STOCK";

    await dispatchOwnerNotification({
        owner: resolvedOwner,
        title,
        body,
        type: "INVENTORY",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: notificationType,
            stockStatus: nextState,
            ingredientId: ingId,
            ingredientMongoId: ingMongoId,
            ingredientName: ingName,
            branchId: branchId != null ? String(branchId) : "",
            branchName: cleanBranchName,
            currentStock: String(stockNum),
            lowStockThreshold: String(effectiveThreshold),
            baseUnit: cleanUnit,
            subdomain: resolvedOwner.subdomain || "",
            tag: `owner_inventory_${nextState}_${ingId || ingMongoId || ingName}_${branchId ?? "all"}`,
        },
        adminDb,
        waitForPush,
    });

    return { skipped: false, state: nextState, notificationType };
}

/**
 * Notify Owner Panel (in-app + Web Push) when a physical stock count is submitted for approval or posted.
 */
async function notifyOwnerOnStockCountEvent({
    owner = null,
    ownerId = null,
    stockCount = null,
    eventType = "SUBMITTED",
    actorName = "",
    adminDb = null,
    waitForPush = false,
} = {}) {
    if (!stockCount) return { skipped: true, reason: "missing_stock_count" };

    let resolvedOwner = owner;
    if (!resolvedOwner && ownerId != null && adminDb) {
        try {
            resolvedOwner = await Owner(adminDb).findOne({ ownerid: Number(ownerId) });
        } catch (err) {
            console.warn("[Notification] Could not resolve owner for stock count alert:", err.message || err);
        }
    }
    if (!resolvedOwner) {
        return { skipped: true, reason: "owner_not_found" };
    }

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(resolvedOwner);
    const countNo = String(stockCount.countNo || `SC-${stockCount.countid || ""}`).trim();
    const branchName = String(stockCount.branchname || "").trim();
    const branchSuffix = branchName ? ` (${branchName})` : "";
    const actor = String(actorName || stockCount.submittedByName || stockCount.approvedByName || "Staff").trim();
    const counted = Number(stockCount?.summary?.countedItems || 0);
    const total = Number(stockCount?.summary?.totalItems || 0);
    const isCompleted = String(eventType || "").toUpperCase() === "COMPLETED";

    const title = isCompleted
        ? `Stock Count Posted: ${countNo}${branchSuffix}`
        : `Stock Count Awaiting Approval: ${countNo}${branchSuffix}`;
    const body = isCompleted
        ? `${actor} approved & posted ${countNo} (${counted}/${total} items counted).`
        : `${actor} submitted stock count ${countNo} (${counted}/${total} items counted) for review.`;

    const inAppUrl = stockCount.countid
        ? `/Inventory/StockCounts/${stockCount.countid}`
        : "/Inventory/StockCounts";

    await dispatchOwnerNotification({
        owner: resolvedOwner,
        title,
        body,
        type: "INVENTORY",
        inAppUrl,
        pushUrl: `${ownerWorkspaceUrl}${inAppUrl}`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: isCompleted ? "OWNER_STOCK_COUNT_COMPLETED" : "OWNER_STOCK_COUNT_SUBMITTED",
            countId: String(stockCount.countid || ""),
            countNo,
            branchId: stockCount.branchid != null ? String(stockCount.branchid) : "",
            branchName,
            status: stockCount.status || "",
            subdomain: resolvedOwner.subdomain || "",
            tag: `owner_stock_count_${stockCount.countid || countNo}_${eventType}`,
        },
        adminDb,
        waitForPush,
    });

    return { skipped: false, eventType };
}


async function notifyStaffOnOrderCancelled({
    owner,
    order,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    cancelReason = "",
    actorEmployeeId = null,
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !order) return;

    const snap = buildOrderDetailsSnapshot(order);
    const employeeIds = [];
    if (order.employeeid != null) employeeIds.push(order.employeeid);
    if (order.assignedDriverId != null) employeeIds.push(order.assignedDriverId);

    let title = `Order #${snap.orderNo || "-"} Cancelled`;
    let subject = `Order #${snap.orderNo || "-"}`;
    if (cancelScope === "kot" && cancelledKot?.kotNo != null) {
        title = `KOT #${cancelledKot.kotNo} Cancelled (Order #${snap.orderNo || "-"})`;
        subject = `KOT #${cancelledKot.kotNo} in Order #${snap.orderNo || "-"}`;
    } else if (cancelScope === "item" && cancelledItem?.itemname) {
        title = `Item Cancelled (Order #${snap.orderNo || "-"})`;
        subject = `"${cancelledItem.itemname}" in Order #${snap.orderNo || "-"}`;
    }
    const reasonSuffix = cancelReason ? ` Reason: ${cancelReason}` : "";
    const body = `${subject} (${snap.orderTypeLabel}) has been cancelled.${reasonSuffix}`;

    await dispatchEmployeeNotifications({
        owner,
        branchId: snap.branchId,
        roles: ["Cashier", "Head Chef"],
        employeeIds,
        excludeEmployeeIds: actorEmployeeId ? [actorEmployeeId] : [],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyStaffOnOrderCancelled",
        resolveRecipientPayload: ({ role }) => {
            const roleLower = String(role || "").toLowerCase();
            let screen = "OrderDetail";
            if (roleLower === "cashier" || roleLower === "pos operator" || roleLower === "delivery driver") screen = "OrderDetail_Cashier";
            else if (roleLower === "head chef") screen = "Kitchen";
            else if (roleLower === "chef") screen = "MyAssignments";
            return {
                title,
                body,
                type: cancelScope === "order" ? "ORDER" : "KOT",
                inAppUrl: snap.orderId ? `/${screen}/${snap.orderId}` : "/Order",
                data: {
                    type: "ORDER_CANCELLED",
                    cancelScope,
                    screen,
                    orderId: snap.orderId,
                    orderNo: snap.orderNo,
                    kotNo: cancelledKot?.kotNo != null ? String(cancelledKot.kotNo) : "",
                    orderType: snap.orderType,
                    tableNo: snap.tableNo,
                    branchId: snap.branchId,
                    tag: `staff_cancelled_${snap.orderId}_${cancelScope}_${cancelledKot?.kotNo || ""}`,
                },
            };
        },
    });
}

/**
 * Notify all Super Admins that an Owner has successfully subscribed to a new plan.
 *
 * @param {Object} adminDb - Mongoose connection to the Admin DB
 * @param {Object} details
 * @param {string} details.ownerName
 * @param {string} details.ownerEmail
 * @param {string} details.planName
 * @param {number|string} details.amount
 * @param {string} details.currencySymbol
 * @param {string} details.invoiceNumber
 */

function formatOrderItemLabel(item) {
    if (!item || !item.itemname) return "";
    const qty = Number(item.qty) || 1;
    return qty > 1 ? `${item.itemname} (x${qty})` : String(item.itemname);
}

function formatOrderItemsSummary(items = [], maxVisible = 5) {
    const formatted = (Array.isArray(items) ? items : [])
        .map(formatOrderItemLabel)
        .filter(Boolean);

    if (formatted.length === 0) return "";
    if (formatted.length <= maxVisible) return formatted.join(", ");
    return `${formatted.slice(0, maxVisible).join(", ")} +${formatted.length - maxVisible} more`;
}

function buildCustomerOrderRouteContext({ order, customerOrderId = null, subdomain = "" }) {
    const orderIdStr = order?._id ? String(order._id) : "";
    const customerOrderIdStr = customerOrderId ? String(customerOrderId) : "";
    const orderNoStr = order?.orderno != null ? String(order.orderno) : "";
    const orderNoLabel = orderNoStr ? `#${orderNoStr}` : "";
    const businessLabel = order?.businessname ? ` at ${order.businessname}` : "";
    const rawPath = customerOrderIdStr ? `/orderdetails/${customerOrderIdStr}` : "/orders";
    const { fullUrl, path } = buildCustomerWebsiteUrl(subdomain, rawPath);

    return {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    };
}

function formatOrderTotalForCustomer(order = {}) {
    return formatCurrencyAmount(order?.totalprice || 0, {
        currencysymbol: order?.currencysymbol || "$",
        currencyposition: normalizeCurrencyPosition(order?.currencyposition),
        decimal: order?.decimal,
        thousandseparator: order?.thousandseparator,
        decimalseparator: order?.decimalseparator,
    });
}

/**
 * Build customer notification title and body for cancelled order items without exposing KOT numbers.
 */
function buildItemCancellationMessage({
    itemsText,
    itemCount = 1,
    orderNoLabel = "",
    businessLabel = "",
    allKotsCancelled = false,
    reasonSuffix = "",
}) {
    const isPlural = itemCount > 1;
    const noun = isPlural ? "Items" : "Item";

    if (itemsText) {
        if (allKotsCancelled) {
            return {
                title: `${noun} & Order ${orderNoLabel} Cancelled`.trim(),
                body: `${itemsText} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "were" : "was"} cancelled, so your entire order is now cancelled.${reasonSuffix}`,
            };
        }
        return {
            title: `${noun} Cancelled - Order ${orderNoLabel}`.trim(),
            body: `${itemsText} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been cancelled.${reasonSuffix}`,
        };
    }

    if (allKotsCancelled) {
        return {
            title: `Order ${orderNoLabel} Cancelled`.trim(),
            body: `Your order ${orderNoLabel}${businessLabel} has been cancelled.${reasonSuffix}`,
        };
    }

    return {
        title: `Items Cancelled - Order ${orderNoLabel}`.trim(),
        body: `Items in your order ${orderNoLabel}${businessLabel} have been cancelled.${reasonSuffix}`,
    };
}

function buildCustomerCancellationPayload({
    order,
    customerOrderId = null,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    allKotsCancelled = false,
    cancelReason = "",
    subdomain = "",
}) {
    const normalizedScope = ["item", "kot", "order"].includes(cancelScope) ? cancelScope : "order";
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });
    const trimmedReason = String(cancelReason || order?.cancelreason || "").trim();
    const reasonSuffix = trimmedReason ? ` Reason: ${trimmedReason}` : "";

    let type = "order_cancelled";
    let title = `Order ${orderNoLabel} Cancelled`.trim();
    let body = `Your order ${orderNoLabel}${businessLabel} has been cancelled.${reasonSuffix}`;
    let resolvedItemName = cancelledItem?.itemname ? String(cancelledItem.itemname) : "";

    if (normalizedScope === "item") {
        type = "order_item_cancelled";
        const itemLabel = formatOrderItemLabel(cancelledItem) || "Order item";
        ({ title, body } = buildItemCancellationMessage({
            itemsText: itemLabel,
            itemCount: 1,
            orderNoLabel,
            businessLabel,
            allKotsCancelled,
            reasonSuffix,
        }));
    } else if (normalizedScope === "kot") {
        type = "kot_cancelled";
        const allKotItems = Array.isArray(cancelledKot?.kotItems) ? cancelledKot.kotItems : [];
        const matchedCancelledItems = cancelledKot?.cancelledat
            ? allKotItems.filter((item) => item.itemStatus === "Cancelled" && item.cancelledat === cancelledKot.cancelledat)
            : allKotItems.filter((item) => item.itemStatus === "Cancelled");
        const cancelledKotItems = matchedCancelledItems.length > 0
            ? matchedCancelledItems
            : allKotItems.filter((item) => item.itemStatus === "Cancelled");
        const itemsSummary = formatOrderItemsSummary(cancelledKotItems);
        if (!resolvedItemName && itemsSummary) {
            resolvedItemName = itemsSummary;
        }

        ({ title, body } = buildItemCancellationMessage({
            itemsText: itemsSummary,
            itemCount: cancelledKotItems.length,
            orderNoLabel,
            businessLabel,
            allKotsCancelled,
            reasonSuffix,
        }));
    }

    const kotNoStr = cancelledKot?.kotNo != null ? String(cancelledKot.kotNo) : "";
    const itemIdStr = cancelledItem?._id ? String(cancelledItem._id) : "";

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type,
            cancelScope: normalizedScope,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            itemId: itemIdStr,
            itemName: resolvedItemName,
            cancelReason: trimmedReason,
            orderCancelled: allKotsCancelled || normalizedScope === "order" ? "true" : "false",
            path,
            url: fullUrl,
            tag: `customer_cancel_${normalizedScope}_${orderIdStr || orderNoStr}_${kotNoStr}_${itemIdStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an order is completed.
 */
function buildCustomerCompletionPayload({
    order,
    customerOrderId = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    return {
        title: `Order ${orderNoLabel} Completed`.trim(),
        body: `Your order ${orderNoLabel}${businessLabel} has been completed. Thank you for ordering with us!`,
        url: fullUrl,
        data: {
            type: "order_completed",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: "Completed",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            path,
            url: fullUrl,
            tag: `customer_order_completed_${orderIdStr || orderNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when a delivery driver is assigned to an order.
 */
function buildCustomerDriverAssignedPayload({
    order,
    customerOrderId = null,
    driverName = "",
    driverId = null,
    isReassigned = false,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });
    const cleanDriverName = String(driverName || order?.assignedDriverName || "").trim();
    const driverSubject = cleanDriverName || "A delivery driver";
    const resolvedDriverId = driverId != null
        ? String(driverId)
        : (order?.assignedDriverId != null ? String(order.assignedDriverId) : "");

    const title = isReassigned
        ? `Delivery Driver Updated - Order ${orderNoLabel}`.trim()
        : `Delivery Driver Assigned - Order ${orderNoLabel}`.trim();
    const body = isReassigned
        ? `${driverSubject} is now assigned to deliver your order ${orderNoLabel}${businessLabel}.`
        : `${driverSubject} has been assigned to deliver your order ${orderNoLabel}${businessLabel}.`;

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type: "order_driver_assigned",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: "Driver Assigned",
            orderType: order?.ordertype ? String(order.ordertype) : "Delivery",
            driverId: resolvedDriverId,
            driverName: cleanDriverName || "Delivery Driver",
            isReassigned: isReassigned ? "true" : "false",
            path,
            url: fullUrl,
            tag: `customer_driver_assigned_${orderIdStr || orderNoStr}_${resolvedDriverId}_${isReassigned ? "reassign" : "assign"}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when a KOT reaches Ready to Serve or Completed on the KOT page.
 */
function buildCustomerKotStatusPayload({
    order,
    customerOrderId = null,
    kot = null,
    kotStatus = "",
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanStatus = String(kotStatus || kot?.kotStatus || "").trim();
    const isCompleted = cleanStatus.toLowerCase() === "completed";
    const kotNoStr = kot?.kotNo != null ? String(kot.kotNo) : "";
    const allKotItems = Array.isArray(kot?.kotItems) ? kot.kotItems : [];
    const activeKotItems = allKotItems.filter(
        (item) => String(item?.itemStatus || "").toLowerCase() !== "cancelled" && !item?.cancelledat
    );
    const itemsSummary = formatOrderItemsSummary(activeKotItems);
    const isPlural = activeKotItems.length > 1;

    const type = isCompleted ? "kot_completed" : "kot_ready_to_serve";
    const title = isCompleted
        ? `Items Completed - Order ${orderNoLabel}`.trim()
        : `Ready to Serve - Order ${orderNoLabel}`.trim();

    let body;
    if (isCompleted) {
        body = itemsSummary
            ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been completed.`
            : `Items in your order ${orderNoLabel}${businessLabel} have been completed.`;
    } else {
        body = itemsSummary
            ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "are" : "is"} ready to serve.`
            : `Your order ${orderNoLabel}${businessLabel} is ready to serve.`;
    }

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            kotStatus: cleanStatus || (isCompleted ? "Completed" : "Ready to Serve"),
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            itemName: itemsSummary,
            path,
            url: fullUrl,
            tag: `customer_${type}_${orderIdStr || orderNoStr}_${kotNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an Owner Panel POS order is created for a Customer.
 */
function buildCustomerPosOrderPayload({
    order,
    customerOrderId = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const orderType = order?.ordertype ? String(order.ordertype).trim() : "";
    const tableNos = (Array.isArray(order?.areatabledetails) ? order.areatabledetails : [])
        .flatMap((area) => (Array.isArray(area?.tables) ? area.tables : []))
        .map((t) => t?.tableno)
        .filter(Boolean)
        .join(", ");
    const orderTypeLabel = orderType === "Dine-in" && tableNos
        ? `${orderType} (Table ${tableNos})`
        : orderType;

    const firstKotItems = Array.isArray(order?.kotDetails?.[0]?.kotItems)
        ? order.kotDetails[0].kotItems
        : [];
    const itemCount = firstKotItems.reduce((sum, item) => sum + (Number(item?.qty) || 1), 0);
    const itemSummary = itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "";
    const formattedTotal = formatOrderTotalForCustomer(order);
    const summaryDetails = [itemSummary, formattedTotal].filter(Boolean).join(" • ");
    const orderTypePrefix = orderTypeLabel ? `${orderTypeLabel} ` : "";

    return {
        title: `Order ${orderNoLabel} Created`.trim(),
        body: `Your ${orderTypePrefix}order ${orderNoLabel}${businessLabel}${summaryDetails ? ` (${summaryDetails})` : ""} has been created.`,
        url: fullUrl,
        data: {
            type: "pos_order_created",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "Pending",
            orderType,
            tableNo: tableNos,
            paymentMethod: order?.paymentmethod ? String(order.paymentmethod) : "",
            paymentStatus: order?.paymentstatus ? String(order.paymentstatus) : "",
            totalPrice: order?.totalprice != null ? String(order.totalprice) : "0",
            formattedTotal,
            itemCount: String(itemCount),
            path,
            url: fullUrl,
            tag: `customer_pos_order_${orderIdStr || orderNoStr}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when an order's payment status is updated in the Owner Panel.
 */
function buildCustomerPaymentStatusPayload({
    order,
    customerOrderId = null,
    previousPaymentStatus = "",
    paymentStatus = "",
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanPaymentStatus = String(paymentStatus || order?.paymentstatus || "").trim() || "Updated";
    const formattedTotal = formatOrderTotalForCustomer(order);
    const isPaid = cleanPaymentStatus.toLowerCase() === "paid";

    const title = isPaid
        ? `Payment Received - Order ${orderNoLabel}`.trim()
        : `Payment Status Updated - Order ${orderNoLabel}`.trim();
    const body = isPaid
        ? `Your payment${formattedTotal ? ` of ${formattedTotal}` : ""} for order ${orderNoLabel}${businessLabel} has been marked as Paid.`
        : `Payment status for your order ${orderNoLabel}${businessLabel} has been updated to ${cleanPaymentStatus}.`;

    return {
        title,
        body,
        url: fullUrl,
        data: {
            type: "order_payment_updated",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            previousPaymentStatus: String(previousPaymentStatus || ""),
            paymentStatus: cleanPaymentStatus,
            paymentMethod: order?.paymentmethod ? String(order.paymentmethod) : "",
            formattedTotal,
            path,
            url: fullUrl,
            tag: `customer_payment_status_${orderIdStr || orderNoStr}_${cleanPaymentStatus.toLowerCase()}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when additional items are added to an existing order.
 */
function buildCustomerOrderItemsAddedPayload({
    order,
    customerOrderId = null,
    addedItems = [],
    kotNo = null,
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const safeAddedItems = Array.isArray(addedItems) ? addedItems : [];
    const itemsSummary = formatOrderItemsSummary(safeAddedItems);
    const totalAddedQty = safeAddedItems.reduce((sum, item) => sum + (Number(item?.qty || item?.quantity) || 1), 0);
    const formattedTotal = formatOrderTotalForCustomer(order);
    const kotNoStr = kotNo != null ? String(kotNo) : "";
    const subject = itemsSummary
        ? `${itemsSummary}`
        : `${totalAddedQty || "New"} item${totalAddedQty === 1 ? "" : "s"}`;

    return {
        title: `Items Added - Order ${orderNoLabel}`.trim(),
        body: `${subject} added to your order ${orderNoLabel}${businessLabel}.${formattedTotal ? ` Updated total: ${formattedTotal}.` : ""}`,
        url: fullUrl,
        data: {
            type: "order_items_added",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            kotNo: kotNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            addedItemCount: String(totalAddedQty),
            itemName: itemsSummary,
            formattedTotal,
            path,
            url: fullUrl,
            tag: `customer_order_items_added_${orderIdStr || orderNoStr}_${kotNoStr || Date.now()}`,
        },
    };
}

/**
 * Build title, body, and metadata payload when KOT item(s) in an order are marked Completed.
 */
function buildCustomerOrderItemsCompletedPayload({
    order,
    customerOrderId = null,
    completedItems = [],
    subdomain = "",
}) {
    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const safeItems = Array.isArray(completedItems) ? completedItems : [];
    const itemsSummary = formatOrderItemsSummary(safeItems);
    const isPlural = safeItems.length > 1;
    const body = itemsSummary
        ? `${itemsSummary} in your order ${orderNoLabel}${businessLabel} ${isPlural ? "have" : "has"} been completed.`
        : `Item in your order ${orderNoLabel}${businessLabel} has been completed.`;

    return {
        title: `${isPlural ? "Items Completed" : "Item Completed"} - Order ${orderNoLabel}`.trim(),
        body,
        url: fullUrl,
        data: {
            type: "order_items_completed",
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: order?.orderstatus ? String(order.orderstatus) : "",
            orderType: order?.ordertype ? String(order.ordertype) : "",
            itemName: itemsSummary,
            path,
            url: fullUrl,
            tag: `customer_order_items_completed_${orderIdStr || orderNoStr}_${safeItems.map((i) => i?._id || i?.itemname || "").join("_")}`,
        },
    };
}

const CUSTOMER_DELIVERY_STATUS_CONFIG = {
    "On the Way": {
        type: "order_on_the_way",
        titleSuffix: "On the Way",
        buildBody: ({ driverName, orderDisplay, businessLabel }) => {
            const driverSubject = driverName ? `Driver ${driverName}` : "Your delivery driver";
            return `${driverSubject} is on the way with your order${orderDisplay}${businessLabel}.`;
        },
    },
    "Delivered": {
        type: "order_delivered",
        titleSuffix: "Delivered",
        buildBody: ({ driverName, orderDisplay, businessLabel }) => {
            const deliveredBy = driverName ? ` by ${driverName}` : "";
            return `Your order${orderDisplay}${businessLabel} has been delivered${deliveredBy}. Enjoy your meal!`;
        },
    },
};

/**
 * Build customer notification payload for Delivery Driver status updates ("On the Way", "Delivered").
 */
function buildCustomerDeliveryStatusPayload({
    order,
    customerOrderId = null,
    orderStatus = "",
    driverName = "",
    subdomain = "",
}) {
    const normalizedStatus = String(orderStatus || order?.orderstatus || "").trim();
    const statusConfig = CUSTOMER_DELIVERY_STATUS_CONFIG[normalizedStatus];
    if (!statusConfig) {
        return null;
    }

    const {
        orderIdStr,
        customerOrderIdStr,
        orderNoStr,
        orderNoLabel,
        businessLabel,
        fullUrl,
        path,
    } = buildCustomerOrderRouteContext({ order, customerOrderId, subdomain });

    const cleanDriverName = String(driverName || order?.assigneddrivername || "").trim();
    const orderDisplay = orderNoLabel ? ` ${orderNoLabel}` : "";

    return {
        title: ["Order", orderNoLabel, statusConfig.titleSuffix].filter(Boolean).join(" "),
        body: statusConfig.buildBody({ driverName: cleanDriverName, orderDisplay, businessLabel }),
        url: fullUrl,
        data: {
            type: statusConfig.type,
            orderId: orderIdStr,
            customerOrderId: customerOrderIdStr,
            orderNo: orderNoStr,
            orderStatus: normalizedStatus,
            orderType: order?.ordertype ? String(order.ordertype) : "",
            driverName: cleanDriverName,
            path,
            url: fullUrl,
            tag: `customer_${statusConfig.type}_${orderIdStr || orderNoStr}`,
        },
    };
}


async function dispatchCustomerOrderNotification({
    order,
    customer = null,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
    buildPayload,
    logLabel = "dispatchCustomerOrderNotification",
} = {}) {
    return dispatchCustomerNotification({
        sourceDoc: order || customerOrder,
        customer,
        owner,
        ownerDbConnection,
        customerDb,
        defaultUrl: "/orders",
        logLabel,
        resolveEntityId: async ({ resolvedCustomerDb, targetCustomerId }) => {
            if (customerOrder?._id) return String(customerOrder._id);
            if (order?.orderno == null) return null;
            const CustomerOrderModel = resolvedCustomerDb.models?.CustomerOrder
                || resolvedCustomerDb.model("CustomerOrder", CustomerOrderSchema);
            const matchedOrder = await CustomerOrderModel.findOne({
                ownerid: order.ownerid,
                branchid: order.branchid,
                orderno: Number(order.orderno),
                customerid: targetCustomerId,
            }).select("_id").lean();
            return matchedOrder?._id ? String(matchedOrder._id) : null;
        },
        buildPayload: ({ entityId, subdomain }) => buildPayload({ customerOrderId: entityId, subdomain }),
    });
}

/**
 * Send a Web Push and in-app notification to a Customer when
 * an order item, KOT, or entire order is cancelled.
 */
async function notifyCustomerOnOrderCancellation({
    order,
    customerOrder = null,
    cancelScope = "order",
    cancelledKot = null,
    cancelledItem = null,
    allKotsCancelled = false,
    cancelReason = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    notifyCustomerOnWhatsAppOrderCancelled({
        order,
        customerOrder,
        cancelScope,
        cancelledKot,
        cancelledItem,
        allKotsCancelled,
        cancelReason,
        owner,
        ownerDbConnection,
        customerDb,
    }).catch((waErr) => {
        console.error("[WhatsApp] Error notifying customer on order cancellation:", waErr.message || waErr);
    });

    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderCancellation",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerCancellationPayload({
            order,
            customerOrderId,
            cancelScope,
            cancelledKot,
            cancelledItem,
            allKotsCancelled,
            cancelReason,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, cancelScope };
}

/**
 * Send a push and in-app notification to a Customer when an order is completed in the Owner Panel.
 */
async function notifyCustomerOnOrderCompletion({
    order,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    notifyCustomerOnWhatsAppOrderCompleted({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
    }).catch((waErr) => {
        console.error("[WhatsApp] Error notifying customer on order completion:", waErr.message || waErr);
    });

    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderCompletion",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerCompletionPayload({
            order,
            customerOrderId,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: "Completed" };
}

/**
 * Send a push and in-app notification to a Customer when a delivery driver is assigned in the Owner Panel.
 */
async function notifyCustomerOnDriverAssigned({
    order,
    customerOrder = null,
    driverName = "",
    driverId = null,
    isReassigned = false,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnDriverAssigned",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerDriverAssignedPayload({
            order,
            customerOrderId,
            driverName,
            driverId,
            isReassigned,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: "Driver Assigned", driverId, driverName };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * a KOT reaches Ready to Serve or Completed on the Owner Panel KOT page.
 */
async function notifyCustomerOnKotStatusUpdate({
    order,
    customerOrder = null,
    kot = null,
    kotStatus = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const cleanStatus = String(kotStatus || kot?.kotStatus || "").trim();
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnKotStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerKotStatusPayload({
            order,
            customerOrderId,
            kot,
            kotStatus: cleanStatus,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, kotStatus: cleanStatus, kotNo: kot?.kotNo ?? null };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * a POS order is created for them in the Owner Panel.
 */
async function notifyCustomerOnPosOrderCreated({
    order,
    customer = null,
    customerOrder = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnPosOrderCreated",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerPosOrderPayload({
            order,
            customerOrderId,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, orderStatus: order?.orderstatus || "Pending" };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * their order's payment status is updated in the Owner Panel.
 */
async function notifyCustomerOnPaymentStatusUpdate({
    order,
    customerOrder = null,
    previousPaymentStatus = "",
    paymentStatus = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const cleanPaymentStatus = String(paymentStatus || order?.paymentstatus || "").trim();
    const result = await dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnPaymentStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerPaymentStatusPayload({
            order,
            customerOrderId,
            previousPaymentStatus,
            paymentStatus: cleanPaymentStatus,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, paymentStatus: cleanPaymentStatus };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * additional items are added to their existing order.
 */
async function notifyCustomerOnOrderItemsAdded({
    order,
    customer = null,
    customerOrder = null,
    addedItems = [],
    kotNo = null,
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderItemsAdded",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerOrderItemsAddedPayload({
            order,
            customerOrderId,
            addedItems,
            kotNo,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, kotNo };
}

/**
 * Send a Web Push, mobile push, and in-app notification to a Customer when
 * individual KOT items in their order are marked Completed.
 */
async function notifyCustomerOnOrderItemsCompleted({
    order,
    customer = null,
    customerOrder = null,
    completedItems = [],
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const result = await dispatchCustomerOrderNotification({
        order,
        customer,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnOrderItemsCompleted",
        buildPayload: ({ customerOrderId, subdomain }) => buildCustomerOrderItemsCompletedPayload({
            order,
            customerOrderId,
            completedItems,
            subdomain,
        }),
    });

    if (result?.skipped) return result;
    return { ...result, itemCount: Array.isArray(completedItems) ? completedItems.length : 0 };
}

/**
 * Notify customer across In-App, Website FCM, and Customer App Expo push
 * when Delivery Driver updates order status to "On the Way" or "Delivered".
 */
async function notifyCustomerOnDeliveryStatusUpdate({
    order,
    customerOrder = null,
    orderStatus = "",
    driverName = "",
    owner = null,
    ownerDbConnection = null,
    customerDb = null,
} = {}) {
    const normalizedStatus = String(orderStatus || order?.orderstatus || "").trim();
    if (!CUSTOMER_DELIVERY_STATUS_CONFIG[normalizedStatus]) {
        return { skipped: true, reason: "unsupported_delivery_status" };
    }

    if (normalizedStatus === "Delivered") {
        notifyCustomerOnWhatsAppOrderDelivered({
            order,
            customerOrder,
            driverName,
            owner,
            ownerDbConnection,
            customerDb,
        }).catch((waErr) => {
            console.error("[WhatsApp] Error notifying customer on order delivery:", waErr.message || waErr);
        });
    }

    return dispatchCustomerOrderNotification({
        order,
        customerOrder,
        owner,
        ownerDbConnection,
        customerDb,
        logLabel: "notifyCustomerOnDeliveryStatusUpdate",
        buildPayload: ({ customerOrderId, subdomain }) =>
            buildCustomerDeliveryStatusPayload({
                order,
                customerOrderId,
                orderStatus: normalizedStatus,
                driverName,
                subdomain,
            }),
    });
}

/**
 * Notify a Customer (Customer App & Customer Website) when a Host or Owner updates
 * their table reservation status to Confirmed, Rejected, No Show, or Seated.
 */

async function notifyWaitersOnTableCall({
    owner,
    branchId,
    tableNo,
    areaName = "",
    tableId = "",
    reason = "General Assistance",
    customerName = "",
    customerPhone = "",
    requestId = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || branchId == null || branchId === "") return;

    const tableLabel = tableNo ? `Table ${tableNo}` : "Table";
    const areaLabel = areaName ? ` (${areaName})` : "";
    const reasonLabel = reason ? `: ${reason}` : "";
    const title = `🔔 ${tableLabel}${areaLabel} - Waiter Requested`;
    const body = `${tableLabel} is requesting assistance${reasonLabel}. Tap to view.`;

    return await dispatchEmployeeNotifications({
        owner,
        branchId,
        roles: ["Waiter"],
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        title,
        body,
        type: "WAITER_CALL",
        inAppUrl: "/Waiter",
        data: {
            type: "WAITER_CALL",
            tableNo: String(tableNo || ""),
            areaName: String(areaName || ""),
            tableId: String(tableId || ""),
            branchId: String(branchId),
            reason: String(reason || "General Assistance"),
            customerName: String(customerName || ""),
            customerPhone: String(customerPhone || ""),
            requestId: String(requestId || ""),
            createdAt: new Date().toISOString(),
        },
        logLabel: "notifyWaitersOnTableCall",
    });
}

/**
 * Dispatches in-app notification + FCM push to a customer for membership lifecycle events.
 */

/**
 * Notify Owner Panel (in-app + Web Push) when nightly AI Engine flags critical anomalies or reorder shortages.
 */
async function notifyOwnerOnAiAnomalyDigest({
    owner = null,
    ownerId = null,
    adminDb = null,
    alertCount = 0,
    criticalCount = 0,
    reorderCount = 0,
    topHeadline = "",
} = {}) {
    if (!alertCount) return { skipped: true, reason: "no_alerts" };
    let resolvedOwner = owner;
    if (!resolvedOwner && ownerId != null && adminDb) {
        try {
            resolvedOwner = await Owner(adminDb).findOne({ ownerid: Number(ownerId) });
        } catch {
            resolvedOwner = null;
        }
    }
    if (!resolvedOwner) return { skipped: true, reason: "owner_not_found" };

    const ownerWorkspaceUrl = buildOwnerWorkspaceUrl(resolvedOwner);
    const title = criticalCount > 0
        ? `AI Morning Alert: ${criticalCount} Critical Issue(s) Need Review`
        : `AI Daily Digest: ${alertCount} Operational Insight(s)`;
    const body = topHeadline
        ? `${topHeadline}${reorderCount > 0 ? ` (${reorderCount} stock reorder suggestion(s))` : ""}`
        : `Review ${alertCount} AI operational insight(s) across your branches.`;

    await dispatchOwnerNotification({
        owner: resolvedOwner,
        title,
        body,
        type: "AI_INSIGHT",
        inAppUrl: "/AI/Insights",
        pushUrl: `${ownerWorkspaceUrl}/AI/Insights`,
        icon: DEFAULT_NOTIFICATION_ICON,
        data: {
            type: "OWNER_AI_DAILY_DIGEST",
            alertCount: String(alertCount),
            criticalCount: String(criticalCount),
            reorderCount: String(reorderCount),
            subdomain: resolvedOwner.subdomain || "",
            tag: `owner_ai_digest_${resolvedOwner.ownerid}_${new Date().toISOString().slice(0, 10)}`,
        },
        adminDb,
    });
    return { skipped: false };
}

module.exports = {
    notifyOwnerOnNewOrder,
    notifyOwnerOnAiAnomalyDigest,
    notifyBranchStaffOnNewOrder,
    notifyStaffOnOrderItemsAdded,
    notifyChefOnKotAssignment,
    notifyBranchStaffOnOpenKot,
    notifyHeadChefOnItemReady,
    notifyStaffOnKotReady,
    notifyDriverOnOrderAssigned,
    notifyCashiersOnDeliveryStatusUpdate,
    notifyCashiersOnOrderCompleted,
    notifyOwnerOnInventoryStockAlert,
    notifyOwnerOnStockCountEvent,
    notifyStaffOnOrderCancelled,
    notifyCustomerOnOrderCancellation,
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnDriverAssigned,
    notifyCustomerOnKotStatusUpdate,
    notifyCustomerOnPosOrderCreated,
    notifyCustomerOnPaymentStatusUpdate,
    notifyCustomerOnOrderItemsAdded,
    notifyCustomerOnOrderItemsCompleted,
    notifyCustomerOnDeliveryStatusUpdate,
    notifyWaitersOnTableCall,
};
