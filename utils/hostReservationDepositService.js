"use strict";

const QRCode = require("qrcode");
const Branch = require("../models/Owner/Main/branch-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const BranchHours = require("../models/Owner/Main/branchours-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const FiscalYearSchema = require("../models/Owner/System/Setting/fiscalyear-model");
const Table = require("../models/Owner/ManageTable/table-model");
const OwnerCustomerSchema = require("../models/Owner/Main/customer-model");
const OwnerTableReservationSchema = require("../models/Owner/Home/tablereservation-model");
const CustomerTableReservation = require("../models/Customer/Profile/tablereservation-model");
const OwnerPaymentGatewaySchema = require("../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../models/Owner/Finance/payment-transaction-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { findActiveMembershipForCustomer } = require("./membershipValidator");
const { normalizePhoneDigits } = require("./customer360Helper");
const {
    resolveBranchReservationSettings,
    computeSlotWindow,
    findConflictingReservations,
    windowsOverlap,
    withBranchTableSlotLock,
} = require("./reservationSlotHelper");
const { parseRequestedTableIds, syncCustomerReservation } = require("./reservationAssignmentHelper");
const {
    evaluateDepositQuote,
    buildInitialDepositSubdoc,
    verifyManagerPin,
    recordCashDepositShiftMovement,
} = require("./reservationDepositHelper");
const { getActivePublicGateways, createGatewaySession } = require("./paymentGatewayService");
const { resolveTenantCurrencyMeta } = require("./currencyMetaHelper");
const {
    ensurePaymentTransactionPartialIndex,
    buildStripeAndPaypalReturnUrls,
    generateTransactionRef,
    getRequestBaseUrl,
} = require("../controllers/Customer/Payment/payment-checkout-controller");

const getOrCompile = (conn, name, schema) => conn.models[name] || conn.model(name, schema);

async function resolveOptionalVipMembership({ adminDb, owner, ownerDbConnection, businessId, branchId, customerId, phone }) {
    if (!adminDb || (!customerId && !phone)) return null;
    try {
        const memEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership");
        if (!memEnabled) return null;
        const active = await findActiveMembershipForCustomer({
            ownerDbConnection,
            ownerId: owner.ownerid,
            businessId,
            branchId,
            customerId: customerId ?? null,
            customerPhone: phone || "",
        });
        if (!active) return null;
        return {
            planname: active.planname || active.planSnapshot?.planname || "",
            badgeText: active.badgeText || active.planSnapshot?.badgeText || "VIP",
            badgeColor: active.badgeColor || active.planSnapshot?.badgeColor || "#0d9488",
            priorityReservation: Boolean((active.benefits || active.planSnapshot?.benefits)?.priorityReservation),
        };
    } catch {
        return null;
    }
}

async function handleHostDepositQuote({
    adminDb,
    owner,
    ownerDbConnection,
    branchId,
    guestCount = 1,
    areaId = null,
    areaIds = [],
    reservationDate = "",
    reservationTime = "",
    slotStartUtc = null,
    customerId = null,
    phone = "",
}) {
    const numericBranchId = Number(branchId);
    const BranchModel = getOrCompile(ownerDbConnection, "Branches", Branch);
    const BranchHoursModel = getOrCompile(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
    const GatewayModel = getOrCompile(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);

    const [branchDoc, branchHoursDoc, branchSettingDoc] = await Promise.all([
        BranchModel.findOne({ branchid: numericBranchId }).lean(),
        BranchHoursModel.findOne({ branchid: numericBranchId }).lean(),
        BranchSettingModel.findOne({ branchid: numericBranchId }).lean(),
    ]);
    if (!branchDoc) return { errorStatus: 404, errorMessage: "Branch not found." };

    const gatewayDoc = await GatewayModel.findOne({
        ownerid: Number(owner.ownerid),
        businessid: Number(branchDoc.businessid),
    }).lean();

    const vipMembership = await resolveOptionalVipMembership({
        adminDb,
        owner,
        ownerDbConnection,
        businessId: branchDoc.businessid,
        branchId: numericBranchId,
        customerId,
        phone,
    });

    const quote = evaluateDepositQuote({
        branchSettingDoc,
        branchDoc,
        guestCount,
        areaId,
        areaIds,
        reservationDate,
        reservationTime,
        slotStartUtc,
        timeZone: branchHoursDoc?.timezone || "UTC",
        vipMembership,
    });

    const capability = getActivePublicGateways(gatewayDoc, quote.currency);
    return {
        status: 200,
        quote,
        gateways: capability.gateways,
        onlineEnabled: capability.onlineEnabled,
    };
}

async function createHostReservationDepositLink({
    owner,
    ownerDbConnection,
    reservation,
    provider = "auto",
    channel = "owner_panel",
    collectedByName = "Host",
    req,
}) {
    if (!reservation) return { errorStatus: 404, errorMessage: "Reservation not found." };

    const depStatus = String(reservation.deposit?.status || "not_required");
    if (depStatus === "paid" || depStatus === "applied_to_bill") {
        return { errorStatus: 400, errorMessage: "Reservation deposit is already paid." };
    }
    const depositAmount = Number(reservation.deposit?.amount || 0);
    if (!reservation.deposit?.required || !Number.isFinite(depositAmount) || depositAmount <= 0) {
        return { errorStatus: 400, errorMessage: "No payable deposit amount is configured for this reservation." };
    }

    const BranchModel = getOrCompile(ownerDbConnection, "Branches", Branch);
    const GatewayModel = getOrCompile(ownerDbConnection, "OwnerPaymentGateway", OwnerPaymentGatewaySchema);
    const PaymentTransactionModel = getOrCompile(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);

    const [branchDoc, gatewayDoc] = await Promise.all([
        BranchModel.findOne({ branchid: Number(reservation.branchid) }).lean(),
        GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: Number(reservation.businessid) }).lean(),
    ]);

    const currencyCode = String(reservation.deposit?.currency || branchDoc?.currency || "USD").toUpperCase();
    const currencySymbol = branchDoc?.currencysymbol || "$";
    const capability = getActivePublicGateways(gatewayDoc, currencyCode);
    if (!capability.onlineEnabled || capability.gateways.length === 0) {
        return { errorStatus: 400, errorMessage: "No active online payment gateway is configured for this business." };
    }

    const reqProv = String(provider || "").trim().toLowerCase();
    const selectedGw = reqProv && reqProv !== "auto"
        ? capability.gateways.find((g) => g.id === reqProv)
        : capability.gateways[0];
    if (!selectedGw) {
        return { errorStatus: 400, errorMessage: `${reqProv || "Selected"} payment gateway is not enabled for ${currencyCode}.` };
    }

    const transactionRef = generateTransactionRef();
    const base = getRequestBaseUrl(req);
    const callbackBase = base
        ? `${base}/Customer/Order/PayLinkCallback?ownerId=${encodeURIComponent(String(owner.ownerid))}`
        : "";
    const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
        req,
        provider: selectedGw.id,
        channel: "website",
        rawSuccessUrl: callbackBase,
        rawCancelUrl: callbackBase,
        transactionRef,
    });

    const session = await createGatewaySession({
        gatewayDoc,
        provider: selectedGw.id,
        amount: depositAmount,
        currency: currencyCode,
        purpose: "reservation_deposit",
        description: `${branchDoc?.businessname || reservation.businessname || "SavoryOps"} - Table Deposit (#${reservation.reservationid})`,
        customer: {
            name: reservation.customername || "",
            email: "",
            phone: reservation.phone || "",
        },
        receiptRef: transactionRef,
        successUrl,
        cancelUrl,
        metadata: {
            ownerId: String(owner.ownerid),
            businessId: String(reservation.businessid),
            branchId: String(reservation.branchid),
            reservationMongoId: String(reservation._id),
            reservationId: String(reservation.reservationid),
            transactionRef,
            purpose: "reservation_deposit",
        },
    });

    const txnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId: Number(reservation.branchid),
        businessId: Number(reservation.businessid),
        currency: session.currency || currencyCode,
        source: branchDoc,
    });

    const nowIso = new Date().toISOString();
    await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
    await PaymentTransactionModel.create({
        transactionRef,
        purpose: "reservation_deposit",
        ownerid: Number(owner.ownerid),
        businessid: Number(reservation.businessid),
        branchid: Number(reservation.branchid),
        fiscalyearid: Number(reservation.fiscalyearid),
        customerid: reservation.customerid ?? null,
        customername: reservation.customername || "",
        customerphone: reservation.phone || "",
        channel: ["website", "user_app", "pos", "employee_app", "owner_panel"].includes(String(channel).toLowerCase())
            ? String(channel).toLowerCase()
            : "owner_panel",
        provider: selectedGw.id,
        mode: session.mode || selectedGw.mode || "sandbox",
        providerOrderId: session.providerOrderId || "",
        providerSessionId: session.providerSessionId || "",
        ...txnCurrencyMeta,
        amount: depositAmount,
        status: "created",
        pendingPayload: {
            reservationMongoId: String(reservation._id),
            reservationId: Number(reservation.reservationid),
            branchid: Number(reservation.branchid),
            ownerid: Number(owner.ownerid),
            checkoutUrl: session.checkoutUrl || "",
            approvalUrl: session.approvalUrl || "",
            collectedByName: collectedByName || "Host",
        },
        targetEntityId: String(reservation._id),
        createdAt: nowIso,
        updatedAt: nowIso,
    });

    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    await ReservationModel.findByIdAndUpdate(reservation._id, {
        $set: {
            "deposit.transactionRef": transactionRef,
            "deposit.paymentProvider": selectedGw.id,
            updatedAt: nowIso,
        },
    });

    const paymentUrl = base
        ? `${base}/Customer/Order/PayLink/${encodeURIComponent(String(reservation.branchid))}/${encodeURIComponent(transactionRef)}?ownerId=${encodeURIComponent(String(owner.ownerid))}`
        : (session.checkoutUrl || session.approvalUrl || "");
    const qrCodeDataUrl = paymentUrl ? await QRCode.toDataURL(paymentUrl, { width: 320, margin: 2 }) : "";

    return {
        status: 200,
        transactionRef,
        provider: selectedGw.id,
        mode: session.mode || selectedGw.mode || "sandbox",
        amount: depositAmount,
        currency: session.currency || currencyCode,
        currencySymbol,
        reservationId: String(reservation._id),
        reservationNo: reservation.reservationid,
        paymentUrl,
        qrCodeDataUrl,
        availableGateways: capability.gateways,
    };
}

