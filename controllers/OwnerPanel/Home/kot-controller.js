const Order = require("../../../models/Owner/Home/Order-model");
const Owner = require("../../../models/UserType/owner-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const FiscalYear = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const {
    notifyCustomerOnOrderCompletion,
    notifyCustomerOnKotStatusUpdate,
    notifyStaffOnKotReady,
} = require("../../../utils/fcmNotificationService");
const moment = require('moment-timezone');
const jwt = require('jsonwebtoken');
const DealsBundles = require("../../../models/Owner/Menu/dealsbundles-model");
const KotStationSchema = require("../../../models/Owner/Main/kotstation-model");
const { evaluateAutoTierMembershipsForOrder } = require("../../../utils/membershipHelpers");

const enrichKotItemsWithDeals = async (kots, ownerDbConnection) => {
    try {
        if (!Array.isArray(kots) || kots.length === 0 || !ownerDbConnection) return kots;
        const dealIds = new Set();
        kots.forEach(kot => {
            (kot.kotItems || []).forEach(item => {
                if (item.isDeal && item.dealsbundlesid) {
                    dealIds.add(Number(item.dealsbundlesid));
                }
            });
        });

        if (dealIds.size === 0) return kots;

        const DealsBundlesModel = ownerDbConnection.models.DealsBundles || ownerDbConnection.model("DealsBundles", DealsBundles);
        const deals = await DealsBundlesModel.find({ dealsbundlesid: { $in: Array.from(dealIds) } }).lean();
        const dealMap = new Map();
        deals.forEach(d => dealMap.set(Number(d.dealsbundlesid), d));

        kots.forEach(kot => {
            if (!Array.isArray(kot.kotItems)) return;
            kot.kotItems = kot.kotItems.map(item => {
                if (!item.isDeal || !item.dealsbundlesid) return item;
                const deal = dealMap.get(Number(item.dealsbundlesid));
                if (!deal) return item;

                if (!item.bundletype && deal.bundletype) {
                    item.bundletype = deal.bundletype;
                }

                const dealItemMap = new Map();
                (deal.items || []).forEach(di => dealItemMap.set(Number(di.itemid), di));

                const currentBundleItems = Array.isArray(item.bundleItems) && item.bundleItems.length > 0
                    ? item.bundleItems
                    : (deal.items || []);

                item.bundleItems = currentBundleItems.map(bi => {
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

                return item;
            });
        });
        return kots;
    } catch (err) {
        console.error("Error enriching KOT items with deals:", err);
        return kots;
    }
};

const getkotdetails = async (req, res) => {
    const { ownerId, branchId } = req.params;
    const { kotStatus } = req.query;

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

        let numericBranchId = parseInt(branchId);
        if (typeof branchId === "string" && /^[0-9a-fA-F]{24}$/.test(branchId)) {
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const branchDoc = await BranchModel.findOne({ _id: branchId });
            if (branchDoc && branchDoc.branchid !== undefined) {
                numericBranchId = branchDoc.branchid;
            }
        }

        const orders = await OrderModel.find({
            ownerid: owner.ownerid,
            branchid: numericBranchId
        });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);
        const stations = await KotStationModel.find({
            ownerid: owner.ownerid,
            branchid: numericBranchId,
            status: true,
        }).sort({ stationid: 1 }).lean();

        const inputStationId = req.params.stationId || req.query.stationId;
        let targetStation = null;
        if (inputStationId) {
            const rawId = String(inputStationId).trim();
            targetStation = stations.find(
                (s) => String(s._id) === rawId || String(s.stationid) === rawId
            );
        }
        const requestedStationId = targetStation
            ? targetStation.stationid
            : (inputStationId && !isNaN(inputStationId) ? Number(inputStationId) : null);

        let filteredKotDetails = [];
        orders.forEach(order => {
            order.kotDetails.forEach(kot => {
                const formattedKotGeneratedAt = moment.tz(kot.kotGeneratedAt, timeZone).format(`${dateFormat} ${timeFormat}`);

                if (requestedStationId && Number(kot.kotStationId) !== requestedStationId) {
                    return;
                }

                if (kotStatus) {
                    if (kot.kotStatus === kotStatus) {
                        filteredKotDetails.push({
                            orderId: order._id,
                            orderNo: order.orderno,
                            customername: order.customername,
                            employeename: order.employeename,
                            branchname: order.branchname,
                            areatabledetails: order.areatabledetails || [],
                            ordertype: order.ordertype,
                            kotGeneratedAtFormatted: formattedKotGeneratedAt,
                            ...kot.toObject()
                        });
                    }
                } else {
                    if (kot.kotStatus !== 'Completed' && kot.kotStatus !== 'Cancelled' && order.orderstatus !== 'Cancelled') {
                        filteredKotDetails.push({
                            orderId: order._id,
                            orderNo: order.orderno,
                            customername: order.customername,
                            employeename: order.employeename,
                            branchname: order.branchname,
                            areatabledetails: order.areatabledetails || [],
                            ordertype: order.ordertype,
                            kotGeneratedAtFormatted: formattedKotGeneratedAt,
                            ...kot.toObject()
                        });
                    }
                }
            });
        });
        await enrichKotItemsWithDeals(filteredKotDetails, ownerDbConnection);
        return res.status(200).json({ kotDetails: filteredKotDetails, stations: stations || [] });
    } catch (error) {
        console.log("Error fetching KOT details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getAllKotDetails = async (req, res) => {
    const { ownerId, branchId } = req.params;

    try {
        const adminDb = req.db || req.app.locals.mainDB;
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const activeFiscalYear = await FiscalYearModel.findOne({ ownerid: owner.ownerid, status: "Active" });
        if (!activeFiscalYear) return res.status(404).json({ message: "No active fiscal year found" });

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat;
        const timeFormat = generalSettings?.timeFormat;
        const timeZone = generalSettings?.timeZone;

        let numericBranchId = parseInt(branchId);
        let branchDoc = null;
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        if (typeof branchId === "string" && /^[0-9a-fA-F]{24}$/.test(branchId)) {
            branchDoc = await BranchModel.findOne({ _id: branchId });
            if (branchDoc && branchDoc.branchid !== undefined) {
                numericBranchId = branchDoc.branchid;
            }
        } else if (!isNaN(branchId)) {
            branchDoc = await BranchModel.findOne({ branchid: Number(branchId) });
        }

        if (!branchDoc) return res.status(404).json({ message: "Branch not found" });
        if (branchDoc.status !== true && branchDoc.status !== "true") {
            return res.status(403).json({
                message: "Branch is inactive",
                branchInactive: true,
                branchname: branchDoc.branchname || ""
            });
        }

        const orders = await OrderModel.find({
            ownerid: owner.ownerid,
            branchid: numericBranchId,
            fiscalyearid: activeFiscalYear.fiscalyearid,
            orderstatus: { $nin: ['Completed', 'Cancelled'] }
        });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);
        const stations = await KotStationModel.find({
            ownerid: owner.ownerid,
            branchid: numericBranchId,
            status: true,
        }).sort({ stationid: 1 }).lean();

        const inputStationId = req.params.stationId || req.query.stationId;
        if (!inputStationId) {
            return res.status(400).json({ message: "Station ID is required" });
        }

        const rawId = String(inputStationId).trim();
        const targetStation = stations.find(
            (s) => String(s._id) === rawId || String(s.stationid) === rawId
        );
        if (!targetStation) {
            return res.status(404).json({ message: "Station not found or inactive" });
        }

        const requestedStationId = targetStation.stationid;

        const allKotDetails = [];
        orders.forEach(order => {
            order.kotDetails.forEach(kot => {
                if (kot.kotStatus !== 'Completed' && kot.kotStatus !== 'Cancelled' && order.orderstatus !== 'Cancelled') {
                    if (requestedStationId && Number(kot.kotStationId) !== requestedStationId) {
                        return;
                    }
                    const formattedKotGeneratedAt = moment.tz(kot.kotGeneratedAt, timeZone).format(`${dateFormat} ${timeFormat}`);
                    allKotDetails.push({
                        orderId: order._id,
                        orderNo: order.orderno,
                        customername: order.customername,
                        employeename: order.employeename,
                        branchname: order.branchname,
                        areatabledetails: order.areatabledetails || [],
                        ordertype: order.ordertype,
                        kotGeneratedAtFormatted: formattedKotGeneratedAt,
                        ...kot.toObject()
                    });
                }
            });
        });

        await enrichKotItemsWithDeals(allKotDetails, ownerDbConnection);

        return res.status(200).json({
            fiscalyearid: activeFiscalYear.fiscalyearid,
            fiscalyear: activeFiscalYear.fiscalyear,
            branchname: branchDoc.branchname || "",
            branchName: branchDoc.branchname || "",
            branchid: numericBranchId,
            stations: [targetStation],
            station: targetStation,
            kotDetails: allKotDetails
        });
    } catch (error) {
        console.log("Error fetching all KOT details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const STATUS_ORDER = ["Open", "Confirmed", "Running", "Ready to Serve", "Completed"];

const bumpKotStatus = async (req, res) => {
    const { ownerId, branchId } = req.params;
    const { orderId, orderNo, kotNo, targetStatus, direction } = req.body;

    try {
        if (!orderId && !orderNo) {
            return res.status(400).json({ message: "Either orderId or orderNo is required." });
        }
        if (kotNo === undefined || kotNo === null) {
            return res.status(400).json({ message: "kotNo is required." });
        }

        const adminDb = req.db || req.app.locals.mainDB;
        const isObjectId = typeof ownerId === "string" && /^[0-9a-fA-F]{24}$/.test(ownerId);
        const ownerQuery = isObjectId ? { _id: ownerId } : { ownerid: Number(ownerId) };
        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);

        const query = { ownerid: owner.ownerid };
        if (orderId) query._id = orderId;
        else if (orderNo) query.orderno = orderNo;

        let numericBranchId = parseInt(branchId);
        if (typeof branchId === "string" && /^[0-9a-fA-F]{24}$/.test(branchId)) {
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const branchDoc = await BranchModel.findOne({ _id: branchId });
            if (branchDoc && branchDoc.branchid !== undefined) {
                numericBranchId = branchDoc.branchid;
            }
        }
        if (!isNaN(numericBranchId)) {
            query.branchid = numericBranchId;
        }

        const order = await OrderModel.findOne(query);
        if (!order) return res.status(404).json({ message: "Order not found." });

        const kotToUpdate = order.kotDetails.find(kot => Number(kot.kotNo) === Number(kotNo));
        if (!kotToUpdate) return res.status(404).json({ message: `KOT #${kotNo} not found in order.` });

        const currentStatus = kotToUpdate.kotStatus || "Open";
        if (String(currentStatus).toLowerCase() === "cancelled") {
            return res.status(400).json({ message: `KOT #${kotNo} is cancelled and cannot be updated.` });
        }
        const currentIndex = STATUS_ORDER.indexOf(currentStatus);

        let nextStatus = targetStatus;
        if (!nextStatus) {
            if (direction === "prev" || direction === "undo" || direction === "recall") {
                if (currentIndex <= 0) {
                    return res.status(400).json({ message: `Cannot revert KOT #${kotNo} from status ${currentStatus}.` });
                }
                nextStatus = STATUS_ORDER[currentIndex - 1];
            } else {
                if (currentIndex < 0 || currentIndex >= STATUS_ORDER.length - 1) {
                    return res.status(400).json({ message: `KOT #${kotNo} is already at final status (${currentStatus}).` });
                }
                nextStatus = STATUS_ORDER[currentIndex + 1];
            }
        }

        if (!STATUS_ORDER.includes(nextStatus)) {
            return res.status(400).json({ message: `Invalid status: ${nextStatus}. Allowed: ${STATUS_ORDER.join(", ")}` });
        }

        const isMovingForward = currentStatus !== nextStatus
            && STATUS_ORDER.indexOf(nextStatus) > currentIndex;

        const now = new Date().toISOString();
        kotToUpdate.kotStatus = nextStatus;
        if (!kotToUpdate.kotstatusLogs) kotToUpdate.kotstatusLogs = [];
        kotToUpdate.kotstatusLogs.push({
            newkotStatus: nextStatus,
            updatedAt: now,
        });

        if (nextStatus === "Completed") {
            kotToUpdate.kotItems.forEach(item => {
                const isItemCancelled = String(item.itemStatus || "").toLowerCase() === "cancelled" || Boolean(item.cancelledat);
                if (!isItemCancelled) {
                    item.itemStatus = "Completed";
                    if (!item.itemstatusLogs) item.itemstatusLogs = [];
                    item.itemstatusLogs.push({ newitemStatus: "Completed", updatedAt: now });
                }
            });
        }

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
        } else if (req.body?.employeeName || req.body?.actorName) {
            actor = req.body.employeeName || req.body.actorName;
        }

        const previousOrderStatus = order.orderstatus;
        let orderStatusChanged = false;
        let newOrderStatus = null;

        if ((nextStatus === "Confirmed" || nextStatus === "Running") && order.orderstatus === "Pending") {
            order.orderstatus = "Preparing";
            if (!order.statusLogs) order.statusLogs = [];
            order.statusLogs.push({ newStatus: "Preparing", updatedByEmployeeName: actor, updatedAt: now });
            orderStatusChanged = true;
            newOrderStatus = "Preparing";
        }

        const activeKots = order.kotDetails.filter(k => String(k.kotStatus).toLowerCase() !== "cancelled");
        const allKotsCompleted = activeKots.length > 0 && activeKots.every(k => k.kotStatus === "Completed");
        if (allKotsCompleted && (order.ordertype === "Takeaway" || order.ordertype === "Pickup")) {
            order.orderstatus = "Completed";
            if (!order.statusLogs) order.statusLogs = [];
            order.statusLogs.push({ newStatus: "Completed", updatedByEmployeeName: actor, updatedAt: now });
            orderStatusChanged = true;
            newOrderStatus = "Completed";
        } else if (!allKotsCompleted && order.orderstatus === "Completed") {
            order.orderstatus = "Preparing";
            if (!order.statusLogs) order.statusLogs = [];
            order.statusLogs.push({ newStatus: "Preparing", updatedByEmployeeName: actor, updatedAt: now });
            orderStatusChanged = true;
            newOrderStatus = "Preparing";
        }

        order.updatedAt = now;
        await order.save();

        if (isMovingForward && (nextStatus === "Ready to Serve" || nextStatus === "Completed")) {
            notifyStaffOnKotReady({
                owner,
                order,
                kotNo: kotToUpdate.kotNo,
                isCompleted: nextStatus === "Completed",
                actorEmployeeId: req.user?.employeeid || null,
                ownerDbConnection,
            }).catch((notifyErr) => {
                console.error("[Notification] Error notifying staff on KOT bump ready:", notifyErr.message || notifyErr);
            });
        }

        let syncedCustomerDb = null;
        let syncedCustomerOrder = null;

        if (orderStatusChanged && newOrderStatus) {
            try {
                await connectCustomerDB();
                const customerDbConnection = getCustomerDBConnection();
                if (customerDbConnection) {
                    syncedCustomerDb = customerDbConnection;
                    const CustomerOrderModel = customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
                    const baseCustQuery = {
                        orderno: order.orderno,
                        fiscalyearid: order.fiscalyearid,
                        branchid: order.branchid,
                    };
                    const custQuery = order.customerid
                        ? { ...baseCustQuery, customerid: order.customerid }
                        : baseCustQuery;
                    let customerOrder = await CustomerOrderModel.findOne(custQuery);
                    if (!customerOrder && order.customerid) {
                        customerOrder = await CustomerOrderModel.findOne(baseCustQuery);
                    }

                    if (customerOrder) {
                        customerOrder.orderstatus = newOrderStatus;
                        customerOrder.updatedAt = now;
                        if (!Array.isArray(customerOrder.statusLogs)) {
                            customerOrder.statusLogs = [];
                        }
                        customerOrder.statusLogs.push({
                            newStatus: newOrderStatus,
                            updatedByEmployeeName: actor,
                            updatedAt: now,
                        });

                        if (newOrderStatus === "Completed") {
                            (customerOrder.items || []).forEach((item) => {
                                if (String(item.itemStatus || "").toLowerCase() !== "cancelled") {
                                    item.itemStatus = "Completed";
                                }
                            });
                        }

                        await customerOrder.save();
                        syncedCustomerOrder = customerOrder;
                    }
                }
            } catch (custErr) {
                console.log("Error syncing customer order in bumpKotStatus:", custErr);
            }

            if (newOrderStatus === "Completed" && previousOrderStatus !== "Completed") {
                notifyCustomerOnOrderCompletion({
                    order,
                    customerOrder: syncedCustomerOrder,
                    owner,
                    ownerDbConnection,
                    customerDb: syncedCustomerDb,
                }).catch((notifyErr) => {
                    console.error("[Notification] Error notifying customer on Takeaway order completion:", notifyErr.message || notifyErr);
                });

                evaluateAutoTierMembershipsForOrder({
                    ownerDbConnection,
                    owner,
                    order,
                    customerDb: syncedCustomerDb,
                }).catch((tierErr) => {
                    console.error("[AutoTier] Error evaluating tier on KOT auto-completion:", tierErr.message || tierErr);
                });

                const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
                const { creditLoyaltyPointsIfEligible } = require("../../../utils/rewardValidator");
                const { creditCashbackIfEligible } = require("../../../utils/cashbackValidator");
                resolveAdminConnection(req)
                    .then((resolvedAdminDb) => Promise.allSettled([
                        creditLoyaltyPointsIfEligible({
                            ownerDbConnection,
                            adminDb: resolvedAdminDb,
                            owner,
                            order,
                            customerDb: syncedCustomerDb,
                        }),
                        creditCashbackIfEligible({
                            ownerDbConnection,
                            adminDb: resolvedAdminDb,
                            owner,
                            order,
                            customerDb: syncedCustomerDb,
                        }),
                    ]))
                    .then((results) => {
                        for (const res of results || []) {
                            if (res.status === "rejected") {
                                console.error("[Loyalty/Cashback] Error crediting on KOT completion:", res.reason?.message || res.reason);
                            }
                        }
                    })
                    .catch((earnErr) => {
                        console.error("[Loyalty/Cashback] Error crediting on KOT completion:", earnErr?.message || earnErr);
                    });
            }
        }

        const didAutoCompleteOrder = Boolean(
            orderStatusChanged
            && newOrderStatus === "Completed"
            && previousOrderStatus !== "Completed"
        );

        if (
            isMovingForward
            && (nextStatus === "Ready to Serve" || (nextStatus === "Completed" && !didAutoCompleteOrder))
        ) {
            notifyCustomerOnKotStatusUpdate({
                order,
                customerOrder: syncedCustomerOrder,
                kot: kotToUpdate,
                kotStatus: nextStatus,
                owner,
                ownerDbConnection,
                customerDb: syncedCustomerDb,
            }).catch((notifyErr) => {
                console.error(`[Notification] Error notifying customer on KOT ${nextStatus}:`, notifyErr.message || notifyErr);
            });
        }

        return res.status(200).json({
            success: true,
            message: `KOT #${kotNo} status updated to ${nextStatus}`,
            orderId: order._id,
            orderNo: order.orderno,
            kotNo: kotToUpdate.kotNo,
            newStatus: nextStatus,
            currentKot: kotToUpdate
        });
    } catch (error) {
        console.error("Error bumping KOT status:", error);
        return res.status(500).json({ message: "Server error while updating KOT status." });
    }
};

const getRecentCompletedKots = async (req, res) => {
    const { ownerId, branchId } = req.params;

    try {
        const adminDb = req.db || req.app.locals.mainDB;
        const isObjectId = typeof ownerId === "string" && /^[0-9a-fA-F]{24}$/.test(ownerId);
        const ownerQuery = isObjectId ? { _id: ownerId } : { ownerid: Number(ownerId) };
        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "HH:mm";
        const timeZone = generalSettings?.timeZone || "UTC";

        let numericBranchId = parseInt(branchId);
        if (typeof branchId === "string" && /^[0-9a-fA-F]{24}$/.test(branchId)) {
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const branchDoc = await BranchModel.findOne({ _id: branchId });
            if (branchDoc && branchDoc.branchid !== undefined) {
                numericBranchId = branchDoc.branchid;
            }
        }

        const query = {
            ownerid: owner.ownerid,
            $or: [
                { "kotDetails.kotStatus": "Completed" },
                { orderstatus: "Completed" }
            ]
        };
        if (!isNaN(numericBranchId)) {
            query.branchid = numericBranchId;
        }

        const orders = await OrderModel.find(query).sort({ orderno: -1 }).limit(30);

        const recentCompleted = [];
        const seenKotKeys = new Set();

        orders.forEach(order => {
            if (Array.isArray(order.kotDetails)) {
                order.kotDetails.forEach(kot => {
                    const isCompleted = kot.kotStatus === "Completed" || order.orderstatus === "Completed";
                    if (isCompleted) {
                        const uniqueKey = `${order.orderno}-${kot.kotNo}`;
                        if (!seenKotKeys.has(uniqueKey)) {
                            seenKotKeys.add(uniqueKey);
                            const formattedKotGeneratedAt = kot.kotGeneratedAt
                                ? moment.tz(kot.kotGeneratedAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                                : "";

                            const kotObj = kot.toObject ? kot.toObject() : kot;
                            recentCompleted.push({
                                orderId: order._id,
                                orderNo: order.orderno,
                                customername: order.customername,
                                employeename: order.employeename,
                                branchname: order.branchname,
                                areatabledetails: order.areatabledetails || [],
                                ordertype: order.ordertype,
                                kotGeneratedAtFormatted: formattedKotGeneratedAt,
                                ...kotObj,
                                kotStatus: "Completed"
                            });
                        }
                    }
                });
            }
        });

        await enrichKotItemsWithDeals(recentCompleted, ownerDbConnection);

        return res.status(200).json({
            success: true,
            completedKots: recentCompleted.slice(0, 20),
            recentCompleted: recentCompleted.slice(0, 20)
        });
    } catch (error) {
        console.error("Error fetching recent completed KOTs:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const getRecentCancelledKots = async (req, res) => {
    const { ownerId, branchId } = req.params;

    try {
        const adminDb = req.db || req.app.locals.mainDB;
        const isObjectId = typeof ownerId === "string" && /^[0-9a-fA-F]{24}$/.test(ownerId);
        const ownerQuery = isObjectId ? { _id: ownerId } : { ownerid: Number(ownerId) };
        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "HH:mm";
        const timeZone = generalSettings?.timeZone || "UTC";

        let numericBranchId = parseInt(branchId, 10);
        if (typeof branchId === "string" && /^[0-9a-fA-F]{24}$/.test(branchId)) {
            const BranchModel = ownerDbConnection.model("Branches", Branch);
            const branchDoc = await BranchModel.findOne({ _id: branchId });
            if (branchDoc && branchDoc.branchid !== undefined) {
                numericBranchId = branchDoc.branchid;
            }
        }

        const query = {
            ownerid: owner.ownerid,
            $or: [
                { orderstatus: "Cancelled" },
                { "kotDetails.kotStatus": "Cancelled" }
            ]
        };
        if (!isNaN(numericBranchId)) {
            query.branchid = numericBranchId;
        }

        const orders = await OrderModel.find(query).sort({ orderno: -1 }).limit(30);

        const recentCancelled = [];
        const seenKotKeys = new Set();

        orders.forEach(order => {
            if (Array.isArray(order.kotDetails)) {
                order.kotDetails.forEach(kot => {
                    const isCancelled = kot.kotStatus === "Cancelled" || order.orderstatus === "Cancelled";
                    if (isCancelled) {
                        const uniqueKey = `${order.orderno}-${kot.kotNo}`;
                        if (!seenKotKeys.has(uniqueKey)) {
                            seenKotKeys.add(uniqueKey);
                            const formattedKotGeneratedAt = kot.kotGeneratedAt
                                ? moment.tz(kot.kotGeneratedAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                                : "";
                            const formattedCancelledAt = (kot.cancelledat || order.cancelledat)
                                ? moment.tz(kot.cancelledat || order.cancelledat, timeZone).format(`${dateFormat} ${timeFormat}`)
                                : "";

                            const kotObj = kot.toObject ? kot.toObject() : kot;
                            recentCancelled.push({
                                orderId: order._id,
                                orderNo: order.orderno,
                                customername: order.customername,
                                employeename: order.employeename,
                                branchname: order.branchname,
                                areatabledetails: order.areatabledetails || [],
                                ordertype: order.ordertype,
                                kotGeneratedAtFormatted: formattedKotGeneratedAt,
                                cancelledAtFormatted: formattedCancelledAt,
                                cancelledat: kot.cancelledat || order.cancelledat || null,
                                cancelledby: kot.cancelledby || order.cancelledby || "",
                                cancelreason: kot.cancelreason || order.cancelreason || "",
                                ...kotObj,
                                kotStatus: "Cancelled"
                            });
                        }
                    }
                });
            }
        });

        await enrichKotItemsWithDeals(recentCancelled, ownerDbConnection);

        return res.status(200).json({
            success: true,
            cancelledKots: recentCancelled.slice(0, 20),
            recentCancelled: recentCancelled.slice(0, 20)
        });
    } catch (error) {
        console.error("Error fetching recent cancelled KOTs:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getkotdetails, getAllKotDetails, bumpKotStatus, getRecentCompletedKots, getRecentCancelledKots };