const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const Owner = require("../../../models/UserType/owner-model");
const TableReservationSchema = require("../../../models/Owner/Home/tablereservation-model");
const CustomerTableReservation = require("../../../models/Customer/Profile/tablereservation-model");
const moment = require("moment-timezone");
const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const { normalizePhoneDigits } = require("../../../utils/customer360Helper");
const { notifyCustomerOnReservationStatusUpdate } = require("../../../utils/fcmNotificationService");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { formatStoredReservationMembership } = require("../../../utils/membershipValidator");
const {
    parseRequestedTableIds,
    assignTablesToReservation,
    prepareStatusTransition,
} = require("../../../utils/reservationAssignmentHelper");
const { enrichReservationsWithGraceInfo, buildFloorAvailability } = require("../../../utils/reservationSlotHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");
const {
    handleHostDepositQuote,
    createHostTableReservation,
    collectHostReservationDeposit,
    createHostReservationDepositLink,
    getHostReservationDepositLinkStatus,
    waiveHostReservationDeposit,
} = require("../../../utils/hostReservationDepositService");
const {
    evaluateCancellationRefundPolicy,
    processReservationCancellationOrRejection,
    processNoShowDepositForfeiture,
    issueReservationDepositRefund,
    dispatchReservationCancelRefundNotifications,
} = require("../../../utils/reservationDepositHelper");

const attachCustomerMongoIds = async (ownerDbConnection, reservations) => {
    const list = Array.isArray(reservations) ? reservations : [];
    if (list.length === 0) return list;

    try {
        const OwnerCustomerModel =
            ownerDbConnection.models.OwnerCustomer ||
            ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

        const customerIds = [
            ...new Set(
                list
                    .map((r) => Number(r?.customerid))
                    .filter((n) => Number.isFinite(n) && n > 0)
            ),
        ];
        const phones = [
            ...new Set(
                list.map((r) => String(r?.phone || "").trim()).filter(Boolean)
            ),
        ];

        const orClauses = [];
        if (customerIds.length > 0) orClauses.push({ customerid: { $in: customerIds } });
        if (phones.length > 0) orClauses.push({ phone: { $in: phones } });

        const matchedCustomers =
            orClauses.length > 0
                ? await OwnerCustomerModel.find(
                      orClauses.length > 1 ? { $or: orClauses } : orClauses[0],
                      { _id: 1, customerid: 1, phone: 1 }
                  ).lean()
                : [];

        const byNumericId = new Map();
        const byPhone = new Map();
        const byDigits = new Map();
        for (const c of matchedCustomers) {
            const mongoId = String(c._id);
            if (c.customerid != null) byNumericId.set(Number(c.customerid), mongoId);
            if (c.phone) {
                byPhone.set(String(c.phone).trim(), mongoId);
                const digits = normalizePhoneDigits(c.phone);
                if (digits) byDigits.set(digits, mongoId);
            }
        }

        return list.map((r) => {
            const cid = Number(r?.customerid);
            const rawPhone = String(r?.phone || "").trim();
            const phoneDigits = normalizePhoneDigits(rawPhone);
            const customerMongoId =
                (Number.isFinite(cid) && cid > 0 ? byNumericId.get(cid) : null) ||
                (rawPhone ? byPhone.get(rawPhone) : null) ||
                (phoneDigits ? byDigits.get(phoneDigits) : null) ||
                null;
            return { ...r, customerMongoId };
        });
    } catch (err) {
        console.log("Error resolving customerMongoId on reservations:", err?.message || err);
        return list;
    }
};