async function createHostTableReservation({
    adminDb,
    owner,
    ownerDbConnection,
    branchId,
    body = {},
    req,
    createdByRole = "Host",
}) {
    const numericBranchId = Number(branchId ?? body.branchid ?? body.branchId);
    const customername = String(body.customername || "").trim();
    const phone = String(body.phone || "").trim();
    const reservationdate = String(body.reservationdate || "").trim();
    const reservationtime = String(body.reservationtime || "").trim();
    const guestNum = Math.max(1, parseInt(body.guest, 10) || 1);
    const specialnotes = String(body.specialnotes || "").trim();
    const reservationtype = String(body.reservationtype || (parseRequestedTableIds(body).length > 0 ? "pickspot" : "quickseat")).toLowerCase();
    const depositAction = String(body.depositAction || "none").trim().toLowerCase(); // none | collect_desk | payment_link | waive

    if (!Number.isFinite(numericBranchId) || !customername || !phone || !reservationdate || !reservationtime) {
        return {
            errorStatus: 400,
            errorMessage: "branchId, customername, phone, reservationdate, and reservationtime are required.",
        };
    }

    const BranchModel = getOrCompile(ownerDbConnection, "Branches", Branch);
    const BusinessModel = getOrCompile(ownerDbConnection, "Business", BusinessSchema);
    const BranchHoursModel = getOrCompile(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
    const FiscalYearModel = getOrCompile(ownerDbConnection, "FiscalYear", FiscalYearSchema);
    const TableModel = getOrCompile(ownerDbConnection, "Table", Table);
    const OwnerCustomerModel = getOrCompile(ownerDbConnection, "OwnerCustomer", OwnerCustomerSchema);
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);

    const [branchDoc, branchHoursDoc, branchSettingDoc] = await Promise.all([
        BranchModel.findOne({ branchid: numericBranchId }).lean(),
        BranchHoursModel.findOne({ branchid: numericBranchId }).lean(),
        BranchSettingModel.findOne({ branchid: numericBranchId }).lean(),
    ]);
    if (!branchDoc) return { errorStatus: 404, errorMessage: "Branch not found." };

    const [businessDoc, activeFiscalYear] = await Promise.all([
        BusinessModel.findOne({ businessid: Number(branchDoc.businessid) }).lean(),
        body.fiscalyearid
            ? FiscalYearModel.findOne({ fiscalyearid: Number(body.fiscalyearid) }).lean()
            : FiscalYearModel.findOne({ status: { $regex: /^active$/i } }).lean(),
    ]);
    if (!activeFiscalYear) {
        return { errorStatus: 400, errorMessage: "No active fiscal year found." };
    }

    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const slotWindow = computeSlotWindow({
        dateStr: reservationdate,
        timeStr: reservationtime,
        timezone: branchHoursDoc?.timezone || body.timezone || "UTC",
        durationMinutes: settings.defaultDurationMinutes,
        bufferMinutes: settings.bufferMinutes,
        branchHoursDoc,
        allowPast: false,
    });
    if (!slotWindow.valid) {
        return { errorStatus: 400, errorMessage: slotWindow.reason || "Invalid reservation slot." };
    }

    const requestedTableIds = parseRequestedTableIds(body);
    let resolvedAreaId = body.areaid != null ? Number(body.areaid) : 0;
    let resolvedAreaName = "";
    let resolvedTableId = 0;
    let resolvedTableNo = "";
    let resolvedCapacity = 0;
    let assignedTables = [];
    let tableAssignedBy = null;
    let tableAssignedAt = "";

    if (requestedTableIds.length > 0) {
        const dbTables = await TableModel.find({
            branchid: numericBranchId,
            tableid: { $in: requestedTableIds },
            status: true,
        }).lean();
        if (dbTables.length !== requestedTableIds.length) {
            return { errorStatus: 400, errorMessage: "One or more selected tables are unavailable or inactive." };
        }
        const totalCap = dbTables.reduce((sum, t) => sum + (Number(t.capacity) || 0), 0);
        if (!body.allowCapacityOverride && guestNum > 0 && totalCap < guestNum) {
            return {
                errorStatus: 400,
                errorMessage: `Selected table capacity (${totalCap}) cannot accommodate ${guestNum} guests.`,
            };
        }

        const nowEndMoment = slotWindow.branchNow.clone().add(slotWindow.durationMinutes, "minutes");
        const overlapsNow =
            slotWindow.isTodayInBranchTz &&
            windowsOverlap(slotWindow.startUtc, slotWindow.endWithBufferUtc, slotWindow.branchNow.toDate(), nowEndMoment.toDate());
        if (overlapsNow && !body.forceSeat) {
            const occ = dbTables.find((t) => String(t.availiblity || "").trim().toLowerCase() === "occupied");
            if (occ) {
                return {
                    errorStatus: 409,
                    errorMessage: `Table ${occ.tableno} is currently occupied by an active dine-in session.`,
                };
            }
        }

        const sorted = [...dbTables].sort((a, b) =>
            String(a.tableno || "").localeCompare(String(b.tableno || ""), undefined, { numeric: true, sensitivity: "base" })
        );
        resolvedAreaId = Number(sorted[0].areaid || 0);
        resolvedAreaName = [...new Set(sorted.map((t) => t.areaname).filter(Boolean))].join(", ") || sorted[0].areaname || "";
        resolvedTableId = Number(sorted[0].tableid || 0);
        resolvedTableNo = sorted.map((t) => t.tableno).filter(Boolean).join(", ");
        resolvedCapacity = totalCap;
        assignedTables = sorted.map((t) => ({
            areaid: Number(t.areaid),
            areaname: t.areaname || "",
            tableid: Number(t.tableid),
            tableno: t.tableno || "",
            capacity: Number(t.capacity) || 0,
        }));
        tableAssignedBy = createdByRole;
        tableAssignedAt = new Date().toISOString();
    }

    const digits = normalizePhoneDigits(phone);
    const tailRegex = digits.length >= 8 ? new RegExp(`${digits.slice(-8)}$`) : null;
    const matchedCustomer = await OwnerCustomerModel.findOne({
        $or: [
            ...(body.customerid ? [{ customerid: Number(body.customerid) }] : []),
            { phone },
            ...(tailRegex ? [{ phone: tailRegex }] : []),
        ],
    }).lean();

    const effectiveCustomerId = matchedCustomer?.customerid ?? Number(body.customerid || 0);
    const vipMembership = await resolveOptionalVipMembership({
        adminDb,
        owner,
        ownerDbConnection,
        businessId: branchDoc.businessid,
        branchId: numericBranchId,
        customerId: effectiveCustomerId > 0 ? effectiveCustomerId : null,
        phone,
    });

    const depositQuote = evaluateDepositQuote({
        branchSettingDoc,
        branchDoc,
        guestCount: guestNum,
        areaId: resolvedAreaId,
        areaIds: assignedTables.map((t) => Number(t.areaid)).filter(Boolean),
        slotStartUtc: slotWindow.startUtc,
        timeZone: slotWindow.timezone,
        vipMembership,
    });

    let initialStatus = requestedTableIds.length > 0 ? "Confirmed" : "Pending";
    let initialDeposit = buildInitialDepositSubdoc({
        quote: depositQuote,
        depositStatus: "not_required",
    });
    let extraLogNote = "";
    let waiverInfo = null;

    if (depositQuote.required) {
        const nowIso = new Date().toISOString();
        if (depositAction === "collect_desk") {
            const deskMethod = ["cash", "card"].includes(String(body.paymentMethod || "").trim().toLowerCase())
                ? (String(body.paymentMethod).trim().toLowerCase() === "card" ? "Card" : "Cash")
                : "Cash";
            initialStatus = requestedTableIds.length > 0 ? "Confirmed" : "Confirmed";
            initialDeposit = buildInitialDepositSubdoc({
                quote: depositQuote,
                depositStatus: "paid",
                paymentMethod: deskMethod,
                paymentProvider: "desk",
                transactionRef: String(body.transactionRef || "").trim() || `DESK-${Date.now().toString(36).toUpperCase()}`,
                paidAtUtc: nowIso,
            });
            extraLogNote = `Deposit Paid at Desk (${deskMethod})`;
            if (deskMethod === "Cash") {
                await recordCashDepositShiftMovement({
                    ownerDbConnection,
                    ownerId: Number(owner.ownerid),
                    branchId: numericBranchId,
                    type: "CASH_IN",
                    amount: depositQuote.amount,
                    reason: `Booking Deposit Collected at Desk (${deskMethod})`,
                    actorName: createdByRole,
                    nowIso,
                });
            }
        } else if (depositAction === "waive") {
            const waiveReason = String(body.waiveReason || "").trim();
            if (!waiveReason) {
                return { errorStatus: 400, errorMessage: "Reason is required to waive a reservation deposit." };
            }
            const pinResult = await verifyManagerPin({
                ownerDbConnection,
                branchId: numericBranchId,
                managerPin: body.managerPin,
            });
            if (!pinResult.matched) {
                return { errorStatus: 403, errorMessage: pinResult.message || "Invalid Manager PIN." };
            }
            waiverInfo = pinResult;
            initialDeposit = {
                ...buildInitialDepositSubdoc({ quote: depositQuote, depositStatus: "not_required" }),
                required: true,
                amount: 0,
                refundReason: waiveReason,
                refundedByName: pinResult.managerName,
            };
            extraLogNote = `Deposit Waived by ${pinResult.managerName} (Reason: ${waiveReason})`;
        } else {
            // Option B: Payment Link / pending payment hold
            const holdExpiresAtUtc = new Date(
                Date.now() + (depositQuote.pendingPaymentHoldMinutes || 15) * 60000
            ).toISOString();
            initialStatus = "Pending Payment";
            initialDeposit = buildInitialDepositSubdoc({
                quote: depositQuote,
                depositStatus: "pending_payment",
                holdExpiresAtUtc,
            });
            extraLogNote = "Pending Deposit Payment Link";
        }
    }

    const lockOutcome = await withBranchTableSlotLock(`${owner.dbName}:${numericBranchId}`, async () => {
        if (requestedTableIds.length > 0) {
            const conflicts = await findConflictingReservations({
                TableReservationModel: ReservationModel,
                branchId: numericBranchId,
                tableIds: requestedTableIds,
                startUtc: slotWindow.startUtc,
                endWithBufferUtc: slotWindow.endWithBufferUtc,
                timezone: slotWindow.timezone,
                defaultDurationMinutes: settings.defaultDurationMinutes,
                defaultBufferMinutes: settings.bufferMinutes,
                holdPendingSlots: settings.holdPendingSlots,
                noShowGraceMinutes: settings.noShowGraceMinutes,
            });
            if (conflicts.length > 0) {
                return {
                    conflict: true,
                    statusCode: 409,
                    message: "Selected table is already reserved in this time window.",
                };
            }
        }

        const maxRes = await ReservationModel.findOne({ businessid: Number(branchDoc.businessid) }).sort({ reservationid: -1 }).lean();
        const nextReservationId = maxRes ? Number(maxRes.reservationid) + 1 : 1;
        const nowIso = new Date().toISOString();

        const logs = [
            {
                newStatus: extraLogNote ? `${initialStatus} (${extraLogNote})` : initialStatus,
                updatedByEmployeeName: waiverInfo?.managerName || createdByRole,
                updatedAt: nowIso,
            },
        ];

        const baseDoc = {
            ownerid: Number(owner.ownerid),
            customerid: effectiveCustomerId,
            customername,
            phone,
            branchphone: branchDoc.phone || "",
            fiscalyearid: Number(activeFiscalYear.fiscalyearid),
            reservationid: nextReservationId,
            reservationtype,
            timezone: slotWindow.timezone,
            reservationdate: slotWindow.dateStr,
            reservationtime: slotWindow.time12h,
            guest: guestNum,
            specialnotes,
            areaid: resolvedAreaId,
            tableid: resolvedTableId,
            businessid: Number(branchDoc.businessid),
            businessname: businessDoc?.businessname || branchDoc.businessname || "",
            branchid: numericBranchId,
            branchname: branchDoc.branchname || "",
            areaname: resolvedAreaName,
            tableno: resolvedTableNo,
            capacity: resolvedCapacity,
            durationMinutes: slotWindow.durationMinutes,
            bufferMinutes: slotWindow.bufferMinutes,
            slotStartUtc: slotWindow.startUtc instanceof Date ? slotWindow.startUtc.toISOString() : slotWindow.startUtc,
            slotEndUtc: slotWindow.endWithBufferUtc instanceof Date ? slotWindow.endWithBufferUtc.toISOString() : slotWindow.endWithBufferUtc,
            assignedTables,
            tableAssignedBy,
            tableAssignedAt,
            deposit: initialDeposit,
            status: initialStatus,
            cancelreason: "",
            statusLogs: logs,
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        const ownerReservation = new ReservationModel({
            ...baseDoc,
            ...(vipMembership ? { membership: vipMembership } : {}),
        });
        await ownerReservation.save();

        if (effectiveCustomerId > 0) {
            await connectCustomerDB().catch(() => {});
            const custDb = getCustomerDBConnection();
            if (custDb) {
                const CustResModel = CustomerTableReservation(custDb);
                await CustResModel.create(baseDoc).catch((err) => {
                    console.warn("Unable to mirror host reservation to CustomerDB:", err?.message);
                });
            }
        }

        return { conflict: false, ownerReservation };
    });

    if (lockOutcome.conflict) {
        return { errorStatus: lockOutcome.statusCode, errorMessage: lockOutcome.message };
    }

    const { ownerReservation } = lockOutcome;
    let paymentLink = null;
    if (depositQuote.required && depositAction === "payment_link") {
        const linkRes = await createHostReservationDepositLink({
            owner,
            ownerDbConnection,
            reservation: ownerReservation,
            provider: body.provider || "auto",
            channel: createdByRole === "Owner" ? "owner_panel" : "employee_app",
            collectedByName: createdByRole,
            req,
        });
        if (linkRes.errorStatus) {
            return {
                status: 201,
                reservation: ownerReservation,
                quote: depositQuote,
                paymentLinkError: linkRes.errorMessage,
                message: `Reservation created (#${ownerReservation.reservationid}), but payment link failed: ${linkRes.errorMessage}`,
            };
        }
        paymentLink = linkRes;
    }

    return {
        status: 201,
        message: "Reservation created successfully.",
        reservation: ownerReservation,
        quote: depositQuote,
        ...(paymentLink ? { paymentLink } : {}),
    };
}

async function collectHostReservationDeposit({
    ownerDbConnection,
    reservation,
    paymentMethod = "Cash",
    transactionRef = "",
    collectedByName = "Host",
}) {
    if (!reservation) return { errorStatus: 404, errorMessage: "Reservation not found." };
    const currentDepStatus = String(reservation.deposit?.status || "not_required");
    if (currentDepStatus === "paid" || currentDepStatus === "applied_to_bill") {
        return { errorStatus: 400, errorMessage: "Reservation deposit is already collected." };
    }
    const depositAmount = Number(reservation.deposit?.amount || 0);
    if (!reservation.deposit?.required || depositAmount <= 0) {
        return { errorStatus: 400, errorMessage: "No payable deposit is required on this reservation." };
    }

    const method = String(paymentMethod || "").trim().toLowerCase() === "card" ? "Card" : "Cash";
    const nowIso = new Date().toISOString();
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);

    const lowerStatus = String(reservation.status || "").trim().toLowerCase();
    const nextStatus = lowerStatus === "pending payment" || lowerStatus === "pending_payment" || lowerStatus === "pending"
        ? "Confirmed"
        : reservation.status;

    const depositUpdate = {
        ...(reservation.deposit?.toObject ? reservation.deposit.toObject() : (reservation.deposit || {})),
        required: true,
        status: "paid",
        paymentMethod: method,
        paymentProvider: "desk",
        transactionRef: String(transactionRef || "").trim() || `DESK-${Date.now().toString(36).toUpperCase()}`,
        holdExpiresAtUtc: "",
        paidAtUtc: nowIso,
    };

    const statusLog = {
        newStatus: `${nextStatus} (Deposit Paid · ${method})`,
        updatedByEmployeeName: collectedByName || "Host",
        updatedAt: nowIso,
    };

    const updated = await ReservationModel.findByIdAndUpdate(
        reservation._id,
        {
            $set: { status: nextStatus, deposit: depositUpdate, updatedAt: nowIso },
            $push: { statusLogs: statusLog },
        },
        { new: true }
    );

    if (method === "Cash") {
        await recordCashDepositShiftMovement({
            ownerDbConnection,
            ownerId: Number(reservation.ownerid),
            branchId: Number(reservation.branchid),
            type: "CASH_IN",
            amount: depositAmount,
            reason: `Booking Deposit Collected at Desk - Reservation #${reservation.reservationid}`,
            actorName: collectedByName || "Host",
            nowIso,
        });
    }

    if (Number(reservation.customerid) > 0) {
        await syncCustomerReservation(
            reservation,
            { status: nextStatus, deposit: depositUpdate, updatedAt: nowIso },
            statusLog
        ).catch(() => {});
    }

    return { status: 200, message: `Deposit collected via ${method}.`, reservation: updated };
}

