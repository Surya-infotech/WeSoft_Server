"use strict";

const moment = require("moment-timezone");
const Branch = require("../models/Owner/Main/branch-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const Employee = require("../models/Owner/HRMS/employee-model");
const EmployeePayProfile = require("../models/Owner/HRMS/employee-pay-profile-model");
const OwnerCustomerSchema = require("../models/Owner/Main/customer-model");
const OwnerPaymentGatewaySchema = require("../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../models/Owner/Finance/payment-transaction-model");
const PosRegisterShiftSchema = require("../models/Owner/Home/posregistershift-model");
const OrderSchema = require("../models/Owner/Home/Order-model");
const OwnerTableReservationSchema = require("../models/Owner/Home/tablereservation-model");
const CustomerModel = require("../models/UserType/customer-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { resolveBranchReservationSettings, computeSlotWindow } = require("./reservationSlotHelper");
const { syncCustomerReservation } = require("./reservationAssignmentHelper");
const { verifyPinAgainstPeers } = require("./attendanceHelper");
const { issueGatewayRefund } = require("./paymentGatewayService");
const { sendReservationCancellationRefundEmail } = require("./reservationEmailService");
const { logAuditEvent } = require("./auditLogger");
const {
    notifyHostsOnReservationEvent,
    notifyOwnerOnReservationEvent,
    notifyCustomerOnReservationStatusUpdate,
} = require("./fcmNotificationService");
const { pickCurrencyFields } = require("./currencyMetaHelper");

const getOrCompile = (conn, name, schema) => conn.models[name] || conn.model(name, schema);

const reservationLocks = new Map();
const acquireReservationLock = (key) => {
    const strKey = String(key || "").trim();
    if (!strKey) return Promise.resolve(() => {});
    const prev = reservationLocks.get(strKey) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
        release = resolve;
    });
    const chained = prev.then(() => current);
    reservationLocks.set(strKey, chained);
    return prev.then(() => () => {
        release();
        if (reservationLocks.get(strKey) === chained) {
            reservationLocks.delete(strKey);
        }
    });
};

const recordCashDepositShiftMovement = async ({
    ownerDbConnection,
    ownerId,
    branchId,
    type = "CASH_IN",
    amount = 0,
    reason = "",
    actorName = "Host",
    nowIso = new Date().toISOString(),
}) => {
    const numAmt = Number(amount) || 0;
    if (!ownerDbConnection || !(numAmt > 0) || !["CASH_IN", "CASH_OUT"].includes(type)) return;
    try {
        const PosRegisterShiftModel =
            ownerDbConnection.models?.PosRegisterShift ||
            (typeof ownerDbConnection.model === "function" ? ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema) : null);
        if (!PosRegisterShiftModel || typeof PosRegisterShiftModel.find !== "function") return;
        const openShifts = await PosRegisterShiftModel.find({
            ownerid: Number(ownerId),
            branchid: Number(branchId),
            status: "Open",
        });
        if (openShifts && openShifts.length > 0) {
            const targetShift = openShifts[0];
            targetShift.cashMovements = Array.isArray(targetShift.cashMovements) ? targetShift.cashMovements : [];
            targetShift.cashMovements.push({
                type,
                amount: roundMoney(numAmt),
                reason: String(reason || "").trim(),
                employeeName: actorName || "Host",
                time: nowIso,
            });
            targetShift.updatedAt = nowIso;
            await targetShift.save();
        }
    } catch (shiftErr) {
        console.warn(`Unable to log ${type} on register shift:`, shiftErr?.message || shiftErr);
    }
};

const roundMoney = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
};

const formatDepositCurrency = (amount, currencySymbol = "$", decimal = 2) => {
    const dec = Number.isFinite(Number(decimal)) ? Math.max(0, Math.min(4, Number(decimal))) : 2;
    return `${currencySymbol || ""}${roundMoney(amount).toFixed(dec)}`;
};

const parseHHmmToMinutes = (hhmm) => {
    const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || "").trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
};

const isSlotInsidePeakWindow = ({ slotMoment, peakDays = [], peakStartTime = "18:00", peakEndTime = "23:00" }) => {
    if (!slotMoment || !slotMoment.isValid()) return false;
    const dayCode = slotMoment.format("ddd"); // Mon..Sun
    const normalizedDays = new Set((peakDays || []).map((d) => String(d || "").trim().slice(0, 3).toLowerCase()));
    if (!normalizedDays.has(dayCode.toLowerCase())) return false;

    const startMin = parseHHmmToMinutes(peakStartTime);
    const endMin = parseHHmmToMinutes(peakEndTime);
    if (startMin === null || endMin === null) return false;

    const slotMin = slotMoment.hour() * 60 + slotMoment.minute();
    if (startMin < endMin) {
        return slotMin >= startMin && slotMin <= endMin;
    }
    // Overnight window e.g. 21:00 -> 02:00
    return slotMin >= startMin || slotMin <= endMin;
};

/**
 * Evaluates branch deposit & cancellation rules for a booking scenario.
 */
function evaluateDepositQuote({
    branchSettingDoc,
    branchDoc = null,
    guestCount = 1,
    areaId = null,
    areaIds = [],
    reservationDate = "",
    reservationTime = "",
    slotStartUtc = null,
    timeZone = "UTC",
    vipMembership = null,
}) {
    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const currencyMeta = pickCurrencyFields(branchDoc, { currency: "USD" });
    const currencySymbol = currencyMeta.currencysymbol || "$";
    const decimal = currencyMeta.decimal;
    const guests = Math.max(1, parseInt(guestCount, 10) || 1);

    const policySnapshot = {
        freeCancellationHoursBefore: settings.freeCancellationHoursBefore,
        partialRefundHoursBefore: settings.partialRefundHoursBefore,
        partialRefundPercent: settings.partialRefundPercent,
        forfeitOnNoShow: settings.forfeitOnNoShow,
    };

    const baseResult = {
        required: false,
        waivedByMembership: false,
        triggerMatched: false,
        depositTrigger: settings.depositTrigger,
        amount: 0,
        baseAmount: settings.depositAmount,
        ...currencyMeta,
        currencySymbol,
        mode: settings.depositMode,
        pendingPaymentHoldMinutes: settings.pendingPaymentHoldMinutes,
        ifDepositExceedsBill: settings.ifDepositExceedsBill,
        policySnapshot,
        policyText: "",
    };

    if (!settings.tablereservation || !settings.requireDeposit || settings.depositAmount <= 0) {
        return baseResult;
    }

    const candidateAreaIds = new Set(
        [
            ...(Array.isArray(areaIds) ? areaIds : []),
            ...(areaId != null ? [areaId] : []),
        ]
            .map(Number)
            .filter((id) => Number.isFinite(id) && id > 0)
    );

    const tz = timeZone && moment.tz.zone(timeZone) ? timeZone : "UTC";
    let slotMoment = null;
    if (slotStartUtc) {
        slotMoment = moment(slotStartUtc).tz(tz);
    } else if (reservationDate && reservationTime) {
        const computed = computeSlotWindow({
            dateStr: reservationDate,
            timeStr: reservationTime,
            timezone: tz,
            durationMinutes: settings.defaultDurationMinutes,
            bufferMinutes: settings.bufferMinutes,
            allowPast: true,
        });
        if (computed?.valid && computed.startUtc) {
            slotMoment = moment(computed.startUtc).tz(tz);
        }
    }

    let triggerMatched;
    switch (settings.depositTrigger) {
        case "always":
            triggerMatched = true;
            break;
        case "min_party_size":
            triggerMatched = guests >= settings.minPartySizeForDeposit;
            break;
        case "peak_hours":
            triggerMatched = isSlotInsidePeakWindow({
                slotMoment,
                peakDays: settings.peakDays,
                peakStartTime: settings.peakStartTime,
                peakEndTime: settings.peakEndTime,
            });
            break;
        case "vip_areas":
            triggerMatched = settings.vipAreaIds.some((id) => candidateAreaIds.has(Number(id)));
            break;
        default:
            triggerMatched = false;
            break;
    }

    if (!triggerMatched) {
        return baseResult;
    }

    const hasVipMembership = Boolean(
        vipMembership &&
            (vipMembership.planname || vipMembership.badgeText || vipMembership.priorityReservation)
    );
    if (settings.vipMembershipWaivesDeposit && hasVipMembership) {
        return {
            ...baseResult,
            triggerMatched: true,
            waivedByMembership: true,
            policyText: `Deposit waived for ${vipMembership.planname || "VIP"} pass holders.`,
        };
    }

    const calculatedAmount =
        settings.depositMode === "per_guest"
            ? roundMoney(settings.depositAmount * guests)
            : roundMoney(settings.depositAmount);

    const formattedAmt = formatDepositCurrency(calculatedAmount, currencySymbol, decimal);
    const refundPhrase =
        settings.freeCancellationHoursBefore > 0
            ? `Free refund >= ${settings.freeCancellationHoursBefore}h prior`
            : "Non-refundable";
    const partialPhrase =
        settings.partialRefundPercent > 0 &&
        settings.partialRefundHoursBefore < settings.freeCancellationHoursBefore
            ? ` (${settings.partialRefundPercent}% refund >= ${settings.partialRefundHoursBefore}h)`
            : "";
    const noShowPhrase = settings.forfeitOnNoShow ? " • No-show forfeited" : "";

    return {
        ...baseResult,
        required: calculatedAmount > 0,
        triggerMatched: true,
        amount: calculatedAmount,
        policyText: `${formattedAmt} deposit required (${settings.depositMode === "per_guest" ? `${formatDepositCurrency(settings.depositAmount, currencySymbol, decimal)} x ${guests} guests` : "flat per booking"}) • ${refundPhrase}${partialPhrase}${noShowPhrase}.`,
    };
}

