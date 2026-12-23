const { getDatabaseConnection } = require("../../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const moment = require("moment-timezone");
const Owner = require("../../../../models/UserType/owner-model");
const TableReservation = require("../../../../models/Owner/Home/tablereservation-model");
const BranchHours = require("../../../../models/Owner/Main/branchours-model");
const CustomerTableReservation = require("../../../../models/Customer/Profile/tablereservation-model");
const { notifyCustomerOnReservationStatusUpdate } = require("../../../../utils/fcmNotificationService");
const { formatStoredReservationMembership } = require("../../../../utils/membershipValidator");
const {
    parseRequestedTableIds,
    assignTablesToReservation,
    prepareStatusTransition,
} = require("../../../../utils/reservationAssignmentHelper");
const { buildFloorAvailability, enrichReservationsWithGraceInfo } = require("../../../../utils/reservationSlotHelper");
const { computeLightweightGuestInsight } = require("../../../../utils/customer360Helper");
const { getPublicErrorPayload } = require("../../../../middlewares/securityMiddleware");
const {
    handleHostDepositQuote,
    createHostTableReservation,
    collectHostReservationDeposit,
    createHostReservationDepositLink,
    getHostReservationDepositLinkStatus,
    waiveHostReservationDeposit,
} = require("../../../../utils/hostReservationDepositService");
const {
    evaluateCancellationRefundPolicy,
    processReservationCancellationOrRejection,
    processNoShowDepositForfeiture,
    issueReservationDepositRefund,
    dispatchReservationCancelRefundNotifications,
} = require("../../../../utils/reservationDepositHelper");

const get_reservations = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ownerIdNum = parseInt(ownerId);
        const branchIdNum = parseInt(branchId);

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel =
            ownerDbConnection.models.TableReservation ||
            ownerDbConnection.model("TableReservation", TableReservation);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        // Get branch timezone from branch hours table using branchId
        const branchHours = await BranchHoursModel.findOne({
            ownerid: ownerIdNum,
            branchid: branchIdNum
        }).lean();

        if (!branchHours || !branchHours.timezone) {
            return res.status(400).json({
                message: "Branch hours or timezone not found for this branch."
            });
        }

        const timezone = branchHours.timezone;
        // Current date in branch timezone (for matching reservationdate)
        const currentDateInBranchTz = moment().tz(timezone).format("YYYY-MM-DD");

        // Get reservations for this branch where reservationdate = current date in branch timezone
        const reservations = await TableReservationModel.find({
            ownerid: ownerIdNum,
            branchid: branchIdNum,
            reservationdate: currentDateInBranchTz
        }).sort({ reservationtime: 1, createdAt: 1 }).lean();

        const formatted = await enrichReservationsWithGraceInfo(
            ownerDbConnection,
            formatStoredReservationMembership(reservations)
        );
        return res.status(200).json(formatted);
    } catch (error) {
        console.log("Error fetching reservations:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_reservation_by_id = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const ownerIdNum = parseInt(ownerId);
        const branchIdNum = parseInt(branchId);

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel =
            ownerDbConnection.models.TableReservation ||
            ownerDbConnection.model("TableReservation", TableReservation);

        const reservation = await TableReservationModel.findOne({ ownerid: ownerIdNum, branchid: branchIdNum, _id: reservationId }).lean();

        if (!reservation) {
            return res.status(404).json({ message: "Reservation not found." });
        }

        const [enriched, guestSummary] = await Promise.all([
            enrichReservationsWithGraceInfo(
                ownerDbConnection,
                formatStoredReservationMembership(reservation)
            ),
            computeLightweightGuestInsight({
                ownerDbConnection,
                ownerId: ownerIdNum,
                branchId: branchIdNum,
                customerId: reservation.customerid ?? null,
                phone: reservation.phone || "",
            }),
        ]);
        const detailPayload = {
            ...enriched,
            guestSummary: guestSummary || null,
        };
        if (detailPayload?.deposit?.required) {
            detailPayload.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: detailPayload });
        }
        return res.status(200).json(detailPayload);
    } catch (error) {
        console.log("Error fetching reservation details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_reservation_status = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const {
            status,
            Reason,
            rejectionReason,
            cancellationreason,
            allowCapacityOverride,
            forceSeat,
            managerPin,
            overrideReason,
            overrideAmount,
            isManagerOverride,
        } = req.body;
        const requestedReason = Reason ?? rejectionReason ?? cancellationreason ?? "";
        const requestedTableIds = parseRequestedTableIds(req.body);
        const ownerIdNum = parseInt(ownerId);
        const branchIdNum = parseInt(branchId);

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservation);

        const reservation = await TableReservationModel.findOne({ ownerid: ownerIdNum, branchid: branchIdNum, _id: reservationId });
        if (!reservation) return res.status(404).json({ message: "Reservation not found." });

        const previousStatus = String(reservation.status || "").trim().toLowerCase();
        const nextStatus = String(status || "").trim().toLowerCase();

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
            updatedByRole: "Host",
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
                actorRole: "Host",
                actorName: "Host",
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
                actorName: "Host",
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
            updatedByEmployeeName: depositOutcome.effectiveActorName || "Host",
            updatedAt: currentDateTime
        };

        const ownerUpdateSet = {
            status,
            cancelreason: requestedReason || "",
            updatedAt: currentDateTime,
        };
        if (depPatch) ownerUpdateSet.deposit = depPatch;

        // Update owner's database
        const updatedReservation = await TableReservationModel.findOneAndUpdate(
            {
                ownerid: ownerIdNum,
                branchid: branchIdNum,
                fiscalyearid: effectiveReservation.fiscalyearid,
                _id: reservationId
            },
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
                {
                    customerid: effectiveReservation.customerid,
                    reservationid: effectiveReservation.reservationid,
                    fiscalyearid: effectiveReservation.fiscalyearid,
                    businessid: effectiveReservation.businessid
                },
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
                    console.error("Failed to notify customer on host reservation status update:", notifyErr);
                }
            }
        }

        const formatted = formatStoredReservationMembership(updatedReservation);
        if (formatted?.deposit?.required) {
            formatted.cancellationRefundPreview = evaluateCancellationRefundPolicy({ reservation: formatted });
        }

        return res.status(200).json({
            message: depositOutcome.refundResult?.refundFailed
                ? "Reservation updated, but online deposit refund failed and requires retry."
                : "Reservation status updated successfully",
            reservation: formatted,
            cancellationRefund: depositOutcome.evaluation || null,
            refundFailed: Boolean(depositOutcome.refundResult?.refundFailed),
            refundError: depositOutcome.refundResult?.errorMessage || "",
        });
    } catch (error) {
        console.log("Error updating reservation status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const assign_reservation_table = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const { allowCapacityOverride } = req.body;
        const tableIds = parseRequestedTableIds(req.body);
        const ownerIdNum = parseInt(ownerId);
        const branchIdNum = parseInt(branchId);

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservation);

        const reservation = await TableReservationModel.findOne({
            ownerid: ownerIdNum,
            branchid: branchIdNum,
            _id: reservationId,
        });
        if (!reservation) return res.status(404).json({ message: "Reservation not found." });

        const result = await assignTablesToReservation({
            owner,
            ownerDbConnection,
            reservation,
            tableIds,
            allowCapacityOverride: Boolean(allowCapacityOverride),
            updatedByRole: "Host",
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
        console.log("Error assigning table to reservation (Host):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_floor_availability = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { date, time, guests, duration, excludeReservationId } = req.query;

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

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

        if (!floorData.valid) {
            return res.status(400).json({ message: floorData.message, ...floorData });
        }

        return res.status(200).json(floorData);
    } catch (error) {
        console.log("Error fetching Host floor availability:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_host_deposit_quote = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await handleHostDepositQuote({
            adminDb: req.db,
            owner,
            ownerDbConnection,
            branchId: Number(branchId),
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
        console.log("Error computing host deposit quote:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_host_reservation = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await createHostTableReservation({
            adminDb: req.db,
            owner,
            ownerDbConnection,
            branchId: Number(branchId),
            body: req.body || {},
            req,
            createdByRole: "Host",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(result.status || 201).json({
            ...result,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error creating host reservation:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const collect_host_deposit = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservation);
        const reservation = await TableReservationModel.findOne({ ownerid: Number(ownerId), branchid: Number(branchId), _id: reservationId });
        const result = await collectHostReservationDeposit({
            ownerDbConnection,
            reservation,
            paymentMethod: req.body?.paymentMethod || "Cash",
            transactionRef: req.body?.transactionRef || "",
            collectedByName: req.body?.collectedByName || "Host",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json({
            message: result.message,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error collecting host deposit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_host_deposit_link = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservation);
        const reservation = await TableReservationModel.findOne({ ownerid: Number(ownerId), branchid: Number(branchId), _id: reservationId });
        const result = await createHostReservationDepositLink({
            owner,
            ownerDbConnection,
            reservation,
            provider: req.body?.provider || "auto",
            channel: req.body?.channel || "employee_app",
            collectedByName: req.body?.collectedByName || "Host",
            req,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error creating host deposit link:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error creating host deposit link"));
    }
};

const get_host_deposit_link_status = async (req, res) => {
    try {
        const { ownerId, reservationId, transactionRef } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const result = await getHostReservationDepositLinkStatus({
            ownerDbConnection,
            reservationId,
            transactionRef,
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error polling host deposit link status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const waive_host_deposit = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservation);
        const reservation = await TableReservationModel.findOne({ ownerid: Number(ownerId), branchid: Number(branchId), _id: reservationId });
        const result = await waiveHostReservationDeposit({
            ownerDbConnection,
            reservation,
            managerPin: req.body?.managerPin,
            waiveReason: req.body?.waiveReason || req.body?.reason,
            waivedByFallback: "Manager",
        });
        if (result.errorStatus) return res.status(result.errorStatus).json({ message: result.errorMessage });
        return res.status(200).json({
            message: result.message,
            reservation: formatStoredReservationMembership(result.reservation),
        });
    } catch (error) {
        console.log("Error waiving host deposit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const refund_host_deposit = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner || !owner.dbName) return res.status(404).json({ message: "Owner not found." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel =
            ownerDbConnection.models.TableReservation ||
            ownerDbConnection.model("TableReservation", TableReservation);
        const reservation = await TableReservationModel.findOne({
            ownerid: Number(ownerId),
            branchid: Number(branchId),
            _id: reservationId,
        });
        if (!reservation) return res.status(404).json({ message: "Reservation not found." });

        const result = await issueReservationDepositRefund({
            owner,
            ownerDbConnection,
            adminDb: req.db,
            req,
            reservation,
            amount: req.body?.amount,
            managerPin: req.body?.managerPin,
            reason: req.body?.reason || req.body?.overrideReason || "",
            actorName: "Host",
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
        console.log("Error refunding host reservation deposit:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_reservations,
    get_reservation_by_id,
    update_reservation_status,
    assign_reservation_table,
    get_floor_availability,
    get_host_deposit_quote,
    add_host_reservation,
    collect_host_deposit,
    create_host_deposit_link,
    get_host_deposit_link_status,
    waive_host_deposit,
    refund_host_deposit,
};