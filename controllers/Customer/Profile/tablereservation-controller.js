const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const TableReservation = require("../../../models/Customer/Profile/tablereservation-model");
const OwnerTableReservationSchema = require("../../../models/Owner/Home/tablereservation-model");
const FiscalYearSchema = require("../../../models/Owner/System/Setting/fiscalyear-model");
const Customer = require("../../../models/UserType/customer-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const {
    notifyHostsOnReservationEvent,
    notifyOwnerOnReservationEvent,
} = require("../../../utils/fcmNotificationService");
const { findActiveMembershipForCustomer } = require("../../../utils/membershipValidator");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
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
        const customer = await Customer(req.db).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const TableReservationModel = TableReservation(req.db);
        const [tablereservations, dtSettings] = await Promise.all([
            TableReservationModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 }),
            resolveCustomerDateTimeSettings(customer, req.db),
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

        const TableReservationModel = TableReservation(req.db);
        const reservation = await TableReservationModel.findOne({ _id: reservationId });

        if (!reservation) return res.status(404).json({ message: "Table reservation not found" });

        const dtSettings = await resolveCustomerDateTimeSettings(
            { customerid: reservation.customerid },
            req.db
        );

        return res.status(200).json(attachReservationDateTime(formatReservationVip(reservation), dtSettings));
    } catch (error) {
        console.log('Error fetching table reservation details:', error);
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

        const owner = await Owner(req.db).findOne({ ownerid: ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerTableReservationModel = ownerDbConnection.models.TableReservation || ownerDbConnection.model("TableReservation", OwnerTableReservationSchema);
        const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYearSchema);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);
        const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);

        // Get active fiscal year
        const activeFiscalYear = await FiscalYearModel.findOne({ status: "Active" });
        if (!activeFiscalYear) return res.status(400).json({ message: "No active fiscal year found" });

        const numericBranchId = Number(branchid);
        const [branchHoursDoc, branchSettingDoc] = await Promise.all([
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

            // Generate reservationid business-wise atomically inside lock
            const maxReservationId = await OwnerTableReservationModel.findOne({ businessid: businessid }).sort({ reservationid: -1 });
            const nextReservationId = maxReservationId ? parseInt(maxReservationId.reservationid) + 1 : 1;
            const currentDateTime = new Date().toISOString();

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
                status: "Pending",
                statusLogs: [
                    {
                        newStatus: "Pending",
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

            return { conflict: false, ownerReservation };
        });

        if (lockOutcome.conflict) {
            return res.status(lockOutcome.statusCode).json({
                code: lockOutcome.code,
                message: lockOutcome.message,
            });
        }
        const { ownerReservation } = lockOutcome;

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
            adminDb: req.db,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying owner on new table reservation:", notifyErr.message || notifyErr);
        });

        return res.status(201).json({ message: "Table reservation added successfully" });
    } catch (error) {
        console.log('Error adding table reservation:', error);
        return res.status(500).json({ message: "Server error" });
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

        const owner = await Owner(req.db).findOne({ ownerid: reservation.ownerid });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const currentDateTime = new Date().toISOString();

        const statusLog = {
            newStatus: "Cancelled",
            updatedByEmployeeName: "Customer",
            updatedAt: currentDateTime
        };

        // Update customer's database
        await TableReservationModel.findByIdAndUpdate(
            reservationId,
            {
                status: "Cancelled",
                cancelreason: cancellationreason || "",
                $push: { statusLogs: statusLog },
                updatedAt: currentDateTime
            }
        );

        // Update owner's database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerTableReservationModel = ownerDbConnection.model("TableReservation", OwnerTableReservationSchema);
        const updatedOwnerReservation = await OwnerTableReservationModel.findOneAndUpdate(
            { customerid: reservation.customerid, reservationid: reservation.reservationid, businessid: reservation.businessid, fiscalyearid: reservation.fiscalyearid },
            {
                status: "Cancelled",
                cancelreason: cancellationreason || "",
                $push: { statusLogs: statusLog },
                updatedAt: currentDateTime
            },
            { new: true }
        );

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
            adminDb: req.db,
        }).catch((notifyErr) => {
            console.error("[Notification] Error notifying owner on reservation cancellation:", notifyErr.message || notifyErr);
        });

        return res.status(200).json({ message: "Reservation cancelled successfully" });
    } catch (error) {
        console.log('Error cancelling table reservation:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_tablereservations, get_tablereservation_details, add_tablereservation, cancel_tablereservation };