/**
 * Builds an initial deposit sub-document from a quote.
 */
function buildInitialDepositSubdoc({
    quote,
    depositStatus = null,
    paymentMethod = "",
    paymentProvider = "",
    providerPaymentId = "",
    transactionRef = "",
    holdExpiresAtUtc = "",
    paidAtUtc = "",
}) {
    const resolvedRequired = Boolean(quote?.required);
    const resolvedStatus = depositStatus || (resolvedRequired ? "pending_payment" : "not_required");
    return {
        required: resolvedRequired,
        amount: resolvedRequired ? roundMoney(quote.amount) : 0,
        ...pickCurrencyFields(
            quote,
            {
                currency: "USD",
                currencysymbol: quote?.currencySymbol || "",
            }
        ),
        mode: quote?.mode || "flat_per_booking",
        status: resolvedStatus,
        paymentMethod,
        paymentProvider,
        providerPaymentId,
        transactionRef,
        holdExpiresAtUtc,
        paidAtUtc,
        appliedOrderNo: null,
        appliedAmount: 0,
        appliedAtUtc: "",
        refundedAmount: 0,
        refundType: "",
        refundMethod: "",
        refundStatus: "",
        refundError: "",
        providerRefundId: "",
        refundReason: "",
        refundedByName: "",
        refundedAtUtc: "",
        policySnapshot: quote?.policySnapshot || {
            freeCancellationHoursBefore: 24,
            partialRefundHoursBefore: 4,
            partialRefundPercent: 50,
            forfeitOnNoShow: true,
        },
    };
}

/**
 * Finalizes an online reservation deposit PaymentTransaction idempotently across
 * OwnerDB and CustomerDB (used by verification endpoints, PayLink callback, and webhooks).
 */
