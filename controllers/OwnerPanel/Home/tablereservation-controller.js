const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const Owner = require("../../../models/UserType/owner-model");
const TableReservationSchema = require("../../../models/Owner/Home/tablereservation-model");
const CustomerTableReservation = require("../../../models/Customer/Profile/tablereservation-model");
const moment = require("moment-timezone");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const { notifyCustomerOnReservationStatusUpdate } = require("../../../utils/fcmNotificationService");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { formatStoredReservationMembership } = require("../../../utils/membershipValidator");
const {
    parseRequestedTableIds,
    assignTablesToReservation,
    prepareStatusTransition,
} = require("../../../utils/reservationAssignmentHelper");
const { enrichReservationsWithGraceInfo } = require("../../../utils/reservationSlotHelper");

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

        if (result.isPaginated) {
            return res.status(200).json({
                tablereservations: formattedWithGrace,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(formattedWithGrace);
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

        return res.status(200).json(formattedReservation);
    } catch (error) {
        console.log("Error fetching table reservation details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_tablereservation_status = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, rejectionReason, allowCapacityOverride, forceSeat } = req.body;
        const requestedTableIds = parseRequestedTableIds(req.body);

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", TableReservationSchema);

        const reservation = await TableReservationModel.findOne({ _id: id });
        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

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
        const previousStatus = String(effectiveReservation.status || "").trim().toLowerCase();
        const nextStatus = String(status || "").trim().toLowerCase();
        const currentDateTime = new Date().toISOString();

        const statusLog = {
            newStatus: status,
            updatedByEmployeeName: "Owner",
            updatedAt: currentDateTime
        };

        // Update owner's database
        const updatedReservation = await TableReservationModel.findByIdAndUpdate(
            id,
            {
                status,
                cancelreason: rejectionReason || "",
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
                { customerid: effectiveReservation.customerid, reservationid: effectiveReservation.reservationid, businessid: effectiveReservation.businessid, fiscalyearid: effectiveReservation.fiscalyearid },
                {
                    status,
                    cancelreason: rejectionReason || "",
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
                    reason: rejectionReason || "",
                    owner,
                    ownerDbConnection,
                    customerDb: customerDbConnection,
                });
            } catch (notifyErr) {
                console.error("Failed to notify customer on reservation status update:", notifyErr);
            }
        }

        return res.status(200).json({ message: "Reservation status updated successfully", reservation: formatStoredReservationMembership(updatedReservation) });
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

module.exports = { get_tablereservations, get_tablereservation_details, update_tablereservation_status, assign_tablereservation_table };