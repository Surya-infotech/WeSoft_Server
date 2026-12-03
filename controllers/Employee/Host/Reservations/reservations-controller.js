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

const get_reservations = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const ownerIdNum = parseInt(ownerId);
        const branchIdNum = parseInt(branchId);

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);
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
        const TableReservationModel = ownerDbConnection.model("TableReservation", TableReservation);

        const reservation = await TableReservationModel.findOne({ ownerid: ownerIdNum, branchid: branchIdNum, _id: reservationId }).lean();

        if (!reservation) {
            return res.status(404).json({ message: "Reservation not found." });
        }

        const enriched = await enrichReservationsWithGraceInfo(
            ownerDbConnection,
            formatStoredReservationMembership(reservation)
        );
        return res.status(200).json(enriched);
    } catch (error) {
        console.log("Error fetching reservation details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_reservation_status = async (req, res) => {
    try {
        const { ownerId, branchId, reservationId } = req.params;
        const { status, Reason, allowCapacityOverride, forceSeat } = req.body;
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
        const previousStatus = String(effectiveReservation.status || "").trim().toLowerCase();
        const nextStatus = String(status || "").trim().toLowerCase();
        const currentDateTime = new Date().toISOString();
        const statusLog = {
            newStatus: status,
            updatedByEmployeeName: "Host",
            updatedAt: currentDateTime
        };

        // Update owner's database
        const updatedReservation = await TableReservationModel.findOneAndUpdate(
            {
                ownerid: ownerIdNum,
                branchid: branchIdNum,
                fiscalyearid: effectiveReservation.fiscalyearid,
                _id: reservationId
            },
            {
                status,
                cancelreason: Reason || "",
                $push: { statusLogs: statusLog },
                updatedAt: currentDateTime
            },
            { new: true }
        );

        // Update customer's database
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        let updatedCustomerReservation = null;
        if (customerDbConnection) {
            const CustomerTableReservationModel = CustomerTableReservation(customerDbConnection);
            updatedCustomerReservation = await CustomerTableReservationModel.findOneAndUpdate(
                {
                    customerid: effectiveReservation.customerid,
                    reservationid: effectiveReservation.reservationid,
                    fiscalyearid: effectiveReservation.fiscalyearid,
                    businessid: effectiveReservation.businessid
                },
                {
                    status,
                    cancelreason: Reason || "",
                    $push: { statusLogs: statusLog },
                    updatedAt: currentDateTime
                },
                { new: true }
            );
        }

        if (nextStatus && nextStatus !== previousStatus) {
            try {
                await notifyCustomerOnReservationStatusUpdate({
                    reservation: updatedReservation || effectiveReservation,
                    customerReservation: updatedCustomerReservation,
                    status,
                    reason: Reason || "",
                    owner,
                    ownerDbConnection,
                    customerDb: customerDbConnection,
                });
            } catch (notifyErr) {
                console.error("Failed to notify customer on host reservation status update:", notifyErr);
            }
        }

        return res.status(200).json({ message: "Reservation status updated successfully", reservation: formatStoredReservationMembership(updatedReservation) });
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

module.exports = { get_reservations, get_reservation_by_id, update_reservation_status, assign_reservation_table, get_floor_availability };