async function finalizeReservationDepositTransaction({
    adminDb,
    owner,
    ownerDbConnection,
    txn,
    verificationResult = {},
}) {
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const reservationId = txn?.pendingPayload?.reservationMongoId || txn?.targetEntityId;
    if (!reservationId) {
        return { errorStatus: 400, errorMessage: "Reservation reference is missing on payment transaction." };
    }

    const reservation = await ReservationModel.findById(reservationId);
    if (!reservation) {
        return { errorStatus: 404, errorMessage: "Reservation not found for this deposit transaction." };
    }

    const alreadyPaid =
        txn.status === "paid" &&
        reservation.deposit?.status === "paid" &&
        String(reservation.deposit?.transactionRef || "") === String(txn.transactionRef);
    if (alreadyPaid) {
        return { alreadyProcessed: true, reservation };
    }

    const nowIso = new Date().toISOString();
    const provider = String(txn.provider || verificationResult.provider || "").toLowerCase();
    const providerLabel = provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : "Online Gateway";
    const providerPaymentId =
        verificationResult.providerPaymentId ||
        txn.providerPaymentId ||
        txn.providerOrderId ||
        txn.providerSessionId ||
        "";

    if (txn.status !== "paid") {
        txn.status = "paid";
        txn.providerPaymentId = providerPaymentId;
        txn.paidAt = nowIso;
        txn.updatedAt = nowIso;
        await txn.save();
    }

    const currentStatusLower = String(reservation.status || "").trim().toLowerCase();
    const wasExpired = currentStatusLower === "expired";
    const shouldConfirm = currentStatusLower === "pending payment" || currentStatusLower === "pending_payment" || currentStatusLower === "pending" || wasExpired;
    const nextStatus = shouldConfirm ? "Confirmed" : reservation.status;

    const depositUpdate = {
        ...(reservation.deposit?.toObject ? reservation.deposit.toObject() : (reservation.deposit || {})),
        required: true,
        amount: roundMoney(reservation.deposit?.amount || txn.amount),
        currency: reservation.deposit?.currency || txn.currency || "USD",
        status: "paid",
        paymentMethod: providerLabel,
        paymentProvider: provider,
        providerPaymentId,
        transactionRef: txn.transactionRef,
        holdExpiresAtUtc: "",
        paidAtUtc: nowIso,
    };

    const statusLog = {
        newStatus: `${nextStatus} (Deposit Paid · ${providerLabel})`,
        updatedByEmployeeName: "Online Payment",
        updatedAt: nowIso,
    };

    const setUpdate = {
        status: nextStatus,
        deposit: depositUpdate,
        updatedAt: nowIso,
    };
    if (wasExpired) {
        setUpdate.cancelreason = "";
    }

    const updatedReservation = typeof ReservationModel.findOneAndUpdate === "function"
        ? await ReservationModel.findOneAndUpdate(
            { _id: reservation._id, "deposit.status": { $ne: "paid" } },
            {
                $set: setUpdate,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        )
        : await ReservationModel.findByIdAndUpdate(
            reservation._id,
            {
                $set: setUpdate,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

    if (!updatedReservation) {
        return { alreadyProcessed: true, reservation };
    }

    if (Number(reservation.customerid) > 0) {
        await syncCustomerReservation(
            reservation,
            {
                status: nextStatus,
                deposit: depositUpdate,
                updatedAt: nowIso,
            },
            statusLog
        ).catch((syncErr) => {
            console.warn("Unable to sync paid deposit to CustomerDB reservation:", syncErr?.message || syncErr);
        });
    }

    if (ownerDbConnection) {
        try {
            Promise.resolve(
                notifyHostsOnReservationEvent({
                    owner,
                    reservation: updatedReservation,
                    ownerReservationId: updatedReservation._id,
                    eventType: "created",
                    ownerDbConnection,
                })
            ).catch((notifyErr) => {
                console.error("[Notification] Error notifying hosts after deposit paid:", notifyErr.message || notifyErr);
            });
        } catch (notifyErr) {
            console.error("[Notification] Sync error notifying hosts after deposit paid:", notifyErr.message || notifyErr);
        }
    }

    if (adminDb) {
        try {
            Promise.resolve(
                notifyOwnerOnReservationEvent({
                    owner,
                    reservation: updatedReservation,
                    ownerReservationId: updatedReservation._id,
                    eventType: "created",
                    adminDb,
                })
            ).catch((notifyErr) => {
                console.error("[Notification] Error notifying owner after deposit paid:", notifyErr.message || notifyErr);
            });
        } catch (notifyErr) {
            console.error("[Notification] Sync error notifying owner after deposit paid:", notifyErr.message || notifyErr);
        }
    }

    return { alreadyProcessed: false, reservation: updatedReservation };
}

/**
 * Finds and expires unpaid `pending_payment` reservations that exceeded `pendingPaymentHoldMinutes`.
 */
async function expireStalePendingPaymentReservations({ ownerDbConnection, nowDate = new Date() }) {
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);

    const candidates = await ReservationModel.find({
        "deposit.status": "pending_payment",
        status: { $in: ["Pending Payment", "Pending"] },
    }).lean();

    if (!candidates || candidates.length === 0) {
        return { expiredCount: 0 };
    }

    const branchIds = [...new Set(candidates.map((r) => Number(r.branchid)).filter((n) => Number.isFinite(n)))];
    const branchSettingsList = branchIds.length
        ? await BranchSettingModel.find({ branchid: { $in: branchIds } }).lean()
        : [];
    const holdMinutesByBranch = new Map();
    for (const bs of branchSettingsList) {
        const norm = resolveBranchReservationSettings(bs);
        holdMinutesByBranch.set(Number(bs.branchid), norm.pendingPaymentHoldMinutes || 15);
    }

    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    let expiredCount = 0;

    for (const resDoc of candidates) {
        let expiresAtMs = NaN;
        if (resDoc?.deposit?.holdExpiresAtUtc) {
            expiresAtMs = new Date(resDoc.deposit.holdExpiresAtUtc).getTime();
        } else if (resDoc?.createdAt) {
            const createdMs = new Date(resDoc.createdAt).getTime();
            const holdMins = holdMinutesByBranch.get(Number(resDoc.branchid)) || 15;
            if (Number.isFinite(createdMs)) {
                expiresAtMs = createdMs + holdMins * 60000;
            }
        }

        if (!Number.isFinite(expiresAtMs) || nowMs <= expiresAtMs) continue;

        const statusLog = {
            newStatus: "Expired",
            updatedByEmployeeName: "System Auto-Expiry",
            updatedAt: nowIso,
        };
        const updated = await ReservationModel.findOneAndUpdate(
            {
                _id: resDoc._id,
                "deposit.status": "pending_payment",
                status: { $in: ["Pending Payment", "Pending"] },
            },
            {
                $set: {
                    status: "Expired",
                    cancelreason: "Deposit payment window expired",
                    "deposit.holdExpiresAtUtc": "",
                    updatedAt: nowIso,
                },
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        if (!updated) continue;
        expiredCount += 1;

        if (Number(resDoc.customerid) > 0) {
            await syncCustomerReservation(
                resDoc,
                {
                    status: "Expired",
                    cancelreason: "Deposit payment window expired",
                    "deposit.holdExpiresAtUtc": "",
                    updatedAt: nowIso,
                },
                statusLog
            ).catch((syncErr) => {
                console.warn("Unable to sync expired hold to CustomerDB:", syncErr?.message || syncErr);
            });
        }
    }

    return { expiredCount };
}

/**
 * Verifies a branch Manager's 4-6 digit PIN for deposit waiver / override actions.
 */
async function verifyManagerPin({ ownerDbConnection, branchId, managerPin }) {
    if (!managerPin || !String(managerPin).trim()) {
        return { matched: false, message: "Manager PIN is required." };
    }
    const EmployeeModel = getOrCompile(ownerDbConnection, "Employee", Employee);
    const PayProfileModel = getOrCompile(ownerDbConnection, "EmployeePayProfile", EmployeePayProfile);

    const check = await verifyPinAgainstPeers(
        PayProfileModel,
        EmployeeModel,
        Number(branchId),
        String(managerPin).trim(),
        { managerOnly: true }
    );
    if (!check.matched) {
        return {
            matched: false,
            message: check.notManager
                ? "Only a Manager PIN is authorized to waive reservation deposits."
                : "Invalid Manager PIN.",
        };
    }

    const managerName = `${check.employee?.employeefirstname || ""} ${check.employee?.employeelastname || ""}`.trim() || "Manager";
    return {
        matched: true,
        managerName,
        employee: check.employee,
    };
}

/**
 * Computes net deposit deduction and balanceDue WITHOUT altering gross bill taxes or totalprice.
 */
function computeDepositDeductionSummary({ grossTotal = 0, paidDepositAmount = 0, branchSettingDoc = null }) {
    const gross = roundMoney(Math.max(0, Number(grossTotal) || 0));
    const paidDeposit = roundMoney(Math.max(0, Number(paidDepositAmount) || 0));
    const appliedAmount = roundMoney(Math.min(paidDeposit, gross));
    const balanceDue = roundMoney(Math.max(0, gross - appliedAmount));
    const excessAmount = roundMoney(Math.max(0, paidDeposit - gross));
    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const ifDepositExceedsBill = settings.ifDepositExceedsBill || "no_refund";
    return {
        grossTotal: gross,
        paidDepositAmount: paidDeposit,
        appliedAmount,
        balanceDue,
        excessAmount,
        ifDepositExceedsBill,
        requiresExcessRefund: excessAmount > 0 && ifDepositExceedsBill === "refund_difference",
    };
}

async function resolveLinkedReservationForDeposit({
    ownerDbConnection,
    orderDoc = null,
    branchId = null,
    tableIds = [],
}) {
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const numBranchId = Number(branchId ?? orderDoc?.branchid);
    if (!Number.isFinite(numBranchId)) return null;

    if (orderDoc?.linkedReservationId != null) {
        const byResId = await ReservationModel.findOne({
            branchid: numBranchId,
            reservationid: Number(orderDoc.linkedReservationId),
        }).lean();
        if (byResId) return byResId;
    }

    if (orderDoc?.orderno != null) {
        const byOrderNo = await ReservationModel.findOne({
            branchid: numBranchId,
            linkedOrderNo: Number(orderDoc.orderno),
            status: { $in: ["Seated", "Completed"] },
        }).lean();
        if (byOrderNo) return byOrderNo;
    }

    const cleanIds = [...new Set((tableIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    if (cleanIds.length > 0) {
        return ReservationModel.findOne({
            branchid: numBranchId,
            status: "Seated",
            $or: [
                { tableid: { $in: cleanIds } },
                { "assignedTables.tableid": { $in: cleanIds } },
            ],
        })
            .sort({ createdAt: -1 })
            .lean();
    }
    return null;
}

/**
 * Applies a Seated reservation's paid deposit to an Order doc (`linkedReservationId`, `reservationDepositApplied`, `balanceDue`).
 * Does NOT modify `orderDoc.totalprice` or taxes (tax is always computed on full bill first).
 */
async function applySeatedReservationDepositToOrder({
    ownerDbConnection,
    orderDoc,
    tableIds = [],
    branchSettingDoc = null,
    seatedReservations = null,
    persistOrder = false,
}) {
    if (!orderDoc) return { applied: false, reservation: null, summary: null };

    let targetRes = Array.isArray(seatedReservations) && seatedReservations.length > 0
        ? seatedReservations.find((r) => r?.deposit?.required && Number(r?.deposit?.amount) > 0 && r?.deposit?.status === "paid")
        : null;

    if (!targetRes) {
        targetRes = await resolveLinkedReservationForDeposit({
            ownerDbConnection,
            orderDoc,
            tableIds,
        });
    }

    const dep = targetRes?.deposit;
    const isUsableDeposit =
        targetRes &&
        dep?.required &&
        Number(dep.amount) > 0 &&
        (dep.status === "paid" ||
            (dep.status === "applied_to_bill" &&
                dep.appliedOrderNo != null &&
                orderDoc.orderno != null &&
                Number(dep.appliedOrderNo) === Number(orderDoc.orderno)));

    if (!isUsableDeposit) {
        return { applied: false, reservation: targetRes || null, summary: null };
    }

    let resolvedSettingDoc = branchSettingDoc;
    if (!resolvedSettingDoc && ownerDbConnection && orderDoc.branchid != null) {
        const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
        resolvedSettingDoc = await BranchSettingModel.findOne({ branchid: Number(orderDoc.branchid) }).lean().catch(() => null);
    }

    const summary = computeDepositDeductionSummary({
        grossTotal: orderDoc.totalprice,
        paidDepositAmount: dep.amount,
        branchSettingDoc: resolvedSettingDoc,
    });

    const existingSplitPaid = roundMoney(
        Number(orderDoc.giftCardPaidAmount || 0) + Number(orderDoc.walletPaidAmount || 0)
    );
    const remainingAfterDepositAndTenders = roundMoney(Math.max(0, summary.balanceDue - existingSplitPaid));

    orderDoc.linkedReservationId = Number(targetRes.reservationid);
    orderDoc.reservationDepositApplied = summary.appliedAmount;
    orderDoc.balanceDue = remainingAfterDepositAndTenders;
    if (existingSplitPaid > 0 || summary.appliedAmount > 0) {
        orderDoc.remainingPaidAmount = remainingAfterDepositAndTenders;
    }

    if (persistOrder && orderDoc._id && typeof orderDoc.save === "function") {
        await orderDoc.save();
    } else if (persistOrder && orderDoc._id) {
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        await OrderModel.updateOne(
            { _id: orderDoc._id },
            {
                $set: {
                    linkedReservationId: orderDoc.linkedReservationId,
                    reservationDepositApplied: orderDoc.reservationDepositApplied,
                    balanceDue: orderDoc.balanceDue,
                },
            }
        );
    }

    return {
        applied: true,
        reservation: targetRes,
        summary,
    };
}

/**
 * Recomputes `reservationDepositApplied` and `balanceDue` after an open unpaid order's bill changes.
 */
async function recomputeLinkedReservationDepositOnOrder({
    ownerDbConnection,
    orderDoc,
    branchSettingDoc = null,
}) {
    if (!orderDoc) return null;
    if (orderDoc.linkedReservationId == null && !(Number(orderDoc.reservationDepositApplied) > 0)) {
        return null;
    }
    const resDoc = await resolveLinkedReservationForDeposit({ ownerDbConnection, orderDoc });
    const paidDep = Number(resDoc?.deposit?.amount || orderDoc.reservationDepositApplied || 0);
    if (
        !resDoc ||
        !resDoc.deposit?.required ||
        !["paid", "applied_to_bill"].includes(String(resDoc.deposit?.status || "")) ||
        paidDep <= 0
    ) {
        return null;
    }
    return applySeatedReservationDepositToOrder({
        ownerDbConnection,
        orderDoc,
        branchSettingDoc,
        seatedReservations: [resDoc],
        persistOrder: false,
    });
}

/**
 * Transitions the linked reservation's deposit from `paid` -> `applied_to_bill` idempotently when the POS bill is paid.
 */
async function settleReservationDepositOnOrderPaid({
    ownerDbConnection,
    orderDoc,
    settledByName = "Cashier",
    branchSettingDoc = null,
}) {
    if (!ownerDbConnection || !orderDoc) {
        return { settled: false, alreadyApplied: false, reservation: null, summary: null };
    }

    const resDoc = await resolveLinkedReservationForDeposit({ ownerDbConnection, orderDoc });
    if (!resDoc || !resDoc.deposit?.required || !(Number(resDoc.deposit?.amount) > 0)) {
        return { settled: false, alreadyApplied: false, reservation: resDoc || null, summary: null };
    }

    let resolvedSettingDoc = branchSettingDoc;
    if (!resolvedSettingDoc && orderDoc.branchid != null) {
        const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
        resolvedSettingDoc = await BranchSettingModel.findOne({ branchid: Number(orderDoc.branchid) }).lean().catch(() => null);
    }

    const summary = computeDepositDeductionSummary({
        grossTotal: orderDoc.totalprice,
        paidDepositAmount: resDoc.deposit.amount,
        branchSettingDoc: resolvedSettingDoc,
    });

    if (
        resDoc.deposit.status === "applied_to_bill" &&
        Number(resDoc.deposit.appliedOrderNo) === Number(orderDoc.orderno)
    ) {
        return { settled: false, alreadyApplied: true, reservation: resDoc, summary };
    }
    if (resDoc.deposit.status !== "paid") {
        return { settled: false, alreadyApplied: false, reservation: resDoc, summary };
    }

    const nowIso = new Date().toISOString();
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const statusLog = {
        newStatus: `${resDoc.status} (Deposit Applied to Order #${orderDoc.orderno})`,
        updatedByEmployeeName: settledByName || "Cashier",
        updatedAt: nowIso,
    };
    const depositPatch = {
        ...resDoc.deposit,
        status: "applied_to_bill",
        appliedOrderNo: Number(orderDoc.orderno),
        appliedAmount: summary.appliedAmount,
        appliedAtUtc: nowIso,
    };

    const updatedRes = await ReservationModel.findOneAndUpdate(
        { _id: resDoc._id, "deposit.status": "paid" },
        {
            $set: {
                linkedOrderNo: Number(orderDoc.orderno),
                deposit: depositPatch,
                updatedAt: nowIso,
            },
            $push: { statusLogs: statusLog },
        },
        { new: true }
    );

    if (!updatedRes) {
        return { settled: false, alreadyApplied: true, reservation: resDoc, summary };
    }

    if (Number(resDoc.customerid) > 0) {
        await syncCustomerReservation(
            resDoc,
            {
                linkedOrderNo: Number(orderDoc.orderno),
                deposit: depositPatch,
                updatedAt: nowIso,
            },
            statusLog
        ).catch((syncErr) => {
            console.warn("Unable to sync applied_to_bill to CustomerDB reservation:", syncErr?.message || syncErr);
        });
    }

    return {
        settled: true,
        alreadyApplied: false,
        reservation: updatedRes,
        summary,
    };
}

const formatRefundTypeLabel = (refundType = "", policySnapshot = {}) => {
    switch (refundType) {
        case "full_auto":
            return `100% Free Cancellation (>= ${policySnapshot?.freeCancellationHoursBefore ?? 24}h before)`;
        case "partial_policy":
            return `${policySnapshot?.partialRefundPercent ?? 50}% Partial Refund (>= ${policySnapshot?.partialRefundHoursBefore ?? 4}h before)`;
        case "manager_override":
            return "Manager Goodwill Override Refund";
        case "forfeited":
            return "Non-Refundable / Forfeited";
        default:
            return refundType || "";
    }
};

/**
 * Resolves the UTC epoch milliseconds of a reservation's slot start from `slotStartUtc`
 * (or fallback `reservationdate` + `reservationtime` in `timezone`). Always UTC-based.
 */
function resolveReservationSlotStartMs(reservation = {}) {
    if (reservation?.slotStartUtc) {
        const parsed = Date.parse(reservation.slotStartUtc);
        if (Number.isFinite(parsed)) return parsed;
    }
    if (reservation?.reservationdate && reservation?.reservationtime) {
        const computed = computeSlotWindow({
            dateStr: reservation.reservationdate,
            timeStr: reservation.reservationtime,
            timezone: reservation.timezone || "UTC",
            durationMinutes: Number(reservation.durationMinutes) || 90,
            bufferMinutes: Number(reservation.bufferMinutes) || 15,
            allowPast: true,
        });
        if (computed?.valid && computed.startUtc) {
            const parsed = Date.parse(computed.startUtc);
            if (Number.isFinite(parsed)) return parsed;
        }
    }
    return NaN;
}

/**
 * Evaluates policy-based (or Manager PIN Override) refund eligibility & amount for a reservation.
 */
function evaluateCancellationRefundPolicy({
    reservation,
    nowDate = new Date(),
    isManagerOverride = false,
    overrideAmount = null,
}) {
    const dep = reservation?.deposit || {};
    const paidAmount = roundMoney(Math.max(0, Number(dep.amount) || 0));
    const alreadyRefunded = roundMoney(Math.max(0, Number(dep.refundedAmount) || 0));
    const remainingRefundable = roundMoney(Math.max(0, paidAmount - alreadyRefunded));
    const currency = String(dep.currency || "USD").toUpperCase();
    const policySnapshot = dep.policySnapshot || {
        freeCancellationHoursBefore: 24,
        partialRefundHoursBefore: 4,
        partialRefundPercent: 50,
        forfeitOnNoShow: true,
    };

    const freeHours = Math.max(0, Number(policySnapshot.freeCancellationHoursBefore ?? 24) || 0);
    const partialHours = Math.max(0, Number(policySnapshot.partialRefundHoursBefore ?? 4) || 0);
    const partialPercent = Math.min(100, Math.max(0, Number(policySnapshot.partialRefundPercent ?? 0) || 0));

    const slotStartMs = resolveReservationSlotStartMs(reservation);
    const hoursBeforeSlot = Number.isFinite(slotStartMs)
        ? roundMoney((slotStartMs - nowDate.getTime()) / 3600000)
        : 0;

    let policyRefundPercent = 0;
    let policyRefundType = "forfeited";
    if (hoursBeforeSlot >= freeHours) {
        policyRefundPercent = 100;
        policyRefundType = "full_auto";
    } else if (partialPercent > 0 && hoursBeforeSlot >= partialHours) {
        policyRefundPercent = partialPercent;
        policyRefundType = "partial_policy";
    }

    const policyRefundAmount = roundMoney(Math.min(remainingRefundable, paidAmount * (policyRefundPercent / 100)));
    const depStatus = String(dep.status || "not_required");
    const isOnlineGateway = Boolean(
        dep.providerPaymentId &&
        ["razorpay", "stripe", "paypal"].includes(String(dep.paymentProvider || "").toLowerCase())
    );

    const isRefundableDeposit = Boolean(
        dep.required &&
        paidAmount > 0 &&
        ["paid", "partially_refunded", "forfeited"].includes(depStatus) &&
        remainingRefundable > 0
    );

    let refundAmount = policyRefundAmount;
    let refundPercent = policyRefundPercent;
    let refundType = policyRefundType;

    if (isManagerOverride) {
        const hasExplicitAmount =
            overrideAmount !== null && overrideAmount !== undefined && String(overrideAmount).trim() !== "";
        const numericRequested = hasExplicitAmount ? Number(overrideAmount) : remainingRefundable;
        const clamped = Number.isFinite(numericRequested)
            ? Math.min(remainingRefundable, Math.max(0, numericRequested))
            : remainingRefundable;
        refundAmount = roundMoney(clamped);
        refundPercent = paidAmount > 0 ? roundMoney((refundAmount / paidAmount) * 100) : 0;
        refundType = "manager_override";
    }

    return {
        depositRequired: Boolean(dep.required),
        depositStatus: depStatus,
        isRefundableDeposit,
        paidAmount,
        alreadyRefunded,
        remainingRefundable,
        currency,
        hoursBeforeSlot,
        policySnapshot,
        policyRefundPercent,
        policyRefundType,
        policyRefundAmount,
        refundPercent,
        refundAmount,
        refundType,
        isManagerOverride: Boolean(isManagerOverride),
        isOnlineGateway,
        paymentMethod: dep.paymentMethod || "",
        paymentProvider: dep.paymentProvider || "",
        refundDestination: "wallet",
        willForfeit: Boolean(dep.required && depStatus === "paid" && refundAmount <= 0),
    };
}

/**
 * Resolves the customer's email address from OwnerDB `Customer` or CustomerDB `Customer`.
 */
async function resolveCustomerEmailForReservation({ ownerDbConnection, customerDb = null, reservation }) {
    try {
        if (ownerDbConnection) {
            const OwnerCustomerModel = getOrCompile(ownerDbConnection, "OwnerCustomer", OwnerCustomerSchema);
            const digits = String(reservation?.phone || "").replace(/\D/g, "");
            const orList = [];
            if (Number(reservation?.customerid) > 0) orList.push({ customerid: Number(reservation.customerid) });
            if (reservation?.phone) orList.push({ phone: String(reservation.phone).trim() });
            if (digits.length >= 7) orList.push({ phone: new RegExp(`${digits.slice(-10)}$`) });
            if (orList.length > 0) {
                const match = await OwnerCustomerModel.findOne({ $or: orList }).select("email").lean();
                if (match?.email && String(match.email).includes("@")) return String(match.email).trim();
            }
        }
        let resolvedCustDb = customerDb;
        if (!resolvedCustDb && Number(reservation?.customerid) > 0) {
            await connectCustomerDB();
            resolvedCustDb = getCustomerDBConnection();
        }
        if (resolvedCustDb && Number(reservation?.customerid) > 0) {
            const cust = await CustomerModel(resolvedCustDb)
                .findOne({ customerid: Number(reservation.customerid) })
                .select("email")
                .lean();
            if (cust?.email && String(cust.email).includes("@")) return String(cust.email).trim();
        }
    } catch {
        // Non-fatal email lookup
    }
    return "";
}

/**
 * Sends guest cancellation / no-show / refund email + FCM push notification (never throws).
 */
async function dispatchReservationCancelRefundNotifications({
    owner,
    ownerDbConnection,
    customerDb = null,
    reservation,
    customerReservation = null,
    statusLabel = "Cancelled",
    cancellationReason = "",
    notifyPush = true,
}) {
    if (!reservation) return;

    try {
        const dep = reservation.deposit || {};
        let branchDoc = null;
        if (ownerDbConnection && reservation.branchid != null) {
            const BranchModel = getOrCompile(ownerDbConnection, "Branches", Branch);
            branchDoc = await BranchModel.findOne({ branchid: Number(reservation.branchid) })
                .select("currency currencysymbol decimal branchname")
                .lean()
                .catch(() => null);
        }
        const curSym = branchDoc?.currencysymbol || (dep.currency ? `${dep.currency} ` : "$");
        const dec = branchDoc?.decimal ?? 2;
        const paidAmt = roundMoney(Number(dep.amount) || 0);
        const refundedAmt = roundMoney(Number(dep.refundedAmount) || 0);

        const toEmail = await resolveCustomerEmailForReservation({
            ownerDbConnection,
            customerDb,
            reservation,
        });

        if (toEmail) {
            await sendReservationCancellationRefundEmail({
                to: toEmail,
                customerName: reservation.customername || "Guest",
                businessName: reservation.businessname || owner?.businessname || "Restaurant",
                branchName: reservation.branchname || branchDoc?.branchname || "",
                reservationNo: String(reservation.reservationid || ""),
                reservationDate: reservation.reservationdate || "",
                reservationTime: reservation.reservationtime || "",
                statusLabel,
                cancellationReason: cancellationReason || reservation.cancelreason || "",
                depositAmountLabel: paidAmt > 0 ? formatDepositCurrency(paidAmt, curSym, dec) : "",
                refundAmountLabel: refundedAmt > 0 ? formatDepositCurrency(refundedAmt, curSym, dec) : "",
                refundTypeLabel: formatRefundTypeLabel(dep.refundType, dep.policySnapshot),
                refundMethod: dep.refundMethod || "",
                refundStatus: dep.refundStatus || "",
                providerRefundId: dep.providerRefundId || "",
            });
        }
    } catch (emailErr) {
        console.warn("[ReservationEmail] Error sending cancellation/refund email:", emailErr?.message || emailErr);
    }

    if (notifyPush) {
        try {
            await notifyCustomerOnReservationStatusUpdate({
                reservation,
                customerReservation,
                status: statusLabel,
                reason: cancellationReason || reservation.cancelreason || "",
                owner,
                ownerDbConnection,
                customerDb,
            });
        } catch (pushErr) {
            console.warn("[ReservationPush] Error notifying customer on cancel/refund:", pushErr?.message || pushErr);
        }
    }
}

/**
 * Executes a gateway or cash/manual desk refund against `reservation.deposit`, records Cash Out in open POS shifts
 * and PaymentTransaction refund entries, and returns the deposit subdoc patch without mutating Reservation status itself.
 */
async function executeDepositRefundTransaction({
    owner,
    ownerDbConnection,
    adminDb = null,
    req = null,
    reservation,
    refundAmount = 0,
    refundType = "full_auto",
    refundReason = "",
    actorName = "Owner",
    nowDate = new Date(),
}) {
    const existingDep =
        reservation?.deposit && typeof reservation.deposit.toObject === "function"
            ? reservation.deposit.toObject()
            : { ...(reservation?.deposit || {}) };
    const totalPaid = roundMoney(Math.max(0, Number(existingDep.amount) || 0));
    const prevRefunded = roundMoney(Math.max(0, Number(existingDep.refundedAmount) || 0));
    const remaining = roundMoney(Math.max(0, totalPaid - prevRefunded));
    const effectiveRefund = roundMoney(Math.min(remaining, Math.max(0, Number(refundAmount) || 0)));
    const nowIso = nowDate.toISOString();
    const numericOwnerId = Number(owner?.ownerid ?? reservation?.ownerid);

    if (effectiveRefund <= 0) {
        const depositPatch = {
            ...existingDep,
            status: prevRefunded > 0 ? existingDep.status : "forfeited",
            refundedAmount: prevRefunded,
            refundType: prevRefunded > 0 ? existingDep.refundType : (refundType || "forfeited"),
            refundMethod: prevRefunded > 0 ? existingDep.refundMethod : "None (Forfeited)",
            refundStatus: prevRefunded > 0 ? (existingDep.refundStatus || "succeeded") : "",
            refundError: "",
            refundReason: refundReason || existingDep.refundReason || "Deposit forfeited per policy",
            refundedByName: actorName || existingDep.refundedByName || "System",
            refundedAtUtc: nowIso,
        };
        return {
            ok: true,
            refundExecuted: false,
            refundFailed: false,
            effectiveRefund: 0,
            depositPatch,
        };
    }

    // Primary policy: Transfer reservation deposit refund directly into Customer Wallet ("deposit_refund", never expires).
    // Falls back to Payment Gateway / Cash Drawer refund only if no customer phone/account resolves.
    try {
        const { creditRefundAmountToWalletAtomic } = require("./cashbackValidator");
        const walletCreditRes = await creditRefundAmountToWalletAtomic({
            ownerDbConnection,
            ownerId: numericOwnerId,
            businessId: Number(reservation.businessid),
            branchId: Number(reservation.branchid),
            currency: existingDep.currency || "",
            customerid: reservation.customerid ?? null,
            customername: reservation.customername || "",
            customerphone: reservation.phone || reservation.customerphone || "",
            amountToCredit: effectiveRefund,
            type: "deposit_refund",
            reservationId: String(reservation._id || ""),
            reservationno: reservation.reservationid ?? null,
            channel: reservation.reservationtype || "",
            reason: refundReason || `Reservation #${reservation.reservationid} deposit refund to Wallet`,
            employeeId: req?.user?.employeeid ?? null,
            employeeName: actorName || "System",
        });

        if (walletCreditRes?.credited && walletCreditRes.amountCredited > 0) {
            const newTotalRefunded = roundMoney(prevRefunded + effectiveRefund);
            const nextDepStatus = newTotalRefunded >= totalPaid ? "refunded" : "partially_refunded";
            const refundMethod = "User Wallet";

            if (req && adminDb) {
                await logAuditEvent(req, {
                    action: refundType === "manager_override"
                        ? "RESERVATION_DEPOSIT_OVERRIDE_WALLET_REFUND"
                        : "RESERVATION_DEPOSIT_WALLET_REFUND",
                    category: "System",
                    description: `Credited ${existingDep.currency || ""} ${effectiveRefund.toFixed(2)} (${refundMethod}) for Reservation #${reservation.reservationid}`,
                    targetResource: {
                        resourceType: "TableReservation",
                        resourceId: String(reservation._id || reservation.reservationid),
                        resourceName: `Reservation #${reservation.reservationid}`,
                    },
                    changes: {
                        after: {
                            refundAmount: effectiveRefund,
                            refundType,
                            refundMethod,
                            walletAccountId: walletCreditRes.accountId,
                            walletLedgerId: walletCreditRes.ledgerId,
                            reason: refundReason,
                            refundedBy: actorName,
                        },
                    },
                }).catch(() => {});
            }

            return {
                ok: true,
                refundExecuted: true,
                refundFailed: false,
                refundedToWallet: true,
                effectiveRefund,
                providerRefundId: "",
                depositPatch: {
                    ...existingDep,
                    status: nextDepStatus,
                    refundedAmount: newTotalRefunded,
                    pendingRefundAmount: 0,
                    refundType,
                    refundMethod,
                    refundStatus: "succeeded",
                    refundError: "",
                    providerRefundId: "",
                    refundReason: refundReason || existingDep.refundReason || "",
                    refundedByName: actorName || "System",
                    refundedAtUtc: nowIso,
                },
            };
        }
    } catch (walletRefundErr) {
        console.error(
            `[ReservationDeposit] Wallet refund credit failed for Reservation #${reservation?.reservationid}:`,
            walletRefundErr?.message || walletRefundErr
        );
    }

    const isOnlineGateway = Boolean(
        existingDep.providerPaymentId &&
        ["razorpay", "stripe", "paypal"].includes(String(existingDep.paymentProvider || "").toLowerCase())
    );

    if (isOnlineGateway) {
        const GatewayModel = getOrCompile(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const gatewayDoc = await GatewayModel.findOne({
            ownerid: numericOwnerId,
            businessid: Number(reservation.businessid),
        }).lean();

        const provider = String(existingDep.paymentProvider || "").toLowerCase();
        const providerLabel = provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : "Gateway";
        let gwRes;
        try {
            if (!gatewayDoc) {
                throw new Error("Business payment gateway configuration not found.");
            }
            gwRes = await issueGatewayRefund({
                gatewayDoc,
                provider,
                providerPaymentId: existingDep.providerPaymentId,
                amount: effectiveRefund,
                currency: existingDep.currency || "USD",
                reason: refundReason || `Reservation #${reservation.reservationid} refund`,
            });
            if (gwRes?.status === "failed") {
                throw new Error(`${providerLabel} returned failed refund status.`);
            }
        } catch (gwErr) {
            const errMsg = gwErr?.message || "Payment gateway refund failed.";
            const failedPatch = {
                ...existingDep,
                refundType,
                pendingRefundAmount: effectiveRefund,
                refundMethod: `Online Gateway (${providerLabel})`,
                refundStatus: "failed",
                refundError: errMsg,
                refundReason: refundReason || existingDep.refundReason || "",
                refundedByName: actorName || "System",
            };
            return {
                ok: false,
                refundExecuted: false,
                refundFailed: true,
                errorMessage: errMsg,
                effectiveRefund,
                depositPatch: failedPatch,
            };
        }

        const newTotalRefunded = roundMoney(prevRefunded + effectiveRefund);
        const nextDepStatus = newTotalRefunded >= totalPaid ? "refunded" : "partially_refunded";
        const resolvedGwRefundStatus = gwRes?.status === "pending" ? "pending" : "succeeded";

        if (existingDep.transactionRef) {
            try {
                const PaymentTransactionModel = getOrCompile(
                    ownerDbConnection,
                    "PaymentTransaction",
                    PaymentTransactionSchema
                );
                const txn = await PaymentTransactionModel.findOne({
                    ownerid: numericOwnerId,
                    transactionRef: existingDep.transactionRef,
                });
                if (txn) {
                    txn.refundedTotal = roundMoney(Number(txn.refundedTotal || 0) + effectiveRefund);
                    txn.status = txn.refundedTotal >= Number(txn.amount || 0) ? "refunded" : "partially_refunded";
                    txn.refunds = Array.isArray(txn.refunds) ? txn.refunds : [];
                    txn.refunds.push({
                        refundId: `RFD-${Date.now().toString(36).toUpperCase()}`,
                        providerRefundId: gwRes?.providerRefundId || "",
                        amount: effectiveRefund,
                        reason: refundReason || `Reservation #${reservation.reservationid} refund`,
                        status: gwRes?.status || "succeeded",
                        refundedBy: actorName || "System",
                        refundedAt: nowIso,
                    });
                    txn.updatedAt = nowIso;
                    await txn.save();
                }
            } catch (txnErr) {
                console.warn("Unable to mirror deposit refund to PaymentTransaction:", txnErr?.message || txnErr);
            }
        }

        return {
            ok: true,
            refundExecuted: true,
            refundFailed: false,
            effectiveRefund,
            providerRefundId: gwRes?.providerRefundId || "",
            depositPatch: {
                ...existingDep,
                status: nextDepStatus,
                refundedAmount: newTotalRefunded,
                pendingRefundAmount: 0,
                refundType,
                refundMethod: `Online Gateway (${providerLabel})`,
                refundStatus: resolvedGwRefundStatus,
                refundError: "",
                providerRefundId: gwRes?.providerRefundId || existingDep.providerRefundId || "",
                refundReason: refundReason || existingDep.refundReason || "",
                refundedByName: actorName || "System",
                refundedAtUtc: nowIso,
            },
        };
    }

    // Cash or Desk Card manual refund path
    const newTotalRefunded = roundMoney(prevRefunded + effectiveRefund);
    const nextDepStatus = newTotalRefunded >= totalPaid ? "refunded" : "partially_refunded";
    const isCardDesk = String(existingDep.paymentMethod || "").trim().toLowerCase() === "card";
    const refundMethod = isCardDesk ? "Card / Manual Desk Refund" : "Cash / Manual Desk Refund";

    if (!isCardDesk) {
        await recordCashDepositShiftMovement({
            ownerDbConnection,
            ownerId: numericOwnerId,
            branchId: Number(reservation.branchid),
            type: "CASH_OUT",
            amount: effectiveRefund,
            reason: `Deposit Refund - Reservation #${reservation.reservationid}${refundReason ? ` (${refundReason})` : ""}`,
            actorName: actorName || "Host",
            nowIso,
        });
    }

    if (req && adminDb) {
        await logAuditEvent(req, {
            action: refundType === "manager_override"
                ? "RESERVATION_DEPOSIT_OVERRIDE_REFUND"
                : "RESERVATION_DEPOSIT_DESK_REFUND",
            category: "System",
            description: `Refunded ${existingDep.currency || ""} ${effectiveRefund.toFixed(2)} (${refundMethod}) for Reservation #${reservation.reservationid}`,
            targetResource: {
                resourceType: "TableReservation",
                resourceId: String(reservation._id || reservation.reservationid),
                resourceName: `Reservation #${reservation.reservationid}`,
            },
            changes: {
                after: {
                    refundAmount: effectiveRefund,
                    refundType,
                    refundMethod,
                    reason: refundReason,
                    refundedBy: actorName,
                },
            },
        }).catch(() => {});
    }

    return {
        ok: true,
        refundExecuted: true,
        refundFailed: false,
        effectiveRefund,
        providerRefundId: "",
        depositPatch: {
            ...existingDep,
            status: nextDepStatus,
            refundedAmount: newTotalRefunded,
            refundType,
            refundMethod,
            refundStatus: "succeeded",
            refundError: "",
            refundReason: refundReason || existingDep.refundReason || "",
            refundedByName: actorName || "System",
            refundedAtUtc: nowIso,
        },
    };
}

/**
 * Handles reservation deposit evaluation & automated/override refund during Cancel or Reject flows.
 */
async function processReservationCancellationOrRejection({
    owner,
    ownerDbConnection,
    adminDb = null,
    req = null,
    reservation,
    actorName = "Customer",
    cancellationReason = "",
    managerPin = "",
    overrideReason = "",
    overrideAmount = null,
    isManagerOverride = false,
    nowDate = new Date(),
}) {
    const existingDep =
        reservation?.deposit && typeof reservation.deposit.toObject === "function"
            ? reservation.deposit.toObject()
            : { ...(reservation?.deposit || {}) };
    const depStatus = String(existingDep.status || "not_required");

    if (depStatus === "pending_payment") {
        return {
            ok: true,
            depositPatch: {
                ...existingDep,
                holdExpiresAtUtc: "",
            },
            evaluation: evaluateCancellationRefundPolicy({ reservation, nowDate }),
            refundResult: null,
            effectiveActorName: actorName,
        };
    }

    if (!existingDep.required || !(Number(existingDep.amount) > 0) || depStatus !== "paid") {
        return {
            ok: true,
            depositPatch: null,
            evaluation: evaluateCancellationRefundPolicy({ reservation, nowDate }),
            refundResult: null,
            effectiveActorName: actorName,
        };
    }

    let effectiveActorName = actorName;
    if (isManagerOverride) {
        const cleanReason = String(overrideReason || cancellationReason || "").trim();
        if (!managerPin || !String(managerPin).trim()) {
            return { ok: false, errorStatus: 400, errorMessage: "Manager PIN is required for override refund." };
        }
        if (!cleanReason) {
            return { ok: false, errorStatus: 400, errorMessage: "Reason is required for Manager override refund." };
        }
        const pinCheck = await verifyManagerPin({
            ownerDbConnection,
            branchId: Number(reservation.branchid),
            managerPin,
        });
        if (!pinCheck.matched) {
            return { ok: false, errorStatus: 403, errorMessage: pinCheck.message || "Invalid Manager PIN." };
        }
        effectiveActorName = `${actorName} (Override: ${pinCheck.managerName})`;
    }

    const evaluation = evaluateCancellationRefundPolicy({
        reservation,
        nowDate,
        isManagerOverride,
        overrideAmount,
    });

    const resolvedReason =
        String(overrideReason || cancellationReason || "").trim() ||
        (evaluation.refundAmount > 0 ? "Policy cancellation refund" : "Late cancellation forfeiture");

    const refundResult = await executeDepositRefundTransaction({
        owner,
        ownerDbConnection,
        adminDb,
        req,
        reservation,
        refundAmount: evaluation.refundAmount,
        refundType: evaluation.refundType,
        refundReason: resolvedReason,
        actorName: effectiveActorName,
        nowDate,
    });

    if (isManagerOverride && req && adminDb) {
        await logAuditEvent(req, {
            action: "RESERVATION_DEPOSIT_MANAGER_OVERRIDE",
            category: "Security",
            description: `Manager override refund (${evaluation.currency} ${evaluation.refundAmount.toFixed(2)}) by ${effectiveActorName} on Reservation #${reservation.reservationid}`,
            targetResource: {
                resourceType: "TableReservation",
                resourceId: String(reservation._id || reservation.reservationid),
                resourceName: `Reservation #${reservation.reservationid}`,
            },
            changes: {
                after: {
                    policyPercent: evaluation.policyRefundPercent,
                    overrideRefundAmount: evaluation.refundAmount,
                    refundStatus: refundResult.depositPatch?.refundStatus,
                    reason: resolvedReason,
                },
            },
        }).catch(() => {});
    }

    return {
        ok: true,
        depositPatch: refundResult.depositPatch,
        evaluation,
        refundResult,
        effectiveActorName,
    };
}

/**
 * Handles No-Show deposit forfeiture (or refund if branch `policySnapshot.forfeitOnNoShow === false`).
 */
async function processNoShowDepositForfeiture({
    owner,
    ownerDbConnection,
    adminDb = null,
    req = null,
    reservation,
    actorName = "Host",
    nowDate = new Date(),
}) {
    const existingDep =
        reservation?.deposit && typeof reservation.deposit.toObject === "function"
            ? reservation.deposit.toObject()
            : { ...(reservation?.deposit || {}) };
    const depStatus = String(existingDep.status || "not_required");

    if (depStatus === "pending_payment") {
        return {
            ok: true,
            depositPatch: {
                ...existingDep,
                holdExpiresAtUtc: "",
            },
            refundResult: null,
        };
    }

    if (!existingDep.required || !(Number(existingDep.amount) > 0) || depStatus !== "paid") {
        return { ok: true, depositPatch: null, refundResult: null };
    }

    const nowIso = nowDate.toISOString();
    const shouldForfeit = existingDep.policySnapshot?.forfeitOnNoShow !== false;
    if (shouldForfeit) {
        return {
            ok: true,
            forfeited: true,
            refundResult: null,
            depositPatch: {
                ...existingDep,
                status: "forfeited",
                refundedAmount: 0,
                refundType: "forfeited",
                refundMethod: "None (No-Show Forfeited)",
                refundStatus: "",
                refundError: "",
                refundReason: "No-Show deposit forfeited",
                refundedByName: actorName || "Host",
                refundedAtUtc: nowIso,
            },
        };
    }

    const paidAmount = roundMoney(Number(existingDep.amount) || 0);
    const refundResult = await executeDepositRefundTransaction({
        owner,
        ownerDbConnection,
        adminDb,
        req,
        reservation,
        refundAmount: paidAmount,
        refundType: "full_auto",
        refundReason: "No-Show refund (forfeitOnNoShow disabled)",
        actorName,
        nowDate,
    });

    return {
        ok: true,
        forfeited: false,
        refundResult,
        depositPatch: refundResult.depositPatch,
    };
}

/**
 * Issues a standalone Manager Override refund OR retries a failed gateway refund on an already-cancelled /
 * no-show / paid reservation deposit. Updates OwnerDB + CustomerDB atomically and notifies the guest.
 */
async function issueReservationDepositRefund({
    owner,
    ownerDbConnection,
    adminDb = null,
    req = null,
    reservation,
    amount = null,
    managerPin = "",
    reason = "",
    actorName = "Owner",
    isRetry = false,
    nowDate = new Date(),
}) {
    if (!reservation) return { errorStatus: 404, errorMessage: "Reservation not found." };
    const releaseLock = await acquireReservationLock(reservation._id || reservation.reservationid);
    try {
        const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
        const freshRes = reservation._id && typeof ReservationModel?.findById === "function"
            ? await ReservationModel.findById(reservation._id).lean()
            : null;
        const activeReservation = freshRes || reservation;

        const existingDep =
            activeReservation.deposit && typeof activeReservation.deposit.toObject === "function"
                ? activeReservation.deposit.toObject()
                : { ...(activeReservation.deposit || {}) };

        if (!existingDep.required || !(Number(existingDep.amount) > 0)) {
            return { errorStatus: 400, errorMessage: "No paid booking deposit exists on this reservation." };
        }

        const paidAmount = roundMoney(Number(existingDep.amount) || 0);
        const alreadyRefunded = roundMoney(Number(existingDep.refundedAmount) || 0);
        const remaining = roundMoney(Math.max(0, paidAmount - alreadyRefunded));

        if (existingDep.status === "applied_to_bill") {
            return { errorStatus: 400, errorMessage: "Deposit was already applied to a POS bill and cannot be refunded here." };
        }
        if (remaining <= 0 || existingDep.status === "refunded") {
            return { errorStatus: 400, errorMessage: "Reservation deposit has already been fully refunded." };
        }

        let effectiveActor = actorName;
        let resolvedType = isRetry && existingDep.refundType ? existingDep.refundType : "manager_override";
        let targetAmount = remaining;

        if (isRetry) {
            if (existingDep.refundStatus !== "failed") {
                return { errorStatus: 400, errorMessage: "Only failed deposit refunds can be retried without manager override." };
            }
            const storedPending = Number(existingDep.pendingRefundAmount) || 0;
            const pctFallback = existingDep.refundType === "partial_policy"
                ? roundMoney(paidAmount * (Math.min(100, Math.max(0, Number(existingDep.policySnapshot?.partialRefundPercent ?? 50))) / 100))
                : remaining;
            targetAmount = amount != null && amount !== ""
                ? roundMoney(Math.min(remaining, Math.max(0, Number(amount) || 0)))
                : (storedPending > 0 ? roundMoney(Math.min(remaining, storedPending)) : roundMoney(Math.min(remaining, pctFallback)));
            resolvedType = existingDep.refundType || "full_auto";
        } else {
            if (!managerPin || !String(managerPin).trim()) {
                return { errorStatus: 400, errorMessage: "Manager PIN is required to issue a deposit refund override." };
            }
            const cleanReason = String(reason || "").trim();
            if (!cleanReason) {
                return { errorStatus: 400, errorMessage: "Reason is required to issue a deposit refund override." };
            }
            const pinCheck = await verifyManagerPin({
                ownerDbConnection,
                branchId: Number(activeReservation.branchid),
                managerPin,
            });
            if (!pinCheck.matched) {
                return { errorStatus: 403, errorMessage: pinCheck.message || "Invalid Manager PIN." };
            }
            effectiveActor = `${actorName} (${pinCheck.managerName})`;
            const reqAmt = amount !== null && amount !== undefined && String(amount).trim() !== ""
                ? Number(amount)
                : remaining;
            if (!Number.isFinite(reqAmt) || reqAmt <= 0) {
                return { errorStatus: 400, errorMessage: "Valid positive refund amount is required." };
            }
            targetAmount = roundMoney(Math.min(remaining, reqAmt));
        }

        const cleanReason = String(reason || existingDep.refundReason || (isRetry ? "Retry failed deposit refund" : "Manager goodwill refund")).trim();
        const refundResult = await executeDepositRefundTransaction({
            owner,
            ownerDbConnection,
            adminDb,
            req,
            reservation: activeReservation,
            refundAmount: targetAmount,
            refundType: resolvedType,
            refundReason: cleanReason,
            actorName: effectiveActor,
            nowDate,
        });

        const nowIso = nowDate.toISOString();
        const statusLog = refundResult.refundFailed
            ? {
                newStatus: `${activeReservation.status} (Deposit Refund Failed: ${refundResult.errorMessage})`,
                updatedByEmployeeName: effectiveActor,
                updatedAt: nowIso,
            }
            : {
                newStatus: `${activeReservation.status} (Deposit Refunded ${existingDep.currency || ""} ${refundResult.effectiveRefund.toFixed(2)})`,
                updatedByEmployeeName: effectiveActor,
                updatedAt: nowIso,
            };

        const updatedReservation = await ReservationModel.findByIdAndUpdate(
            activeReservation._id,
            {
                $set: {
                    deposit: refundResult.depositPatch,
                    updatedAt: nowIso,
                },
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        let updatedCustomerReservation = null;
        if (Number(activeReservation.customerid) > 0) {
            updatedCustomerReservation = await syncCustomerReservation(
                activeReservation,
                {
                    deposit: refundResult.depositPatch,
                    updatedAt: nowIso,
                },
                statusLog
            ).catch((syncErr) => {
                console.warn("Unable to sync deposit refund to CustomerDB:", syncErr?.message || syncErr);
                return null;
            });
        }

        if (refundResult.refundFailed) {
            return {
                errorStatus: 502,
                errorMessage: refundResult.errorMessage || "Payment gateway refund failed.",
                refundFailed: true,
                reservation: updatedReservation,
            };
        }

        await dispatchReservationCancelRefundNotifications({
            owner,
            ownerDbConnection,
            reservation: updatedReservation || activeReservation,
            customerReservation: updatedCustomerReservation,
            statusLabel: updatedReservation?.status || activeReservation.status || "Cancelled",
            cancellationReason: cleanReason,
            notifyPush: true,
        });

        return {
            status: 200,
            message: "Reservation deposit refund processed successfully.",
            reservation: updatedReservation,
            refundResult,
        };
    } finally {
        releaseLock();
    }
}

/**
 * Reverts a reservation deposit from `applied_to_bill` back to `paid` if the linked unpaid POS order
 * is cancelled/voided before payment (Phase 5.2 Reversal Safety). Syncs OwnerDB and CustomerDB.
 */
async function revertAppliedReservationDepositOnOrderVoid({
    ownerDbConnection,
    orderDoc,
    revertedByName = "Manager",
    reason = "Order voided before payment",
    nowDate = new Date(),
}) {
    if (!ownerDbConnection || !orderDoc) {
        return { reverted: false, reservation: null };
    }

    const numericOrderNo = orderDoc.orderno != null ? Number(orderDoc.orderno) : null;
    const linkedResId = orderDoc.linkedReservationId != null ? Number(orderDoc.linkedReservationId) : null;
    if (numericOrderNo == null && linkedResId == null) {
        return { reverted: false, reservation: null };
    }

    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const orClauses = [];
    if (numericOrderNo != null) {
        orClauses.push({ "deposit.appliedOrderNo": numericOrderNo });
        orClauses.push({ linkedOrderNo: numericOrderNo });
    }
    if (linkedResId != null) orClauses.push({ reservationid: linkedResId });

    const targetRes = await ReservationModel.findOne({
        branchid: Number(orderDoc.branchid),
        "deposit.required": true,
        "deposit.status": "applied_to_bill",
        $or: orClauses,
    }).lean();

    if (!targetRes) {
        if (numericOrderNo != null && typeof ReservationModel.updateMany === "function") {
            await ReservationModel.updateMany(
                { branchid: Number(orderDoc.branchid), linkedOrderNo: numericOrderNo },
                { $set: { linkedOrderNo: null, updatedAt: nowDate.toISOString() } }
            ).catch(() => {});
        }
        return { reverted: false, reservation: null };
    }

    if (
        numericOrderNo != null &&
        targetRes.deposit?.appliedOrderNo != null &&
        Number(targetRes.deposit.appliedOrderNo) !== numericOrderNo
    ) {
        return { reverted: false, reservation: null };
    }

    const nowIso = nowDate.toISOString();
    const depPatch = {
        ...targetRes.deposit,
        status: "paid",
        appliedOrderNo: null,
        appliedAmount: 0,
        appliedAtUtc: "",
    };
    const statusLog = {
        newStatus: `${targetRes.status} (Deposit Restored: Order #${numericOrderNo ?? ""} Voided${reason ? ` · ${reason}` : ""})`,
        updatedByEmployeeName: revertedByName || "Manager",
        updatedAt: nowIso,
    };

    const setFields = {
        deposit: depPatch,
        updatedAt: nowIso,
    };
    if (numericOrderNo != null && Number(targetRes.linkedOrderNo) === numericOrderNo) {
        setFields.linkedOrderNo = null;
    }

    const updatedRes = await ReservationModel.findOneAndUpdate(
        { _id: targetRes._id, "deposit.status": "applied_to_bill" },
        {
            $set: setFields,
            $push: { statusLogs: statusLog },
        },
        { new: true }
    );

    if (!updatedRes) {
        return { reverted: false, reservation: null };
    }

    if (Number(targetRes.customerid) > 0) {
        await syncCustomerReservation(
            targetRes,
            setFields,
            statusLog
        ).catch((syncErr) => {
            console.warn("Unable to sync reverted deposit to CustomerDB:", syncErr?.message || syncErr);
        });
    }

    return {
        reverted: true,
        reservation: updatedRes,
    };
}

const isOnlineDepositRecord = (dep = {}) => {
    const prov = String(dep.paymentProvider || "").trim().toLowerCase();
    const method = String(dep.paymentMethod || "").trim().toLowerCase();
    return Boolean(
        dep.providerPaymentId ||
        ["razorpay", "stripe", "paypal"].includes(prov) ||
        ["online", "razorpay", "stripe", "paypal"].includes(method)
    );
};

const isIsoWithinWindow = (isoStr, startMs, endMs) => {
    if (startMs == null && endMs == null) return true;
    if (!isoStr) return false;
    const t = Date.parse(isoStr);
    if (!Number.isFinite(t)) return false;
    if (startMs != null && t < startMs) return false;
    if (endMs != null && t > endMs) return false;
    return true;
};

/**
 * Computes the Phase 5.1 "Reservation Deposits & Refunds Summary" block for reports.
 * Supports pre-filtered reservation sets (ReservationAnalyticsReport) and date-windowed events (DayCloseReport).
 */
function computeReservationDepositSummary({
    reservations = [],
    startUtcMs = null,
    endUtcMs = null,
    useEventTimestamps = false,
} = {}) {
    const summary = {
        collectedTotal: 0,
        collectedCount: 0,
        collectedOnlineTotal: 0,
        collectedOnlineCount: 0,
        collectedDeskTotal: 0,
        collectedDeskCount: 0,

        appliedToBillsTotal: 0,
        appliedToBillsCount: 0,

        refundsTotal: 0,
        refundsCount: 0,
        refundsAutoPolicyTotal: 0,
        refundsAutoPolicyCount: 0,
        refundsManagerOverrideTotal: 0,
        refundsManagerOverrideCount: 0,
        failedRefundsCount: 0,
        failedRefundsTotal: 0,

        forfeitedTotal: 0,
        forfeitedCount: 0,
        forfeitedNoShowTotal: 0,
        forfeitedNoShowCount: 0,
        forfeitedLateCancelTotal: 0,
        forfeitedLateCancelCount: 0,

        pendingPaymentCount: 0,
        pendingPaymentTotal: 0,
    };

    const collectedStatuses = new Set(["paid", "applied_to_bill", "partially_refunded", "refunded", "forfeited"]);

    for (const resv of reservations || []) {
        const dep = resv?.deposit;
        if (!dep || !dep.required) continue;

        const depAmt = roundMoney(Number(dep.amount) || 0);
        const status = String(dep.status || "not_required").toLowerCase();
        const resStatus = String(resv?.status || "").trim().toLowerCase().replace(/-/g, " ");

        if (status === "pending_payment" && depAmt > 0) {
            if (!useEventTimestamps || isIsoWithinWindow(resv.createdAt, startUtcMs, endUtcMs)) {
                summary.pendingPaymentCount += 1;
                summary.pendingPaymentTotal += depAmt;
            }
        }

        // 1. Deposits Collected (Online vs Desk Cash/Card)
        if (collectedStatuses.has(status) && depAmt > 0) {
            const paidTs = dep.paidAtUtc || resv.createdAt;
            if (!useEventTimestamps || isIsoWithinWindow(paidTs, startUtcMs, endUtcMs)) {
                summary.collectedTotal += depAmt;
                summary.collectedCount += 1;
                if (isOnlineDepositRecord(dep)) {
                    summary.collectedOnlineTotal += depAmt;
                    summary.collectedOnlineCount += 1;
                } else {
                    summary.collectedDeskTotal += depAmt;
                    summary.collectedDeskCount += 1;
                }
            }
        }

        // 2. Deposits Applied to POS Bills
        const appliedAmt = dep.appliedAmount != null ? roundMoney(Number(dep.appliedAmount) || 0) : depAmt;
        if (status === "applied_to_bill" && appliedAmt > 0) {
            const appTs = dep.appliedAtUtc || resv.updatedAt;
            if (!useEventTimestamps || isIsoWithinWindow(appTs, startUtcMs, endUtcMs)) {
                summary.appliedToBillsTotal += appliedAmt;
                summary.appliedToBillsCount += 1;
            }
        }

        // 3. Refunds Issued (Auto-Policy vs Manager Override)
        const refundedAmt = roundMoney(Number(dep.refundedAmount) || 0);
        if (refundedAmt > 0 && ["refunded", "partially_refunded"].includes(status)) {
            const refTs = dep.refundedAtUtc || resv.updatedAt;
            if (!useEventTimestamps || isIsoWithinWindow(refTs, startUtcMs, endUtcMs)) {
                summary.refundsTotal += refundedAmt;
                summary.refundsCount += 1;
                if (dep.refundType === "manager_override") {
                    summary.refundsManagerOverrideTotal += refundedAmt;
                    summary.refundsManagerOverrideCount += 1;
                } else {
                    summary.refundsAutoPolicyTotal += refundedAmt;
                    summary.refundsAutoPolicyCount += 1;
                }
            }
        }

        if (dep.refundStatus === "failed" && depAmt > 0) {
            if (!useEventTimestamps || isIsoWithinWindow(resv.updatedAt, startUtcMs, endUtcMs)) {
                summary.failedRefundsCount += 1;
                summary.failedRefundsTotal += depAmt;
            }
        }

        // 4. Forfeited Revenue (No-Shows & Late Cancellations)
        if (status === "forfeited" && depAmt > 0) {
            const forfTs = dep.refundedAtUtc || resv.updatedAt;
            if (!useEventTimestamps || isIsoWithinWindow(forfTs, startUtcMs, endUtcMs)) {
                summary.forfeitedTotal += depAmt;
                summary.forfeitedCount += 1;
                if (resStatus === "no show" || resStatus === "noshow") {
                    summary.forfeitedNoShowTotal += depAmt;
                    summary.forfeitedNoShowCount += 1;
                } else {
                    summary.forfeitedLateCancelTotal += depAmt;
                    summary.forfeitedLateCancelCount += 1;
                }
            }
        }
    }

    summary.collectedTotal = roundMoney(summary.collectedTotal);
    summary.collectedOnlineTotal = roundMoney(summary.collectedOnlineTotal);
    summary.collectedDeskTotal = roundMoney(summary.collectedDeskTotal);
    summary.appliedToBillsTotal = roundMoney(summary.appliedToBillsTotal);
    summary.refundsTotal = roundMoney(summary.refundsTotal);
    summary.refundsAutoPolicyTotal = roundMoney(summary.refundsAutoPolicyTotal);
    summary.refundsManagerOverrideTotal = roundMoney(summary.refundsManagerOverrideTotal);
    summary.failedRefundsTotal = roundMoney(summary.failedRefundsTotal);
    summary.forfeitedTotal = roundMoney(summary.forfeitedTotal);
    summary.forfeitedNoShowTotal = roundMoney(summary.forfeitedNoShowTotal);
    summary.forfeitedLateCancelTotal = roundMoney(summary.forfeitedLateCancelTotal);
    summary.pendingPaymentTotal = roundMoney(summary.pendingPaymentTotal);

    return summary;
}

module.exports = {
    evaluateDepositQuote,
    buildInitialDepositSubdoc,
    finalizeReservationDepositTransaction,
    expireStalePendingPaymentReservations,
    verifyManagerPin,
    applySeatedReservationDepositToOrder,
    recomputeLinkedReservationDepositOnOrder,
    settleReservationDepositOnOrderPaid,
    evaluateCancellationRefundPolicy,
    processReservationCancellationOrRejection,
    processNoShowDepositForfeiture,
    issueReservationDepositRefund,
    dispatchReservationCancelRefundNotifications,
    revertAppliedReservationDepositOnOrderVoid,
    computeReservationDepositSummary,
    recordCashDepositShiftMovement,
};