async function getHostReservationDepositLinkStatus({ ownerDbConnection, reservationId, transactionRef }) {
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const PaymentTransactionModel = getOrCompile(ownerDbConnection, "PaymentTransaction", PaymentTransactionSchema);

    const [txn, reservation] = await Promise.all([
        PaymentTransactionModel.findOne({ transactionRef: String(transactionRef).trim() }).lean(),
        ReservationModel.findById(reservationId).select("status deposit reservationid").lean(),
    ]);
    if (!txn) return { errorStatus: 404, errorMessage: "Payment transaction not found." };

    return {
        status: 200,
        transactionRef: txn.transactionRef,
        provider: txn.provider,
        txnStatus: txn.status,
        depositStatus: reservation?.deposit?.status || "pending_payment",
        reservationStatus: reservation?.status || "",
        reservationNo: reservation?.reservationid || "",
        isPaid: txn.status === "paid" || reservation?.deposit?.status === "paid",
        failureReason: txn.failureReason || "",
    };
}

async function waiveHostReservationDeposit({
    ownerDbConnection,
    reservation,
    managerPin,
    waiveReason,
    waivedByFallback = "Manager",
}) {
    if (!reservation) return { errorStatus: 404, errorMessage: "Reservation not found." };
    const cleanReason = String(waiveReason || "").trim();
    if (!cleanReason) {
        return { errorStatus: 400, errorMessage: "Reason is required to waive the reservation deposit." };
    }
    const pinResult = await verifyManagerPin({
        ownerDbConnection,
        branchId: reservation.branchid,
        managerPin,
    });
    if (!pinResult.matched) {
        return { errorStatus: 403, errorMessage: pinResult.message || "Invalid Manager PIN." };
    }

    const depStatus = String(reservation.deposit?.status || "not_required");
    if (["paid", "applied_to_bill", "refunded", "partially_refunded", "forfeited"].includes(depStatus)) {
        return { errorStatus: 400, errorMessage: `Cannot waive a reservation deposit in '${depStatus}' status.` };
    }

    const nowIso = new Date().toISOString();
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", OwnerTableReservationSchema);
    const managerName = pinResult.managerName || waivedByFallback;

    const lowerStatus = String(reservation.status || "").trim().toLowerCase();
    const nextStatus = lowerStatus === "pending payment" || lowerStatus === "pending_payment"
        ? "Confirmed"
        : reservation.status;

    const depositUpdate = {
        ...(reservation.deposit?.toObject ? reservation.deposit.toObject() : (reservation.deposit || {})),
        required: true,
        amount: 0,
        status: "not_required",
        holdExpiresAtUtc: "",
        refundReason: cleanReason,
        refundedByName: managerName,
    };

    const statusLog = {
        newStatus: `${nextStatus} (Deposit Waived by ${managerName} · ${cleanReason})`,
        updatedByEmployeeName: managerName,
        updatedAt: nowIso,
    };

    const updated = await ReservationModel.findByIdAndUpdate(
        reservation._id,
        {
            $set: { status: nextStatus, deposit: depositUpdate, updatedAt: nowIso },
            $push: { statusLogs: statusLog },
        },
        { new: true }
    );

    if (Number(reservation.customerid) > 0) {
        await syncCustomerReservation(
            reservation,
            { status: nextStatus, deposit: depositUpdate, updatedAt: nowIso },
            statusLog
        ).catch(() => {});
    }

    return { status: 200, message: `Deposit waived by ${managerName}.`, reservation: updated };
}

module.exports = {
    handleHostDepositQuote,
    createHostTableReservation,
    collectHostReservationDeposit,
    createHostReservationDepositLink,
    getHostReservationDepositLinkStatus,
    waiveHostReservationDeposit,
};
