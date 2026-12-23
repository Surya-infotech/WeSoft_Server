const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");
const TableReservation = require("../../../models/Customer/Profile/tablereservation-model");
const OwnerTableReservationSchema = require("../../../models/Owner/Home/tablereservation-model");
const FiscalYearSchema = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Customer = require("../../../models/UserType/customer-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const {
    notifyHostsOnReservationEvent,
    notifyOwnerOnReservationEvent,
} = require("../../../utils/fcmNotificationService");
const { findActiveMembershipForCustomer } = require("../../../utils/membershipValidator");
const { resolveTenantCurrencyMeta } = require("../../../utils/currencyMetaHelper");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");
const {
    getActivePublicGateways,
    createGatewaySession,
    verifyAndCapturePayment,
} = require("../../../utils/paymentGatewayService");
const {
    evaluateDepositQuote,
    buildInitialDepositSubdoc,
    finalizeReservationDepositTransaction,
    evaluateCancellationRefundPolicy,
    processReservationCancellationOrRejection,
    dispatchReservationCancelRefundNotifications,
} = require("../../../utils/reservationDepositHelper");
const {
    ensurePaymentTransactionPartialIndex,
    buildStripeAndPaypalReturnUrls,
    generateTransactionRef,
    getRequestBaseUrl,
    isValidObjectIdString,
    acquireTxnLock,
} = require("../Payment/payment-checkout-controller");
const {
    resolveBranchReservationSettings,
    computeSlotWindow,
    findConflictingReservations,
    windowsOverlap,
    withBranchTableSlotLock,
} = require("../../../utils/reservationSlotHelper");
const {
    resolveCustomerDateTimeSettings,
    attachReservationDateTime,
} = require("../../../utils/customerDateTimeHelper");

const formatReservationVip = (resDoc) => {
    const plain = typeof resDoc?.toObject === "function" ? resDoc.toObject() : { ...resDoc };
    if (plain.membership?.planname || plain.membership?.badgeText || plain.membership?.priorityReservation) {
        plain.membershipVip = {
            planname: plain.membership.planname || "",
            badgeText: plain.membership.badgeText || "VIP",
            badgeColor: plain.membership.badgeColor || "#0d9488",
            priorityReservation: Boolean(plain.membership.priorityReservation),
        };
    }
    return plain;
};