const get_tablereservations = async (req, res) => {
    try {
        const { selectedFiscalYear, selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservationSchema);

        const result = await paginateQuery(TableReservationModel, req.query, {
            baseFilter: {
                fiscalyearid: parseInt(selectedFiscalYear),
                branchid: parseInt(selectedBranch)
            },
            searchFields: ['customername', 'customerphone', 'email', 'reservationstatus', 'tableno', 'specialrequest', 'reservationtype'],
            defaultSort: { reservationid: -1 },
            customFilter: (filter, queryParams) => {
                if (queryParams.search) {
                    const raw = String(queryParams.search).trim();
                    const num = parseInt(raw.replace('#', ''), 10);
                    if (!isNaN(num) && String(num) === raw.replace('#', '')) {
                        if (filter.$or) {
                            filter.$or.push({ reservationid: num });
                        }
                    }
                }
                return filter;
            }
        });

        const formattedWithGrace = await enrichReservationsWithGraceInfo(
            ownerDbConnection,
            formatStoredReservationMembership(result.data || [])
        );
        const enrichedReservations = await attachCustomerMongoIds(ownerDbConnection, formattedWithGrace);

        if (result.isPaginated) {
            return res.status(200).json({
                tablereservations: enrichedReservations,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(enrichedReservations);
    } catch (error) {
        console.log("Error fetching table reservations:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_tablereservation_details = async (req, res) => {
    try {
        const { id } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservationSchema);
        const MiscSettingModel = ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY/MM/DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone;

        const formatDateTime = (dateString) => {
            if (!dateString) return null;
            let m = moment(dateString);
            if (timeZone) {
                m = m.tz(timeZone);
            }
            return m.format(`${dateFormat} ${timeFormat}`);
        };

        const reservation = await TableReservationModel.findOne({ _id: id });

        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

        const formattedStatusLogs = (reservation.statusLogs || []).map(log => ({
            ...log.toObject(),
            updatedAt: formatDateTime(log.updatedAt)
        }));

        const formattedReservation = await enrichReservationsWithGraceInfo(
            ownerDbConnection,
            formatStoredReservationMembership({
                ...reservation.toObject(),
                statusLogs: formattedStatusLogs
            })
        );
        const [enrichedReservation] = await attachCustomerMongoIds(ownerDbConnection, [formattedReservation]);
        const detailPayload = enrichedReservation || formattedReservation;
        if (detailPayload?.deposit?.required) {
            detailPayload.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: detailPayload });
        }

        return res.status(200).json(detailPayload);
    } catch (error) {
        console.log("Error fetching table reservation details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tablereservation_status = async (req, res) => {
    try {
        const { id } = req.params;
        const {
            status,
            rejectionReason,
            cancellationreason,
            allowCapacityOverride,
            forceSeat,
            managerPin,
            overrideReason,
            overrideAmount,
            isManagerOverride,
        } = req.body;
        const requestedReason = rejectionReason ?? cancellationreason ?? "";
        const requestedTableIds = parseRequestedTableIds(req.body);

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);

        const reservation = await TableReservationModel.findOne({ _id: id });
        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

        const previousStatus = String(reservation.status || "").trim().toLowerCase();
        const nextStatus = String(status || "").trim().toLowerCase();

        // Guard idempotency and block transitions out of terminal states
        const TERMINAL_STATUSES = ["completed", "cancelled", "canceled", "rejected", "no show", "noshow", "expired"];
        if (TERMINAL_STATUSES.includes(previousStatus)) {
            return res.status(400).json({ message: `Reservation is already ${reservation.status} and cannot transition to ${status}.` });
        }

        const transitionCheck = await prepareStatusTransition({
            owner,
            ownerDbConnection,
            reservation,
            nextStatusRaw: status,
            tableIds: requestedTableIds,
            allowCapacityOverride: Boolean(allowCapacityOverride),
            forceSeat: Boolean(forceSeat),
            updatedByRole: "Owner",
        });

        if (!transitionCheck.ok) {
            return res.status(transitionCheck.statusCode || 400).json({
                message: transitionCheck.message,
                code: transitionCheck.code,
                conflict: transitionCheck.conflict,
                occupiedTables: transitionCheck.occupiedTables,
            });
        }

        const effectiveReservation = transitionCheck.reservation || reservation;
        let depositOutcome = { ok: true, depositPatch: null, evaluation: null, refundResult: null };

        if (["cancelled", "canceled", "rejected"].includes(nextStatus)) {
            depositOutcome = await processReservationCancellationOrRejection({
                owner,
                ownerDbConnection,
                adminDb: req.db,
                req,
                reservation: effectiveReservation,
                actorRole: "Owner",
                actorName: "Owner",
                cancellationReason: requestedReason,
                managerPin,
                overrideReason,
                overrideAmount,
                isManagerOverride: Boolean(isManagerOverride),
            });
            if (!depositOutcome.ok) {
                return res.status(depositOutcome.errorStatus || 400).json({ message: depositOutcome.errorMessage });
            }
        } else if (["no show", "noshow"].includes(nextStatus)) {
            depositOutcome = await processNoShowDepositForfeiture({
                owner,
                ownerDbConnection,
                adminDb: req.db,
                req,
                reservation: effectiveReservation,
                actorName: "Owner",
            });
        }

        const currentDateTime = new Date().toISOString();
        const depPatch = depositOutcome.depositPatch;
        let logSuffix = "";
        if (depPatch && Number(effectiveReservation.deposit?.amount) > 0) {
            const cur = depPatch.currency ? `${depPatch.currency} ` : "";
            if (depositOutcome.refundResult?.refundFailed) {
                logSuffix = " (Deposit Refund Failed)";
            } else if (Number(depPatch.refundedAmount) > 0) {
                logSuffix = ` (Deposit Refunded ${cur}${Number(depPatch.refundedAmount).toFixed(2)})`;
            } else if (depPatch.status === "forfeited") {
                logSuffix = " (Deposit Forfeited)";
            }
        }

        const statusLog = {
            newStatus: `${status}${logSuffix}`,
            updatedByEmployeeName: depositOutcome.effectiveActorName || "Owner",
            updatedAt: currentDateTime
        };

        const ownerUpdateSet = {
            status,
            cancelreason: requestedReason || "",
            updatedAt: currentDateTime,
        };
        if (depPatch) ownerUpdateSet.deposit = depPatch;

        // Update owner's database
        const updatedReservation = await TableReservationModel.findByIdAndUpdate(
            id,
            {
                $set: ownerUpdateSet,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        // Update customer's database
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        let updatedCustomerReservation = null;
        if (customerDbConnection) {
            const CustomerTableReservationModel = CustomerTableReservation(customerDbConnection);
            const customerUpdateSet = {
                status,
                cancelreason: requestedReason || "",
                updatedAt: currentDateTime,
            };
            if (depPatch) customerUpdateSet.deposit = depPatch;
            updatedCustomerReservation = await CustomerTableReservationModel.findOneAndUpdate(
                { customerid: effectiveReservation.customerid, reservationid: effectiveReservation.reservationid, businessid: effectiveReservation.businessid, fiscalyearid: effectiveReservation.fiscalyearid },
                {
                    $set: customerUpdateSet,
                    $push: { statusLogs: statusLog },
                },
                { new: true }
            );
        }

        if (nextStatus && nextStatus !== previousStatus) {
            if (["cancelled", "canceled", "rejected", "no show", "noshow"].includes(nextStatus)) {
                dispatchReservationCancelRefundNotifications({
                    owner,
                    ownerDbConnection,
                    customerDb: customerDbConnection,
                    reservation: updatedReservation || effectiveReservation,
                    customerReservation: updatedCustomerReservation,
                    statusLabel: status,
                    cancellationReason: requestedReason || "",
                    notifyPush: true,
                }).catch(() => {});
            } else {
                try {
                    await notifyCustomerOnReservationStatusUpdate({
                        reservation: updatedReservation || effectiveReservation,
                        customerReservation: updatedCustomerReservation,
                        status,
                        reason: requestedReason || "",
                        owner,
                        ownerDbConnection,
                        customerDb: customerDbConnection,
                    });
                } catch (notifyErr) {
                    console.error("Failed to notify customer on reservation status update:", notifyErr);
                }
            }
        }

        const responsePayload = formatStoredReservationMembership(updatedReservation);
        if (responsePayload?.deposit?.required) {
            responsePayload.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: responsePayload });
        }

        return res.status(200).json({
            message: depositOutcome.refundResult?.refundFailed
                ? "Reservation updated, but online deposit refund failed and can be retried."
                : "Reservation status updated successfully",
            reservation: responsePayload,
            cancellationRefund: depositOutcome.evaluation || null,
            refundFailed: Boolean(depositOutcome.refundResult?.refundFailed),
            refundError: depositOutcome.refundResult?.errorMessage || "",
        });
    } catch (error) {
        console.log("Error updating table reservation status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assign_tablereservation_table = async (req, res) => {
    try {
        const { ownerId, id } = req.params;
        const { allowCapacityOverride } = req.body;
        const tableIds = parseRequestedTableIds(req.body);

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);

        const reservation = await TableReservationModel.findOne({ _id: id });
        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

        const result = await assignTablesToReservation({
            owner,
            ownerDbConnection,
            reservation,
            tableIds,
            allowCapacityOverride: Boolean(allowCapacityOverride),
            updatedByRole: "Owner",
        });

        if (!result.ok) {
            return res.status(result.statusCode || 400).json({
                message: result.message,
                code: result.code,
                conflict: result.conflict,
            });
        }

        return res.status(200).json({
            message: "Table assigned to reservation successfully",
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error assigning table to reservation (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_owner_reservation_deposit_quote = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await handleHostDepositQuote({
            adminDb: req.db,
            owner,
            ownerDbConnection,
            branchId: req.body?.branchId ?? req.body?.branchid,
            guestCount: req.body?.guestCount ?? req.body?.guest ?? 1,
            areaId: req.body?.areaId ?? req.body?.areaid ?? null,
            areaIds: Array.isArray(req.body?.areaIds) ? req.body.areaIds : [],
            reservationDate: req.body?.reservationDate ?? req.body?.reservationdate ?? "",
            reservationTime: req.body?.reservationTime ?? req.body?.reservationtime ?? "",
            slotStartUtc: req.body?.slotStartUtc || null,
            customerId: req.body?.customerId ?? null,
            phone: req.body?.phone || "",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error computing owner reservation deposit quote:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_host_tablereservation = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await createHostTableReservation({
            adminDb: req.db,
            owner,
            ownerDbConnection,
            branchId: branchId ?? req.body?.branchId ?? req.body?.branchid,
            body: req.body || {},
            req,
            createdByRole: "Owner",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(result.status || 201).json({
            ...result,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error creating host reservation (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const collect_reservation_deposit = async (req, res) => {
    try {
        const { ownerId, id } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);
        const reservation = await TableReservationModel.findOne({ _id: id });
        const result = await collectHostReservationDeposit({
            ownerDbConnection,
            reservation,
            paymentMethod: req.body?.paymentMethod || "Cash",
            transactionRef: req.body?.transactionRef || "",
            collectedByName: req.body?.collectedByName || "Owner",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json({
            message: result.message,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error collecting deposit (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_reservation_deposit_link = async (req, res) => {
    try {
        const { ownerId, id } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);
        const reservation = await TableReservationModel.findOne({ _id: id });
        const result = await createHostReservationDepositLink({
            owner,
            ownerDbConnection,
            reservation,
            provider: req.body?.provider || "auto",
            channel: req.body?.channel || "owner_panel",
            collectedByName: req.body?.collectedByName || "Owner",
            req,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error creating reservation deposit link (Owner):", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error creating reservation deposit link"));
    }
};

const get_reservation_deposit_link_status = async (req, res) => {
    try {
        const { ownerId, id, transactionRef } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await getHostReservationDepositLinkStatus({
            ownerDbConnection,
            reservationId: id,
            transactionRef,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error checking reservation deposit link status (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const waive_reservation_deposit = async (req, res) => {
    try {
        const { ownerId, id } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);
        const reservation = await TableReservationModel.findOne({ _id: id });
        const result = await waiveHostReservationDeposit({
            ownerDbConnection,
            reservation,
            managerPin: req.body?.managerPin,
            waiveReason: req.body?.waiveReason || req.body?.reason,
            waivedByFallback: "Owner",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json({
            message: result.message,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error waiving reservation deposit (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const refund_reservation_deposit = async (req, res) => {
    try {
        const { ownerId, id } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel =
            ownerDbConnection.models.TableReservation ||
            ownerDbConnection.model("TableReservation", TableReservationSchema);
        const reservation = await TableReservationModel.findOne({ _id: id });
        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

        const result = await issueReservationDepositRefund({
            owner,
            ownerDbConnection,
            adminDb: req.db,
            req,
            reservation,
            amount: req.body?.amount,
            managerPin: req.body?.managerPin,
            reason: req.body?.reason || req.body?.overrideReason || "",
            actorName: "Owner",
            isRetry: Boolean(req.body?.isRetry),
        });

        if (result.errorStatus) {
            return res.status(result.errorStatus).json({
                message: result.errorMessage,
                refundFailed: Boolean(result.refundFailed),
                reservation: result.reservation ? formatStoredReservationMembership(result.reservation) : undefined,
            });
        }

        const formatted = formatStoredReservationMembership(result.reservation);
        if (formatted?.deposit?.required) {
            formatted.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: formatted });
        }

        return res.status(200).json({
            message: result.message,
            reservation: formatted,
            refundResult: result.refundResult,
        });
    } catch (error) {
        console.log("Error refunding reservation deposit (Owner):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_owner_floor_availability = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { date, time, guests, duration, excludeReservationId } = req.query;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const floorData = await buildFloorAvailability({
            ownerDbConnection,
            branchId: Number(branchId),
            dateStr: date,
            timeStr: time,
            guests: guests ? Number(guests) : 0,
            durationMinutes: duration ? Number(duration) : null,
            excludeReservationId: excludeReservationId || null,
            includeBookingInfo: true,
            allowPast: true,
        });
        if (!floorData.valid) return res.status(400).json({ message: floorData.message, ...floorData });
        return res.status(200).json(floorData);
    } catch (error) {
        console.log("Error fetching Owner floor availability:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_tablereservations,
    get_tablereservation_details,
    update_tablereservation_status,
    assign_tablereservation_table,
    get_owner_reservation_deposit_quote,
    add_host_tablereservation,
    collect_reservation_deposit,
    create_reservation_deposit_link,
    get_reservation_deposit_link_status,
    waive_reservation_deposit,
    refund_reservation_deposit,
    get_owner_floor_availability,
};