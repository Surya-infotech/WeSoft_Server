const mongoose = require("mongoose");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const PosStationSchema = require("../../../models/Owner/Main/posstation-model");
const PosRegisterShiftSchema = require("../../../models/Owner/Home/posregistershift-model");
const Order = require("../../../models/Owner/Home/Order-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const { getSafeErrorMessage } = require("../../../middlewares/securityMiddleware");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");

const resolveOwnerAndDb = async (req, ownerIdParam) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) throw new Error("Admin database connection not available");

    const isMongoId = mongoose.Types.ObjectId.isValid(ownerIdParam);
    const owner = await Owner(adminDb).findOne(
        isMongoId ? { _id: ownerIdParam } : { ownerid: Number(ownerIdParam) }
    );
    if (!owner) throw new Error("Owner not found");
    if (!owner.dbName) throw new Error("Database not found for this owner");

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { owner, ownerDbConnection };
};

const resolveBranch = async (ownerDbConnection, branchIdParam) => {
    const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
    let branch = null;
    if (mongoose.Types.ObjectId.isValid(branchIdParam)) {
        branch = await BranchModel.findOne({ _id: branchIdParam });
    }
    if (!branch && !isNaN(Number(branchIdParam))) {
        branch = await BranchModel.findOne({ branchid: Number(branchIdParam) });
    }
    return branch;
};

const getNextRegisterShiftId = async (PosRegisterShiftModel, ownerId) => {
    return getNextSequence(
        PosRegisterShiftModel.db,
        `registershiftid:o:${Number(ownerId)}`,
        {
            seedModel: PosRegisterShiftModel,
            seedField: "registershiftid",
            seedMatch: { ownerid: Number(ownerId) },
        }
    );
};

const ensureShiftNumericId = async (ownerDbConnection, shift) => {
    if (!shift || shift.registershiftid != null) return shift;
    const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);
    const nextId = await getNextRegisterShiftId(PosRegisterShiftModel, shift.ownerid);
    shift.registershiftid = nextId;
    await PosRegisterShiftModel.updateOne(
        { _id: shift._id, registershiftid: { $in: [null, undefined] } },
        { $set: { registershiftid: nextId } }
    );
    return shift;
};

const resolveNumericRegisterShiftId = async (ownerDbConnection, rawShiftId) => {
    if (rawShiftId === undefined || rawShiftId === null || rawShiftId === "") {
        return null;
    }
    const numVal = Number(rawShiftId);
    if (Number.isFinite(numVal) && String(rawShiftId).trim() !== "") {
        return numVal;
    }
    if (mongoose.Types.ObjectId.isValid(rawShiftId)) {
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);
        const shiftDoc = await PosRegisterShiftModel.findOne({ _id: rawShiftId });
        if (shiftDoc) {
            await ensureShiftNumericId(ownerDbConnection, shiftDoc);
            return Number(shiftDoc.registershiftid);
        }
    }
    return null;
};

const findShiftById = async (PosRegisterShiftModel, shiftId, extraQuery = {}) => {
    const query = mongoose.Types.ObjectId.isValid(shiftId)
        ? { _id: shiftId, ...extraQuery }
        : (!isNaN(Number(shiftId)) ? { registershiftid: Number(shiftId), ...extraQuery } : null);
    if (!query) return null;
    return PosRegisterShiftModel.findOne(query);
};