const get_tablereservations = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const TableReservationModel = TableReservation(customerDb);
        const [tablereservations, dtSettings] = await Promise.all([
            TableReservationModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 }),
            resolveCustomerDateTimeSettings(customer, customerDb),
        ]);

        return res.status(200).json(
            tablereservations.map((item) => attachReservationDateTime(formatReservationVip(item), dtSettings))
        );
    } catch (error) {
        console.log('Error fetching table reservations:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_tablereservation_details = async (req, res) => {
    try {
        const { reservationId } = req.params;
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });

        const TableReservationModel = TableReservation(customerDb);
        const reservation = await TableReservationModel.findOne({ _id: reservationId });

        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(reservation.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot access another customer's reservation." });
        }

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: reservation.customerid },
            customerDb
        );

        const baseRes = attachReservationDateTime(formatReservationVip(reservation), dtSettings);
        if (baseRes?.deposit?.required) {
            baseRes.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: baseRes });
        }

        return res.status(200).json(baseRes);
    } catch (error) {
        console.log('Error fetching table reservation details:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const resolveOwnerByParam = async (adminDb, ownerIdRaw) => {
    if (!ownerIdRaw && ownerIdRaw !== 0) return null;
    if (isValidObjectIdString(ownerIdRaw)) {
        return Owner(adminDb).findOne({ _id: String(ownerIdRaw).trim() });
    }
    const num = Number(ownerIdRaw);
    if (Number.isFinite(num)) {
        return Owner(adminDb).findOne({ ownerid: num });
    }
    return null;
};

const get_deposit_quote = async (req, res) => {
    try {
        const body = req.body || {};
        const ownerIdRaw = body.ownerId ?? body.ownerid;
        const branchIdNum = Number(body.branchId ?? body.branchid);
        const guestCount = Number(body.guestCount ?? body.guest ?? 1);
        const areaId = body.areaId ?? body.areaid ?? null;
        const areaIds = Array.isArray(body.areaIds) ? body.areaIds : [];
        const reservationDate = String(body.reservationDate ?? body.reservationdate ?? "").trim();
        const reservationTime = String(body.reservationTime ?? body.reservationtime ?? "").trim();
        const customerIdParam = req.params.customerId || body.customerId || body.customerid || null;

        if (!ownerIdRaw || !Number.isFinite(branchIdNum)) {
            return res.status(400).json({ message: "ownerid and branchid are required." });
        }

        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database unavailable." });
        }
        const owner = await resolveOwnerByParam(adminDb, ownerIdRaw);
        if (!owner || !owner.dbName) {
            return res.status(404).json({ message: "Owner not found." });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

        const [branchDoc, branchHoursDoc, branchSettingDoc] = await Promise.all([
            BranchModel.findOne({ branchid: branchIdNum }).lean(),
            BranchHoursModel.findOne({ branchid: branchIdNum }).lean(),
            BranchSettingModel.findOne({ branchid: branchIdNum }).lean(),
        ]);

        if (!branchDoc) {
            return res.status(404).json({ message: "Branch not found." });
        }

        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(owner.ownerid),
            businessid: Number(branchDoc.businessid),
        }).lean();

        let vipMembership = null;
        if (customerIdParam) {
            try {
                await connectCustomerDB();
                const custDb = getCustomerDBConnection();
                const customer = isValidObjectIdString(customerIdParam)
                    ? await Customer(custDb).findOne({ _id: String(customerIdParam).trim() }).lean()
                    : await Customer(custDb).findOne({ customerid: Number(customerIdParam) }).lean();

                if (customer) {
                    const adminDb = await resolveAdminConnection(req);
                    if (adminDb && (await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership"))) {
                        const activeMember = await findActiveMembershipForCustomer({
                            ownerDbConnection,
                            ownerId: owner.ownerid,
                            businessId: branchDoc.businessid,
                            branchId: branchIdNum,
                            customerId: customer.customerid,
                            customerPhone: customer.phone,
                        });
                        if (activeMember) {
                            vipMembership = {
                                planname: activeMember.planname || activeMember.planSnapshot?.planname || "",
                                badgeText: activeMember.badgeText || activeMember.planSnapshot?.badgeText || "VIP",
                                badgeColor: activeMember.badgeColor || activeMember.planSnapshot?.badgeColor || "#0d9488",
                                priorityReservation: Boolean((activeMember.benefits || activeMember.planSnapshot?.benefits)?.priorityReservation),
                            };
                        }
                    }
                }
            } catch (memberErr) {
                console.warn("Deposit quote membership check skipped:", memberErr?.message);
            }
        }

        const quote = evaluateDepositQuote({
            branchSettingDoc,
            branchDoc,
            guestCount,
            areaId,
            areaIds,
            reservationDate,
            reservationTime,
            slotStartUtc: body.slotStartUtc || null,
            timeZone: branchHoursDoc?.timezone || body.timezone || "UTC",
            vipMembership,
        });

        const gatewayCapability = getActivePublicGateways(gatewayDoc, quote.currency);
        return res.status(200).json({
            quote,
            gateways: gatewayCapability.gateways,
            onlineEnabled: gatewayCapability.onlineEnabled,
        });
    } catch (error) {
        console.error("Error computing reservation deposit quote:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_tablereservation = async (req, res) => {
    try {
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);
        const customer = await CustomerModel.findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const { ownerid, reservationtype, branchphonenumber, timezone, reservationdate, reservationtime, guest, specialnotes, areaid, tableid, tables: requestedTablesPayload, businessid, businessname, branchid, branchname, areaname, tableno, capacity } = req.body;

        const adminDb = await resolveAdminConnection(req);
        const owner = adminDb ? await Owner(adminDb).findOne({ ownerid: ownerid }) : null;
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerTableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", OwnerTableReservationSchema);
        const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYearSchema);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);

        // Get active fiscal year
        const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
        if (!activeFiscalYear) return res.status(400).json({ message: "No active fiscal year found" });

        const numericBranchId = Number(branchid);
        const [branchDoc, branchHoursDoc, branchSettingDoc] = await Promise.all([
            BranchModel.findOne({ branchid: numericBranchId }).lean(),
            BranchHoursModel.findOne({ branchid: numericBranchId }).lean(),
            BranchSettingModel.findOne({ branchid: numericBranchId }).lean(),
        ]);

        if (branchSettingDoc && branchSettingDoc.tablereservation === false) {
            return res.status(400).json({ message: "Table reservation is currently disabled for this branch." });
        }

        const settings = resolveBranchReservationSettings(branchSettingDoc);
        const isPickSpot = String(reservationtype || "").toLowerCase() === "pickspot";

        if (isPickSpot && !settings.allowCustomerTablePick) {
            return res.status(400).json({ message: "Direct table selection is disabled for this branch. Please use Quick Seat." });
        }

        const slotWindow = computeSlotWindow({
            dateStr: reservationdate,
            timeStr: reservationtime,
            timezone: branchHoursDoc?.timezone || timezone || "UTC",
            durationMinutes: settings.defaultDurationMinutes,
            bufferMinutes: settings.bufferMinutes,
            branchHoursDoc,
            allowPast: false,
        });

        if (!slotWindow.valid) {
            return res.status(400).json({ message: slotWindow.reason || "Invalid reservation slot" });
        }

        let resolvedAreaId = areaid;
        let resolvedAreaName = areaname;
        let resolvedTableId = tableid;
        let resolvedTableNo = tableno;
        let resolvedCapacity = capacity;
        let assignedTables = [];
        let tableAssignedBy = null;
        let tableAssignedAt = "";

        let pickSpotTableIds = [];
        if (isPickSpot) {
            const candidateIds = [];
            if (Array.isArray(requestedTablesPayload)) {
                for (const item of requestedTablesPayload) {
                    const tid = typeof item === "object" && item !== null ? (item.tableid ?? item.id) : item;
                    if (tid != null && !isNaN(Number(tid))) candidateIds.push(Number(tid));
                }
            }
            if (candidateIds.length === 0 && tableid != null && !isNaN(Number(tableid))) {
                candidateIds.push(Number(tableid));
            }
            pickSpotTableIds = [...new Set(candidateIds.filter((n) => Number.isFinite(n) && n > 0))];

            if (pickSpotTableIds.length === 0) {
                return res.status(400).json({ message: "Please select a table from the floor plan." });
            }

            const dbTables = await TableModel.find({
                branchid: numericBranchId,
                tableid: { $in: pickSpotTableIds },
                status: true,
            }).lean();

            if (dbTables.length !== pickSpotTableIds.length) {
                return res.status(400).json({ message: "Selected table is unavailable or inactive." });
            }

            const totalCap = dbTables.reduce((sum, t) => sum + (Number(t.capacity) || 0), 0);
            const guestNum = Number(guest) || 0;
            if (guestNum > 0 && totalCap < guestNum) {
                return res.status(400).json({
                    code: "INSUFFICIENT_CAPACITY",
                    message: `Selected table capacity (${totalCap}) cannot accommodate ${guestNum} guests.`,
                });
            }

            // Live POS collision check when booking overlaps right now
            const nowEndMoment = slotWindow.branchNow.clone().add(slotWindow.durationMinutes, "minutes");
            const overlapsNow =
                slotWindow.isTodayInBranchTz &&
                windowsOverlap(slotWindow.startUtc, slotWindow.endWithBufferUtc, slotWindow.branchNow.toDate(), nowEndMoment.toDate());
            if (overlapsNow) {
                const occupiedTable = dbTables.find((t) => String(t.availiblity || "").trim().toLowerCase() === "occupied");
                if (occupiedTable) {
                    return res.status(409).json({
                        code: "TABLE_CURRENTLY_OCCUPIED",
                        message: `Table ${occupiedTable.tableno} is currently occupied. Please select another table or later time.`,
                    });
                }
            }

            const sortedTables = [...dbTables].sort((a, b) =>
                String(a.tableno || "").localeCompare(String(b.tableno || ""), undefined, { numeric: true, sensitivity: "base" })
            );
            const primary = sortedTables[0];
            resolvedAreaId = Number(primary.areaid);
            resolvedAreaName = [...new Set(sortedTables.map((t) => t.areaname).filter(Boolean))].join(", ") || primary.areaname;
            resolvedTableId = Number(primary.tableid);
            resolvedTableNo = sortedTables.map((t) => t.tableno).filter(Boolean).join(", ");
            resolvedCapacity = totalCap;
            assignedTables = sortedTables.map((t) => ({
                areaid: Number(t.areaid),
                areaname: t.areaname || "",
                tableid: Number(t.tableid),
                tableno: t.tableno || "",
                capacity: Number(t.capacity) || 0,
            }));
            tableAssignedBy = "Customer";
            tableAssignedAt = new Date().toISOString();
        }

        let resolvedMembershipMeta = undefined;
        try {
            const adminDb = await resolveAdminConnection(req);
            if (adminDb && (await isOwnerModuleEnabled(adminDb, owner.ownerid, "membership"))) {
                const activeMember = await findActiveMembershipForCustomer({
                    ownerDbConnection,
                    ownerId: owner.ownerid,
                    businessId: businessid,
                    branchId: branchid,
                    customerId: customer.customerid,
                    customerPhone: customer.phone,
                });
                if (activeMember) {
                    resolvedMembershipMeta = {
                        planname: activeMember.planname || activeMember.planSnapshot?.planname || "",
                        badgeText: activeMember.badgeText || activeMember.planSnapshot?.badgeText || "VIP",
                        badgeColor: activeMember.badgeColor || activeMember.planSnapshot?.badgeColor || "#0d9488",
                        priorityReservation: Boolean((activeMember.benefits || activeMember.planSnapshot?.benefits)?.priorityReservation),
                    };
                }
            }
        } catch (memberErr) {
            console.warn("Unable to attach membership metadata to reservation:", memberErr?.message);
        }

        const quoteAreaIds = isPickSpot && assignedTables.length > 0
            ? assignedTables.map((t) => Number(t.areaid)).filter(Boolean)
            : (resolvedAreaId ? [Number(resolvedAreaId)] : []);

        const depositQuote = evaluateDepositQuote({
            branchSettingDoc,
            branchDoc,
            guestCount: guest,
            areaId: resolvedAreaId,
            areaIds: quoteAreaIds,
            slotStartUtc: slotWindow.startUtc,
            timeZone: slotWindow.timezone,
            vipMembership: resolvedMembershipMeta || null,
        });

        let selectedGatewayDoc = null;
        let selectedProvider = "";
        if (depositQuote.required) {
            selectedGatewayDoc = await GatewayModel.findOne({
                ownerid: Number(owner.ownerid),
                businessid: Number(businessid ?? branchDoc?.businessid),
            }).lean();
            const capability = getActivePublicGateways(selectedGatewayDoc, depositQuote.currency);
            if (!capability.onlineEnabled || capability.gateways.length === 0) {
                return res.status(400).json({
                    message: "This branch requires a booking deposit, but no active online payment gateway is configured.",
                });
            }
            const requestedProvider = String(req.body?.provider || "").trim().toLowerCase();
            const chosenGw = requestedProvider && requestedProvider !== "auto"
                ? capability.gateways.find((g) => g.id === requestedProvider)
                : capability.gateways[0];
            if (!chosenGw) {
                return res.status(400).json({
                    message: `${requestedProvider || "Selected"} payment gateway is not enabled or supported for ${depositQuote.currency}.`,
                });
            }
            selectedProvider = chosenGw.id;
        }

        const lockOutcome = await withBranchTableSlotLock(`${owner.dbName}:${numericBranchId}`, async () => {
            if (isPickSpot && pickSpotTableIds.length > 0) {
                const conflicts = await findConflictingReservations({
                    TableReservationModel: OwnerTableReservationModel,
                    branchId: numericBranchId,
                    tableIds: pickSpotTableIds,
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
                        code: "SLOT_TABLE_CONFLICT",
                        message: "This table is already reserved for the selected time slot. Please choose another table or time.",
                    };
                }
            }

            // Generate reservationid business-wise atomically via AtomicCounter
            const nextReservationId = await getNextSequence(
                ownerDbConnection,
                `reservationid:b:${businessid}`,
                {
                    seedModel: OwnerTableReservationModel,
                    seedField: "reservationid",
                    seedMatch: { businessid },
                }
            );
            const nowMs = Date.now();
            const currentDateTime = new Date(nowMs).toISOString();
            const holdExpiresAtUtc = depositQuote.required
                ? new Date(nowMs + (depositQuote.pendingPaymentHoldMinutes || 15) * 60000).toISOString()
                : "";
            const initialStatus = depositQuote.required ? "Pending Payment" : "Pending";
            const initialDeposit = buildInitialDepositSubdoc({
                quote: depositQuote,
                depositStatus: depositQuote.required ? "pending_payment" : "not_required",
                holdExpiresAtUtc,
            });

            const customerReservationData = {
                customerid: customer.customerid,
                customername: customer.customerfirstname + " " + customer.customerlastname,
                phone: customer.phone,
                branchphone: branchphonenumber,
                ownerid,
                fiscalyearid: activeFiscalYear.fiscalyearid,
                reservationid: nextReservationId,
                reservationtype,
                timezone: slotWindow.timezone,
                reservationdate: slotWindow.dateStr,
                reservationtime: slotWindow.time12h,
                guest,
                specialnotes: specialnotes || "",
                areaid: resolvedAreaId,
                tableid: resolvedTableId,
                businessid,
                businessname,
                branchid,
                branchname,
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
                statusLogs: [
                    {
                        newStatus: initialStatus,
                        updatedByEmployeeName: null,
                        updatedAt: currentDateTime
                    }
                ],
                createdAt: currentDateTime,
                updatedAt: currentDateTime
            };

            const ownerReservation = new OwnerTableReservationModel({
                ...customerReservationData,
                ...(resolvedMembershipMeta ? { membership: resolvedMembershipMeta } : {}),
            });
            await ownerReservation.save();

            const TableReservationModel = TableReservation(customerDbConnection);
            const customerReservation = new TableReservationModel(customerReservationData);
            await customerReservation.save();

            return { conflict: false, ownerReservation, customerReservation };
        });

        if (lockOutcome.conflict) {
            return res.status(lockOutcome.statusCode).json({
                code: lockOutcome.code,
                message: lockOutcome.message,
            });
        }
        const { ownerReservation, customerReservation } = lockOutcome;

        if (depositQuote.required) {
            const TableReservationModel = TableReservation(customerDbConnection);
            const transactionRef = generateTransactionRef();
            const rawChannel = String(req.body?.channel || "website").toLowerCase();
            const channel = ["website", "user_app", "pos", "employee_app", "owner_panel"].includes(rawChannel)
                ? rawChannel
                : "website";
            const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
                req,
                provider: selectedProvider,
                channel,
                rawSuccessUrl: req.body?.successUrl,
                rawCancelUrl: req.body?.cancelUrl,
                transactionRef,
            });

            try {
                const session = await createGatewaySession({
                    gatewayDoc: selectedGatewayDoc,
                    provider: selectedProvider,
                    amount: depositQuote.amount,
                    currency: depositQuote.currency,
                    purpose: "reservation_deposit",
                    description: `${businessname || branchDoc?.businessname || "SavoryOps"} - Table Deposit (#${ownerReservation.reservationid})`,
                    customer: {
                        name: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim(),
                        email: customer.email || "",
                        phone: customer.phone || "",
                    },
                    receiptRef: transactionRef,
                    successUrl,
                    cancelUrl,
                    metadata: {
                        ownerId: String(owner.ownerid),
                        businessId: String(businessid ?? branchDoc?.businessid),
                        branchId: String(numericBranchId),
                        reservationMongoId: String(ownerReservation._id),
                        reservationId: String(ownerReservation.reservationid),
                        transactionRef,
                        purpose: "reservation_deposit",
                    },
                });

                const txnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
                    branchId: numericBranchId,
                    businessId: Number(businessid ?? branchDoc?.businessid),
                    currency: session.currency || depositQuote.currency,
                    source: depositQuote,
                });

                const nowIso = new Date().toISOString();
                await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
                await PaymentTransactionModel.create({
                    transactionRef,
                    purpose: "reservation_deposit",
                    ownerid: Number(owner.ownerid),
                    businessid: Number(businessid ?? branchDoc?.businessid),
                    branchid: numericBranchId,
                    fiscalyearid: Number(activeFiscalYear.fiscalyearid),
                    customerid: Number(customer.customerid),
                    customername: ownerReservation.customername || "",
                    customerphone: ownerReservation.phone || "",
                    channel,
                    provider: selectedProvider,
                    mode: session.mode || "sandbox",
                    providerOrderId: session.providerOrderId || "",
                    providerSessionId: session.providerSessionId || "",
                    ...txnCurrencyMeta,
                    amount: depositQuote.amount,
                    status: "created",
                    pendingPayload: {
                        reservationMongoId: String(ownerReservation._id),
                        reservationId: Number(ownerReservation.reservationid),
                        branchid: numericBranchId,
                        ownerid: Number(owner.ownerid),
                        checkoutUrl: session.checkoutUrl || "",
                        approvalUrl: session.approvalUrl || "",
                    },
                    targetEntityId: String(ownerReservation._id),
                    createdAt: nowIso,
                    updatedAt: nowIso,
                });

                await OwnerTableReservationModel.findByIdAndUpdate(ownerReservation._id, {
                    $set: { "deposit.transactionRef": transactionRef, "deposit.paymentProvider": selectedProvider },
                });
                await TableReservationModel.findByIdAndUpdate(customerReservation._id, {
                    $set: { "deposit.transactionRef": transactionRef, "deposit.paymentProvider": selectedProvider },
                });

                let hostedCheckoutUrl = "";
                if (selectedProvider === "razorpay") {
                    const base = getRequestBaseUrl(req);
                    if (base) {
                        hostedCheckoutUrl = `${base}/Customer/Order/RazorpayHostedCheckout/${encodeURIComponent(String(numericBranchId))}/${encodeURIComponent(transactionRef)}`;
                    }
                }

                return res.status(201).json({
                    requiresDeposit: true,
                    message: "Deposit payment initiated to confirm your reservation.",
                    reservation: ownerReservation,
                    customerReservation,
                    quote: depositQuote,
                    transactionRef,
                    provider: selectedProvider,
                    amount: depositQuote.amount,
                    currency: depositQuote.currency,
                    currencySymbol: depositQuote.currencySymbol,
                    session: {
                        ...session,
                        ...(hostedCheckoutUrl ? { hostedCheckoutUrl } : {}),
                    },
                });
            } catch (gatewayErr) {
                // Roll back temporary Pending Payment records so failed gateway session creation never leaves a ghost lock
                await OwnerTableReservationModel.findByIdAndDelete(ownerReservation._id).catch(() => { });
                await TableReservationModel.findByIdAndDelete(customerReservation._id).catch(() => { });
                return res.status(400).json({
                    message: gatewayErr?.message || "Failed to initialize booking deposit payment session.",
                });
            }
        }

        notifyHostsOnReservationEvent({
            owner,
            reservation: ownerReservation,
            ownerReservationId: ownerReservation._id,
            eventType: "created",
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying hosts on new table reservation:", notifyErr.message || notifyErr);
        });

        notifyOwnerOnReservationEvent({
            owner,
            reservation: ownerReservation,
            ownerReservationId: ownerReservation._id,
            eventType: "created",
            adminDb,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying owner on new table reservation:", notifyErr.message || notifyErr);
        });

        return res.status(201).json({ message: "Table reservation added successfully" });
    } catch (error) {
        console.log('Error adding table reservation:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const verify_reservation_deposit_payment = async (req, res) => {
    const body = req.body || {};
    const transactionRef = String(body.transactionRef || body.txn || "").trim();
    let releaseLock = () => {};
    try {
        const providerSessionId = body.verificationPayload?.sessionId || body.sessionId || body.stripe_session_id || "";
        const providerOrderId =
            body.verificationPayload?.razorpay_order_id ||
            body.razorpay_order_id ||
            body.verificationPayload?.orderId ||
            body.orderId ||
            body.paypal_order_id ||
            body.token ||
            "";
        const ownerIdRaw = body.ownerId ?? body.ownerid;
        const reservationIdParam = req.params.reservationId || body.reservationId || null;

        const adminDb = await resolveAdminConnection(req);
        let owner = adminDb ? await resolveOwnerByParam(adminDb, ownerIdRaw) : null;
        let ownerDbConnection = null;
        let txn = null;

        const txnQuery = transactionRef
            ? { transactionRef }
            : providerSessionId
                ? { providerSessionId }
                : providerOrderId
                    ? { providerOrderId }
                    : null;

        if (!txnQuery) {
            return res.status(400).json({ message: "transactionRef or payment reference is required." });
        }

        if (owner && owner.dbName) {
            ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const TxnModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
            txn = await TxnModel.findOne(txnQuery);
        } else if (reservationIdParam) {
            await connectCustomerDB();
            const custDb = getCustomerDBConnection();
            const custRes = await TableReservation(custDb).findOne({ _id: reservationIdParam }).lean();
            if (custRes?.ownerid != null && adminDb) {
                owner = await Owner(adminDb).findOne({ ownerid: Number(custRes.ownerid) });
                if (owner?.dbName) {
                    ownerDbConnection = await getDatabaseConnection(owner.dbName);
                    const TxnModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
                    txn = await TxnModel.findOne(txnQuery);
                }
            }
        } else if (adminDb) {
            const owners = await Owner(adminDb).find({ dbName: { $exists: true, $nin: [null, ""] } }).select("ownerid dbName").lean();
            for (const cand of owners) {
                const conn = await getDatabaseConnection(cand.dbName);
                const TxnModel = conn.models.PaymentTransaction || conn.model("PaymentTransaction", PaymentTransactionSchema);
                const found = await TxnModel.findOne(txnQuery);
                if (found) {
                    owner = cand;
                    ownerDbConnection = conn;
                    txn = found;
                    break;
                }
            }
        }

        if (!txn || !ownerDbConnection || !owner) {
            return res.status(404).json({ message: "Reservation deposit payment transaction not found." });
        }

        releaseLock = await acquireTxnLock(txn.transactionRef);
        const TxnModelLocked = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        txn = await TxnModelLocked.findById(txn._id);
        if (!txn) {
            return res.status(404).json({ message: "Reservation deposit payment transaction not found." });
        }

        if (txn.status === "paid" && txn.targetEntityId) {
            const done = await finalizeReservationDepositTransaction({
                adminDb,
                owner,
                ownerDbConnection,
                txn,
            });
            return res.status(200).json({
                alreadyProcessed: true,
                message: "Reservation deposit paid and booking confirmed.",
                transactionRef: txn.transactionRef,
                reservation: done.reservation,
            });
        }

        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(owner.ownerid),
            businessid: Number(txn.businessid),
        }).lean();

        const verificationResult = await verifyAndCapturePayment({
            gatewayDoc,
            provider: txn.provider,
            verificationPayload: body.verificationPayload || body,
            expectedAmount: Number(txn.amount),
            expectedCurrency: String(txn.currency || "USD"),
            txn,
        });

        const finalized = await finalizeReservationDepositTransaction({
            adminDb,
            owner,
            ownerDbConnection,
            txn,
            verificationResult,
        });

        if (finalized.errorStatus) {
            return res.status(finalized.errorStatus).json({ message: finalized.errorMessage });
        }

        return res.status(200).json({
            alreadyProcessed: Boolean(finalized.alreadyProcessed),
            message: "Reservation deposit verified and booking confirmed.",
            transactionRef: txn.transactionRef,
            reservation: finalized.reservation,
        });
    } catch (error) {
        console.error("Error verifying reservation deposit payment:", error);
        return res.status(400).json({ message: error?.message || "Payment verification failed." });
    } finally {
        releaseLock();
    }
};

const retry_reservation_deposit_session = async (req, res) => {
    try {
        const { reservationId } = req.params;
        await connectCustomerDB();
        const custDb = getCustomerDBConnection();
        const custRes = await TableReservation(custDb).findOne({ _id: reservationId }).lean();
        if (!custRes) return res.status(404).json({ message: "Reservation not found." });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(custRes.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot pay deposit for another customer's reservation." });
        }

        const adminDb = await resolveAdminConnection(req);
        const owner = adminDb ? await Owner(adminDb).findOne({ ownerid: Number(custRes.ownerid) }).lean() : null;
        if (!owner?.dbName) return res.status(404).json({ message: "Owner not found." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerResModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", OwnerTableReservationSchema);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);

        const ownerRes = await OwnerResModel.findOne({
            customerid: custRes.customerid,
            reservationid: custRes.reservationid,
            businessid: custRes.businessid,
            fiscalyearid: custRes.fiscalyearid,
        });
        if (!ownerRes) return res.status(404).json({ message: "Reservation not found." });
        const ownerResStatusLower = String(ownerRes.status || "").trim().toLowerCase();
        if (["expired", "cancelled", "canceled", "rejected", "no show", "noshow", "completed"].includes(ownerResStatusLower)) {
            return res.status(400).json({ message: `Reservation is ${ownerRes.status} and cannot complete deposit payment.` });
        }
        if (ownerRes.deposit?.status !== "pending_payment") {
            return res.status(400).json({ message: "Reservation deposit is not pending payment." });
        }
        if (ownerRes.deposit?.holdExpiresAtUtc && Date.now() > new Date(ownerRes.deposit.holdExpiresAtUtc).getTime()) {
            return res.status(400).json({ message: "Deposit payment window has expired. Please book again." });
        }

        const [branchDoc, gatewayDoc] = await Promise.all([
            BranchModel.findOne({ branchid: Number(ownerRes.branchid) }).lean(),
            GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: Number(ownerRes.businessid) }).lean(),
        ]);

        const currencyCode = String(ownerRes.deposit?.currency || branchDoc?.currency || "USD").toUpperCase();
        const capability = getActivePublicGateways(gatewayDoc, currencyCode);
        if (!capability.onlineEnabled || capability.gateways.length === 0) {
            return res.status(400).json({ message: "No active online payment gateway configured." });
        }
        const reqProvider = String(req.body?.provider || "").trim().toLowerCase();
        const chosenGw = reqProvider && reqProvider !== "auto"
            ? capability.gateways.find((g) => g.id === reqProvider)
            : capability.gateways[0];
        if (!chosenGw) {
            return res.status(400).json({ message: `${reqProvider || "Selected"} payment gateway is not enabled.` });
        }

        const transactionRef = generateTransactionRef();
        const rawChannel = String(req.body?.channel || "website").toLowerCase();
        const channel = ["website", "user_app", "pos", "employee_app", "owner_panel"].includes(rawChannel)
            ? rawChannel
            : "website";
        const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
            req,
            provider: chosenGw.id,
            channel,
            rawSuccessUrl: req.body?.successUrl,
            rawCancelUrl: req.body?.cancelUrl,
            transactionRef,
        });

        const session = await createGatewaySession({
            gatewayDoc,
            provider: chosenGw.id,
            amount: ownerRes.deposit.amount,
            currency: currencyCode,
            purpose: "reservation_deposit",
            description: `${ownerRes.businessname || "SavoryOps"} - Table Deposit (#${ownerRes.reservationid})`,
            customer: { name: ownerRes.customername || "", email: "", phone: ownerRes.phone || "" },
            receiptRef: transactionRef,
            successUrl,
            cancelUrl,
            metadata: {
                ownerId: String(owner.ownerid),
                businessId: String(ownerRes.businessid),
                branchId: String(ownerRes.branchid),
                reservationMongoId: String(ownerRes._id),
                reservationId: String(ownerRes.reservationid),
                transactionRef,
                purpose: "reservation_deposit",
            },
        });

        const retryTxnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: Number(ownerRes.branchid),
            businessId: Number(ownerRes.businessid),
            currency: session.currency || currencyCode,
            source: branchDoc,
        });

        const nowIso = new Date().toISOString();
        await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
        await PaymentTransactionModel.create({
            transactionRef,
            purpose: "reservation_deposit",
            ownerid: Number(owner.ownerid),
            businessid: Number(ownerRes.businessid),
            branchid: Number(ownerRes.branchid),
            fiscalyearid: Number(ownerRes.fiscalyearid),
            customerid: Number(ownerRes.customerid),
            customername: ownerRes.customername || "",
            customerphone: ownerRes.phone || "",
            channel,
            provider: chosenGw.id,
            mode: session.mode || "sandbox",
            providerOrderId: session.providerOrderId || "",
            providerSessionId: session.providerSessionId || "",
            ...retryTxnCurrencyMeta,
            amount: ownerRes.deposit.amount,
            status: "created",
            pendingPayload: {
                reservationMongoId: String(ownerRes._id),
                reservationId: Number(ownerRes.reservationid),
                branchid: Number(ownerRes.branchid),
                ownerid: Number(owner.ownerid),
                checkoutUrl: session.checkoutUrl || "",
                approvalUrl: session.approvalUrl || "",
            },
            targetEntityId: String(ownerRes._id),
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        let hostedCheckoutUrl = "";
        if (chosenGw.id === "razorpay") {
            const base = getRequestBaseUrl(req);
            if (base) {
                hostedCheckoutUrl = `${base}/Customer/Order/RazorpayHostedCheckout/${encodeURIComponent(String(ownerRes.branchid))}/${encodeURIComponent(transactionRef)}`;
            }
        }

        return res.status(200).json({
            transactionRef,
            provider: chosenGw.id,
            amount: ownerRes.deposit.amount,
            currency: currencyCode,
            currencySymbol: branchDoc?.currencysymbol || "$",
            session: {
                ...session,
                ...(hostedCheckoutUrl ? { hostedCheckoutUrl } : {}),
            },
        });
    } catch (error) {
        console.error("Error retrying reservation deposit session:", error);
        return res.status(400).json({ message: error?.message || "Failed to initialize payment session." });
    }
};