// Calculate real-time shift metrics from orders and cash movements
const calculateShiftMetrics = async (ownerDbConnection, shift) => {
    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);

    const shiftMatchValues = [shift._id];
    if (shift.registershiftid != null) {
        shiftMatchValues.unshift(Number(shift.registershiftid));
    }

    // Use native collection query so legacy ObjectId and numeric registershiftid orders both match cleanly
    const orders = await OrderModel.collection.find({
        registershiftid: { $in: shiftMatchValues },
        $or: [
            { orderstatus: { $nin: ["Cancelled"] } },
            { paymentstatus: "Refunded" },
            { refundAmount: { $gt: 0 } },
        ],
    }).toArray();

    let totalCashSales = 0;
    let totalCardSales = 0;
    let totalOnlineSales = 0;
    let totalOtherSales = 0;
    let totalGiftCardSales = 0;
    let totalWalletSales = 0;
    let totalGiftCardIssueCashSales = 0;
    let totalGiftCardIssueCardSales = 0;
    let totalRefunds = 0;
    let totalCashRefunds = 0;

    orders.forEach((ord) => {
        const grandTotal = Number(ord.totalprice ?? ord.grandtotalprice ?? 0);
        const giftCardTender = Math.max(0, Number(ord.giftCardPaidAmount || 0));
        const walletTender = Math.max(0, Number(ord.walletPaidAmount || 0));
        const collectedTotal =
            ord.balanceDue != null
                ? Math.max(0, Number(ord.balanceDue))
                : Math.max(0, grandTotal - Number(ord.reservationDepositApplied || 0) - giftCardTender - walletTender);
        const refund = Number(ord.refundAmount ?? 0);
        const method = String(ord.paymentmethod || "Cash").trim().toLowerCase();
        const remMethod = String(ord.remainingPaymentMethod || "").trim().toLowerCase();
        const inferredRemainderOnline = remMethod === "online" || (!remMethod && Boolean(ord.paymentTransactionRef || ord.providerPaymentId));

        if (giftCardTender > 0) totalGiftCardSales += giftCardTender;
        if (walletTender > 0) totalWalletSales += walletTender;

        if (refund > 0) {
            totalRefunds += refund;
            const cashOrOnlineRefund = Math.max(0, refund - giftCardTender - walletTender);
            // Physical cash left the drawer only for refunds NOT credited to User Wallet
            const refundedToWalletFromCashOrOnline = Math.max(0, Number(ord.refundedCashOrGatewayToWallet || 0));
            const physicalCashOrOnlineRefund = Math.max(0, cashOrOnlineRefund - refundedToWalletFromCashOrOnline);
            if (method === "cash" || (method === "split" && !inferredRemainderOnline)) {
                totalCashRefunds += physicalCashOrOnlineRefund;
            }
        }

        if (method === "cash") {
            totalCashSales += collectedTotal;
        } else if (method === "card") {
            totalCardSales += collectedTotal;
        } else if (method === "online" || method === "upi") {
            totalOnlineSales += collectedTotal;
        } else if (method === "split") {
            if (inferredRemainderOnline) {
                totalOnlineSales += collectedTotal;
            } else {
                totalCashSales += collectedTotal;
            }
        } else if (method !== "giftcard" && method !== "wallet") {
            totalOtherSales += collectedTotal;
        }
    });

    // Include POS/counter Gift Card issue cash/card sales within shift window
    try {
        const GiftCardSchema = require("../../../models/Owner/Marketing/giftcard-model");
        const GiftCardLedgerSchema = require("../../../models/Owner/Marketing/giftcard-ledger-model");
        const GiftCardModel = ownerDbConnection.models.GiftCard || ownerDbConnection.model("GiftCard", GiftCardSchema);
        const GiftCardLedgerModel = ownerDbConnection.models.GiftCardLedger || ownerDbConnection.model("GiftCardLedger", GiftCardLedgerSchema);
        const shiftEndIso = shift.closedAt ? String(shift.closedAt) : new Date().toISOString();
        const shiftOpenIso = String(shift.openedAt || "");
        const gcLedgers = await GiftCardLedgerModel.find({
            ownerid: Number(shift.ownerid),
            branchid: Number(shift.branchid),
            transactionType: "issue",
            ...(shiftOpenIso ? { createdAt: { $gte: shiftOpenIso, $lte: shiftEndIso } } : {}),
        }).lean();

        if (gcLedgers.length > 0) {
            const cardIds = [...new Set(gcLedgers.map((l) => Number(l.giftCardId)).filter(Number.isFinite))];
            const cards = await GiftCardModel.find({ giftCardId: { $in: cardIds } }).select("giftCardId paymentMethod").lean();
            const pmMap = new Map(cards.map((c) => [Number(c.giftCardId), String(c.paymentMethod || "").trim()]));
            for (const entry of gcLedgers) {
                const chan = String(entry.channel || "").trim().toLowerCase();
                if (chan === "website" || chan === "user_app") continue;
                const amt = Math.max(0, Number(entry.amount || 0));
                if (amt <= 0) continue;
                const pm = pmMap.get(Number(entry.giftCardId)) || "";
                if (pm.toLowerCase() === "cash") {
                    totalGiftCardIssueCashSales += amt;
                } else {
                    totalGiftCardIssueCardSales += amt;
                }
            }
        }
    } catch (gcShiftErr) {
        console.warn("[ShiftMetrics] GiftCard issue metrics skipped:", gcShiftErr?.message || gcShiftErr);
    }

    let totalCashIn = 0;
    let totalCashOut = 0;
    (shift.cashMovements || []).forEach((cm) => {
        const amt = Number(cm.amount || 0);
        if (cm.type === "CASH_IN") totalCashIn += amt;
        if (cm.type === "CASH_OUT") totalCashOut += amt;
    });

    const openingFloat = Number(shift.openingFloat || 0);
    const expectedCash = openingFloat + totalCashSales + totalGiftCardIssueCashSales + totalCashIn - totalCashOut - totalCashRefunds;

    return {
        totalOrdersCount: orders.length,
        totalCashSales: Number(totalCashSales.toFixed(2)),
        totalCardSales: Number(totalCardSales.toFixed(2)),
        totalOnlineSales: Number(totalOnlineSales.toFixed(2)),
        totalOtherSales: Number(totalOtherSales.toFixed(2)),
        totalGiftCardSales: Number(totalGiftCardSales.toFixed(2)),
        totalWalletSales: Number(totalWalletSales.toFixed(2)),
        totalGiftCardIssueCashSales: Number(totalGiftCardIssueCashSales.toFixed(2)),
        totalGiftCardIssueCardSales: Number(totalGiftCardIssueCardSales.toFixed(2)),
        totalRefunds: Number(totalRefunds.toFixed(2)),
        totalCashRefunds: Number(totalCashRefunds.toFixed(2)),
        totalCashIn: Number(totalCashIn.toFixed(2)),
        totalCashOut: Number(totalCashOut.toFixed(2)),
        openingFloat: Number(openingFloat.toFixed(2)),
        expectedCash: Number(expectedCash.toFixed(2)),
    };
};