const cancel_tablereservation = async (req, res) => {
    try {
        const { reservationId } = req.params;
        const { cancellationreason } = req.body;

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const TableReservationModel = TableReservation(customerDbConnection);
        const reservation = await TableReservationModel.findOne({ _id: reservationId });

        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(reservation.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot cancel another customer's reservation." });
        }

        const currentStatusLower = String(reservation.status || "").trim().toLowerCase();
        if (["cancelled", "canceled", "rejected", "no show", "noshow", "completed", "expired"].includes(currentStatusLower)) {
            return res.status(400).json({ message: `Reservation cannot be cancelled in ${reservation.status} status.` });
        }

        const adminDb = await resolveAdminConnection(req);
        const owner = adminDb ? await Owner(adminDb).findOne({ ownerid: reservation.ownerid }) : null;
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerTableReservationModel = ownerDbConnection.model("TableReservation", OwnerTableReservationSchema);
        const existingOwnerReservation = await OwnerTableReservationModel.findOne({
            customerid: reservation.customerid,
            reservationid: reservation.reservationid,
            businessid: reservation.businessid,
            fiscalyearid: reservation.fiscalyearid,
        });

        const authoritativeReservation = existingOwnerReservation || reservation;
        const depositRes = await processReservationCancellationOrRejection({
            owner,
            ownerDbConnection,
            adminDb,
            req,
            reservation: authoritativeReservation,
            actorRole: "Customer",
            actorName: "Customer",
            cancellationReason: cancellationreason || "",
            isManagerOverride: false,
        });
        if (!depositRes.ok) {
            return res.status(depositRes.errorStatus || 400).json({ message: depositRes.errorMessage });
        }

        const currentDateTime = new Date().toISOString();
        const depPatch = depositRes.depositPatch;
        let logSuffix = "";
        if (depPatch && Number(authoritativeReservation.deposit?.amount) > 0) {
            const cur = depPatch.currency ? `${depPatch.currency} ` : "";
            if (depositRes.refundResult?.refundFailed) {
                logSuffix = " (Deposit Refund Failed)";
            } else if (Number(depPatch.refundedAmount) > 0) {
                logSuffix = ` (Deposit Refunded ${cur}${Number(depPatch.refundedAmount).toFixed(2)})`;
            } else if (depPatch.status === "forfeited") {
                logSuffix = " (Deposit Forfeited)";
            }
        }

        const statusLog = {
            newStatus: `Cancelled${logSuffix}`,
            updatedByEmployeeName: "Customer",
            updatedAt: currentDateTime
        };

        const customerSet = {
            status: "Cancelled",
            cancelreason: cancellationreason || "",
            updatedAt: currentDateTime,
        };
        if (depPatch) customerSet.deposit = depPatch;

        // Update customer's database
        const updatedCustomerReservation = await TableReservationModel.findByIdAndUpdate(
            reservationId,
            {
                $set: customerSet,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        const ownerSet = {
            status: "Cancelled",
            cancelreason: cancellationreason || "",
            updatedAt: currentDateTime,
        };
        if (depPatch) ownerSet.deposit = depPatch;

        // Update owner's database
        const updatedOwnerReservation = await OwnerTableReservationModel.findOneAndUpdate(
            { customerid: reservation.customerid, reservationid: reservation.reservationid, businessid: reservation.businessid, fiscalyearid: reservation.fiscalyearid },
            {
                $set: ownerSet,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        dispatchReservationCancelRefundNotifications({
            owner,
            ownerDbConnection,
            customerDb: customerDbConnection,
            reservation: updatedOwnerReservation || updatedCustomerReservation || authoritativeReservation,
            customerReservation: updatedCustomerReservation,
            statusLabel: "Cancelled",
            cancellationReason: cancellationreason || "",
            notifyPush: true,
        }).catch(() => { });

        notifyHostsOnReservationEvent({
            owner,
            reservation: updatedOwnerReservation || reservation,
            ownerReservationId: updatedOwnerReservation?._id || null,
            eventType: "cancelled",
            reason: cancellationreason || "",
            ownerDbConnection,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying hosts on reservation cancellation:", notifyErr.message || notifyErr);
        });

        notifyOwnerOnReservationEvent({
            owner,
            reservation: updatedOwnerReservation || reservation,
            ownerReservationId: updatedOwnerReservation?._id || null,
            eventType: "cancelled",
            reason: cancellationreason || "",
            adminDb,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying owner on reservation cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({
            message: depositRes.refundResult?.refundFailed
                ? "Reservation cancelled, but online deposit refund could not be completed automatically."
                : "Reservation cancelled successfully",
            reservation: updatedCustomerReservation || updatedOwnerReservation,
            cancellationRefund: depositRes.evaluation || null,
            refundFailed: Boolean(depositRes.refundResult?.refundFailed),
            refundError: depositRes.refundResult?.errorMessage || "",
        });
    } catch (error) {
        console.log('Error cancelling table reservation:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_tablereservations,
    get_tablereservation_details,
    get_deposit_quote,
    add_tablereservation,
    verify_reservation_deposit_payment,
    retry_reservation_deposit_session,
    cancel_tablereservation,
};