// GET: Get active Open shift for a POS station
const get_active_shift = async (req, res) => {
    try {
        const { ownerId, branchId, posStationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        let numericStationId = !isNaN(posStationId) ? Number(posStationId) : null;
        if (!numericStationId && mongoose.Types.ObjectId.isValid(posStationId)) {
            const foundSt = await PosStationModel.findOne({ _id: posStationId, ownerid: owner.ownerid, branchid: branch.branchid }).lean();
            if (foundSt) numericStationId = foundSt.posstationid;
        }

        const activeShift = await PosRegisterShiftModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            posstationid: numericStationId,
            status: "Open",
        });

        if (!activeShift) {
            return res.status(200).json({
                success: true,
                hasActiveShift: false,
                shift: null,
            });
        }

        await ensureShiftNumericId(ownerDbConnection, activeShift);
        const metrics = await calculateShiftMetrics(ownerDbConnection, activeShift);

        return res.status(200).json({
            success: true,
            hasActiveShift: true,
            shift: activeShift,
            metrics,
        });
    } catch (error) {
        console.error("Error fetching active shift:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

// POST: Open a new shift on a POS station
const open_shift = async (req, res) => {
    try {
        const { ownerId, branchId, posStationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const isMongoId = mongoose.Types.ObjectId.isValid(posStationId);
        const station = await PosStationModel.findOne(
            isMongoId
                ? { _id: posStationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { posstationid: Number(posStationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "POS Station not found" });

        // Check if there is already an open shift for this station
        const existingOpen = await PosRegisterShiftModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            posstationid: station.posstationid,
            status: "Open",
        });
        if (existingOpen) {
            return res.status(400).json({
                message: `Shift #${existingOpen.shiftNo} is already active on this station. Please close it before opening a new shift.`,
                activeShift: existingOpen,
            });
        }

        const {
            openingFloat = 0,
            openingNotes = "",
            employeeId,
            openedByEmployeeId,
            openedByEmployeeName,
        } = req.body;

        const targetEmployeeId = employeeId !== undefined && employeeId !== null && employeeId !== ""
            ? Number(employeeId)
            : (openedByEmployeeId ? Number(openedByEmployeeId) : null);

        let empId = null;
        let empName = "POS Operator";

        if (targetEmployeeId) {
            const EmployeeModel = ownerDbConnection.models.Employee || ownerDbConnection.model("Employee", Employee_Owner);
            const branchEmp = await EmployeeModel.findOne({
                branchid: branch.branchid,
                employeeid: targetEmployeeId,
                status: true,
            });

            if (!branchEmp) {
                return res.status(404).json({ message: "Selected employee is not active in this branch" });
            }

            empId = branchEmp.employeeid;
            empName = `${branchEmp.employeefirstname || ""} ${branchEmp.employeelastname || ""}`.trim() || `Employee #${branchEmp.employeeid}`;
        } else if (req.user) {
            empId = req.user.employeeid || owner.ownerid;
            empName = openedByEmployeeName
                ? String(openedByEmployeeName).trim()
                : (req.user?.employeename || `${req.user?.firstname || ""} ${req.user?.lastname || ""}`.trim() || "POS Operator");
        } else {
            return res.status(400).json({
                message: "Please select an employee to open the register shift.",
            });
        }

        // Resolve branch time zone for daily shift numbering (Option 1: Daily reset per station)
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
        const timeZone = generalSettings?.timeZone || "UTC";

        const nowTz = moment.tz(timeZone);
        const startOfToday = nowTz.clone().startOf("day").toDate();
        const endOfToday = nowTz.clone().endOf("day").toDate();
        const startOfTodayIso = startOfToday.toISOString();
        const endOfTodayIso = endOfToday.toISOString();
        const businessDateStr = nowTz.format("YYYY-MM-DD");

        // Atomically reserve today's station shiftNo so concurrent register opens never collide
        const nextShiftNo = await getNextSequence(
            ownerDbConnection,
            `shiftno:b:${branch.branchid}:st:${station.posstationid}:d:${businessDateStr}`,
            {
                seedModel: PosRegisterShiftModel,
                seedField: "shiftNo",
                seedMatch: {
                    ownerid: owner.ownerid,
                    branchid: branch.branchid,
                    posstationid: station.posstationid,
                    $or: [
                        { businessDate: businessDateStr },
                        { openedAt: { $gte: startOfTodayIso, $lte: endOfTodayIso } },
                        { openedAt: { $gte: startOfToday, $lte: endOfToday } },
                    ],
                },
            }
        );

        const floatAmt = Math.max(0, parseFloat(openingFloat) || 0);
        const nextRegisterShiftId = await getNextRegisterShiftId(PosRegisterShiftModel, owner.ownerid);

        const newShift = new PosRegisterShiftModel({
            ownerid: owner.ownerid,
            businessid: branch.businessid,
            branchid: branch.branchid,
            posstationid: station.posstationid,
            posstationname: station.posstationname,
            registershiftid: nextRegisterShiftId,
            shiftNo: nextShiftNo,
            businessDate: businessDateStr,
            status: "Open",
            openedByEmployeeId: empId,
            openedByEmployeeName: empName,
            openedAt: new Date().toISOString(),
            openingFloat: floatAmt,
            openingNotes: String(openingNotes || "").trim(),
            cashMovements: [],
            totalCashSales: 0,
            totalCardSales: 0,
            totalOnlineSales: 0,
            totalOtherSales: 0,
            totalGiftCardSales: 0,
            totalWalletSales: 0,
            totalGiftCardIssueCashSales: 0,
            totalGiftCardIssueCardSales: 0,
            totalRefunds: 0,
            totalCashRefunds: 0,
            totalOrdersCount: 0,
            expectedCash: floatAmt,
            actualCountedCash: 0,
            discrepancy: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newShift.save();

        return res.status(201).json({
            success: true,
            message: `Shift #${nextShiftNo} opened successfully`,
            shift: newShift,
        });
    } catch (error) {
        console.error("Error opening shift:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

// POST: Add Cash Movement (CASH_IN / CASH_OUT) to active shift
const add_cash_movement = async (req, res) => {
    try {
        const { ownerId, shiftId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);

        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const shift = await findShiftById(PosRegisterShiftModel, shiftId, {
            ownerid: owner.ownerid,
            status: "Open",
        });
        if (!shift) return res.status(404).json({ message: "Active open shift not found" });
        await ensureShiftNumericId(ownerDbConnection, shift);

        const { type, amount, reason = "", employeeId, employeeName } = req.body;
        if (!type || (type !== "CASH_IN" && type !== "CASH_OUT")) {
            return res.status(400).json({ message: "Valid movement type (CASH_IN or CASH_OUT) is required" });
        }

        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            return res.status(400).json({ message: "Amount must be a positive number" });
        }

        const empId = employeeId ? Number(employeeId) : (req.user?.employeeid || shift.openedByEmployeeId);
        const empName = employeeName ? String(employeeName).trim() : (req.user?.employeename || shift.openedByEmployeeName);

        const movement = {
            type,
            amount: Number(numAmount.toFixed(2)),
            reason: String(reason || "").trim(),
            employeeId: empId,
            employeeName: empName,
            time: new Date().toISOString(),
        };

        shift.cashMovements.push(movement);
        shift.updatedAt = new Date().toISOString();
        await shift.save();

        const metrics = await calculateShiftMetrics(ownerDbConnection, shift);

        return res.status(200).json({
            success: true,
            message: `${type === "CASH_IN" ? "Cash In" : "Cash Out"} recorded successfully`,
            shift,
            metrics,
        });
    } catch (error) {
        console.error("Error adding cash movement:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

// GET: Shift summary (for drawer balance modal & live reconciliation check)
const get_shift_summary = async (req, res) => {
    try {
        const { ownerId, shiftId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);

        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const shift = await findShiftById(PosRegisterShiftModel, shiftId, {
            ownerid: owner.ownerid,
        });
        if (!shift) return res.status(404).json({ message: "Shift not found" });
        await ensureShiftNumericId(ownerDbConnection, shift);

        const metrics = await calculateShiftMetrics(ownerDbConnection, shift);

        return res.status(200).json({
            success: true,
            shift,
            metrics,
        });
    } catch (error) {
        console.error("Error fetching shift summary:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

// POST: Close Shift & End-of-Day Cash Drawer Reconciliation (generates Z-Report)
const close_shift = async (req, res) => {
    try {
        const { ownerId, shiftId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);

        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const shift = await findShiftById(PosRegisterShiftModel, shiftId, {
            ownerid: owner.ownerid,
            status: "Open",
        });
        if (!shift) return res.status(404).json({ message: "Active open shift not found or already closed" });
        await ensureShiftNumericId(ownerDbConnection, shift);

        const {
            actualCountedCash,
            closingNotes = "",
            closedByEmployeeId,
            closedByEmployeeName,
        } = req.body;

        if (actualCountedCash === undefined || actualCountedCash === null || isNaN(parseFloat(actualCountedCash))) {
            return res.status(400).json({ message: "Actual counted cash amount is required to close the shift" });
        }

        const countedCash = Math.max(0, parseFloat(actualCountedCash));
        const metrics = await calculateShiftMetrics(ownerDbConnection, shift);

        const discrepancy = Number((countedCash - metrics.expectedCash).toFixed(2));

        const empId = closedByEmployeeId ? Number(closedByEmployeeId) : (req.user?.employeeid || shift.openedByEmployeeId);
        const empName = closedByEmployeeName
            ? String(closedByEmployeeName).trim()
            : (req.user?.employeename || `${req.user?.firstname || ""} ${req.user?.lastname || ""}`.trim() || shift.openedByEmployeeName);

        shift.status = "Closed";
        shift.closedAt = new Date().toISOString();
        shift.closedByEmployeeId = empId;
        shift.closedByEmployeeName = empName;
        shift.totalOrdersCount = metrics.totalOrdersCount;
        shift.totalCashSales = metrics.totalCashSales;
        shift.totalCardSales = metrics.totalCardSales;
        shift.totalOnlineSales = metrics.totalOnlineSales;
        shift.totalOtherSales = metrics.totalOtherSales;
        shift.totalGiftCardSales = metrics.totalGiftCardSales;
        shift.totalWalletSales = metrics.totalWalletSales;
        shift.totalGiftCardIssueCashSales = metrics.totalGiftCardIssueCashSales;
        shift.totalGiftCardIssueCardSales = metrics.totalGiftCardIssueCardSales;
        shift.totalRefunds = metrics.totalRefunds;
        shift.totalCashRefunds = metrics.totalCashRefunds;
        shift.expectedCash = metrics.expectedCash;
        shift.actualCountedCash = Number(countedCash.toFixed(2));
        shift.discrepancy = discrepancy;
        shift.closingNotes = String(closingNotes || "").trim();
        shift.updatedAt = new Date().toISOString();

        await shift.save();

        // Build Z-Report Payload
        const zReport = {
            shiftNo: shift.shiftNo,
            stationName: shift.posstationname,
            openedBy: shift.openedByEmployeeName,
            openedAt: shift.openedAt,
            closedBy: shift.closedByEmployeeName,
            closedAt: shift.closedAt,
            openingFloat: metrics.openingFloat,
            totalOrders: metrics.totalOrdersCount,
            sales: {
                cash: metrics.totalCashSales,
                card: metrics.totalCardSales,
                online: metrics.totalOnlineSales,
                giftCardTender: metrics.totalGiftCardSales,
                walletTender: metrics.totalWalletSales,
                giftCardIssueCashSales: metrics.totalGiftCardIssueCashSales,
                giftCardIssueCardSales: metrics.totalGiftCardIssueCardSales,
                other: metrics.totalOtherSales,
                grossSales: Number((metrics.totalCashSales + metrics.totalCardSales + metrics.totalOnlineSales + metrics.totalGiftCardSales + metrics.totalWalletSales + metrics.totalGiftCardIssueCashSales + metrics.totalGiftCardIssueCardSales + metrics.totalOtherSales).toFixed(2)),
            },
            refunds: {
                totalRefunds: metrics.totalRefunds,
                cashRefunds: metrics.totalCashRefunds,
            },
            cashDrawer: {
                openingFloat: metrics.openingFloat,
                cashSales: metrics.totalCashSales,
                giftCardCashSales: metrics.totalGiftCardIssueCashSales,
                cashIn: metrics.totalCashIn,
                cashOut: metrics.totalCashOut,
                cashRefunds: metrics.totalCashRefunds,
                expectedCash: metrics.expectedCash,
                actualCountedCash: Number(countedCash.toFixed(2)),
                discrepancy,
                isBalanced: discrepancy === 0,
                isShortage: discrepancy < 0,
                isOverage: discrepancy > 0,
            },
            closingNotes: shift.closingNotes,
        };

        return res.status(200).json({
            success: true,
            message: `Shift #${shift.shiftNo} closed successfully`,
            shift,
            zReport,
        });
    } catch (error) {
        console.error("Error closing shift:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

// GET: Shift history for a branch & station (for reports / audits)
const get_shift_history = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const filter = {
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        };

        if (req.query.posStationId && req.query.posStationId !== "all") {
            filter.posstationid = Number(req.query.posStationId);
        }
        if (req.query.status && req.query.status !== "all") {
            filter.status = req.query.status;
        }

        if (req.query.fromDate || req.query.toDate) {
            filter.openedAt = {};
            if (req.query.fromDate) {
                filter.openedAt.$gte = new Date(req.query.fromDate);
            }
            if (req.query.toDate) {
                const toD = new Date(req.query.toDate);
                toD.setHours(23, 59, 59, 999);
                filter.openedAt.$lte = toD;
            }
        }

        if (req.query.search && String(req.query.search).trim()) {
            const regex = new RegExp(String(req.query.search).trim(), "i");
            filter.$or = [
                { openedByEmployeeName: regex },
                { closedByEmployeeName: regex },
                { posstationname: regex },
                { closingNotes: regex },
            ];
        }

        const limit = parseInt(req.query.limit, 10) || 100;
        const shifts = await PosRegisterShiftModel.find(filter)
            .sort({ openedAt: -1, shiftNo: -1 })
            .limit(limit)
            .lean();

        let totalCashSales = 0;
        let totalCardSales = 0;
        let totalOnlineSales = 0;
        let totalGiftCardSales = 0;
        let totalWalletSales = 0;
        let totalGiftCardIssueCashSales = 0;
        let totalGiftCardIssueCardSales = 0;
        let totalGrossSales = 0;
        let totalRefunds = 0;
        let totalCashRefunds = 0;
        let totalOrdersCount = 0;
        let totalOpeningFloat = 0;
        let totalExpectedCash = 0;
        let totalActualCountedCash = 0;
        let totalDiscrepancy = 0;

        shifts.forEach((st) => {
            const cs = Number(st.totalCashSales) || 0;
            const crd = Number(st.totalCardSales) || 0;
            const onl = Number(st.totalOnlineSales) || 0;
            const oth = Number(st.totalOtherSales) || 0;
            const gc = Number(st.totalGiftCardSales) || 0;
            const wal = Number(st.totalWalletSales) || 0;
            const gcCashIssue = Number(st.totalGiftCardIssueCashSales) || 0;
            const gcCardIssue = Number(st.totalGiftCardIssueCardSales) || 0;
            const ref = Number(st.totalRefunds) || 0;
            const cashRef = Number(st.totalCashRefunds) || 0;
            totalCashSales += cs;
            totalCardSales += crd;
            totalOnlineSales += onl;
            totalGiftCardSales += gc;
            totalWalletSales += wal;
            totalGiftCardIssueCashSales += gcCashIssue;
            totalGiftCardIssueCardSales += gcCardIssue;
            totalGrossSales += (cs + crd + onl + oth + gc + wal + gcCashIssue + gcCardIssue);
            totalRefunds += ref;
            totalCashRefunds += cashRef;
            totalOrdersCount += Number(st.totalOrdersCount) || 0;
            totalOpeningFloat += Number(st.openingFloat) || 0;
            totalExpectedCash += Number(st.expectedCash) || 0;
            const isClosedShift = String(st.status || "").toUpperCase() === "CLOSED";
            if (isClosedShift) {
                totalActualCountedCash += Number(st.actualCountedCash) || 0;
                totalDiscrepancy += Number(st.discrepancy) || 0;
            }
        });

        const overallTotals = {
            totalShifts: shifts.length,
            totalCashSales: Number(totalCashSales.toFixed(2)),
            totalCardSales: Number(totalCardSales.toFixed(2)),
            totalOnlineSales: Number(totalOnlineSales.toFixed(2)),
            totalGiftCardSales: Number(totalGiftCardSales.toFixed(2)),
            totalWalletSales: Number(totalWalletSales.toFixed(2)),
            totalGiftCardIssueCashSales: Number(totalGiftCardIssueCashSales.toFixed(2)),
            totalGiftCardIssueCardSales: Number(totalGiftCardIssueCardSales.toFixed(2)),
            totalGrossSales: Number(totalGrossSales.toFixed(2)),
            totalRefunds: Number(totalRefunds.toFixed(2)),
            totalCashRefunds: Number(totalCashRefunds.toFixed(2)),
            totalOrdersCount,
            totalOpeningFloat: Number(totalOpeningFloat.toFixed(2)),
            totalExpectedCash: Number(totalExpectedCash.toFixed(2)),
            totalActualCountedCash: Number(totalActualCountedCash.toFixed(2)),
            totalDiscrepancy: Number(totalDiscrepancy.toFixed(2)),
        };

        return res.status(200).json({
            success: true,
            shifts,
            overallTotals,
            currencyDetails: {
                currencysymbol: branch.currencysymbol || "$",
                decimal: branch.decimal !== undefined ? branch.decimal : 2,
                thousandseparator: branch.thousandseparator || ",",
                decimalseparator: branch.decimalseparator || ".",
                currencyposition: branch.currencyposition || "left",
            },
        });
    } catch (error) {
        console.error("Error fetching shift history:", error);
        return res.status(500).json({ message: getSafeErrorMessage(error, "Server error") });
    }
};

module.exports = {
    get_active_shift,
    open_shift,
    add_cash_movement,
    get_shift_summary,
    close_shift,
    get_shift_history,
    resolveNumericRegisterShiftId,
};