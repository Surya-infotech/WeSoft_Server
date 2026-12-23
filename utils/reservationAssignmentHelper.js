const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const Table = require("../models/Owner/ManageTable/table-model");
const Order = require("../models/Owner/Home/Order-model");
const BranchHours = require("../models/Owner/Main/branchours-model");
const BranchSetting = require("../models/Owner/Main/branchsetting-model");
const TableReservationSchema = require("../models/Owner/Home/tablereservation-model");
const CustomerTableReservation = require("../models/Customer/Profile/tablereservation-model");
const { notifyCustomerOnReservationStatusUpdate } = require("./fcmNotificationService");
const {
    resolveBranchReservationSettings,
    extractReservationTableIds,
    resolveReservationSlotWindow,
    findConflictingReservations,
    withBranchTableSlotLock,
} = require("./reservationSlotHelper");

const getOrCompile = (conn, name, schema) => conn.models[name] || conn.model(name, schema);

const ACTIVE_ORDER_FINAL_STATUSES = [
    "Completed",
    "Complete",
    "Cancelled",
    "Canceled",
    "Delivered",
];

/**
 * Normalizes body payload into numeric tableIds array.
 */
function parseRequestedTableIds(body = {}) {
    const raw = [];
    if (Array.isArray(body.tables)) {
        for (const item of body.tables) {
            const id = typeof item === "object" && item !== null ? (item.tableid ?? item.id) : item;
            if (id != null && !isNaN(Number(id))) raw.push(Number(id));
        }
    }
    if (Array.isArray(body.tableIds)) {
        for (const id of body.tableIds) {
            if (id != null && !isNaN(Number(id))) raw.push(Number(id));
        }
    }
    if (raw.length === 0 && body.tableid != null && !isNaN(Number(body.tableid))) {
        raw.push(Number(body.tableid));
    }
    return [...new Set(raw.filter((n) => Number.isFinite(n) && n > 0))];
}

/**
 * Syncs CustomerDB reservation record matching OwnerDB reservation.
 */
async function syncCustomerReservation(reservation, updateFields, statusLog = null) {
    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    if (!customerDbConnection) return { customerDbConnection: null, updatedCustomerReservation: null };

    const CustomerModel = CustomerTableReservation(customerDbConnection);
    const updateDoc = { $set: updateFields };
    if (statusLog) {
        updateDoc.$push = { statusLogs: statusLog };
    }

    const updatedCustomerReservation = await CustomerModel.findOneAndUpdate(
        {
            customerid: reservation.customerid,
            reservationid: reservation.reservationid,
            fiscalyearid: reservation.fiscalyearid,
            businessid: reservation.businessid,
        },
        updateDoc,
        { new: true }
    );

    return { customerDbConnection, updatedCustomerReservation };
}

/**
 * Validates and assigns one or more tables to a reservation with atomic slot-lock checks
 * and OwnerDB <-> CustomerDB synchronization.
 */
async function assignTablesToReservation({
    owner,
    ownerDbConnection,
    reservation,
    tableIds = [],
    allowCapacityOverride = false,
    updatedByRole = "Owner",
    requireCapacityCheck = true,
}) {
    if (!Array.isArray(tableIds) || tableIds.length === 0) {
        return { ok: false, statusCode: 400, message: "Please select at least one table to assign." };
    }

    const TableModel = getOrCompile(ownerDbConnection, "Table", Table);
    const BranchHoursModel = getOrCompile(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", TableReservationSchema);

    const [tablesDocs, branchHoursDoc, branchSettingDoc] = await Promise.all([
        TableModel.find({ branchid: Number(reservation.branchid), tableid: { $in: tableIds } }).lean(),
        BranchHoursModel.findOne({ branchid: Number(reservation.branchid) }).lean(),
        BranchSettingModel.findOne({ branchid: Number(reservation.branchid) }).lean(),
    ]);

    if (tablesDocs.length !== tableIds.length) {
        return {
            ok: false,
            statusCode: 404,
            message: "One or more selected tables were not found in this branch.",
        };
    }

    const inactiveTable = tablesDocs.find((t) => t.status === false);
    if (inactiveTable) {
        return {
            ok: false,
            statusCode: 400,
            message: `Table ${inactiveTable.tableno} is inactive and cannot be assigned.`,
        };
    }

    const totalCapacity = tablesDocs.reduce((sum, t) => sum + (Number(t.capacity) || 0), 0);
    const guestCount = Number(reservation.guest) || 0;
    if (requireCapacityCheck && !allowCapacityOverride && guestCount > 0 && totalCapacity < guestCount) {
        return {
            ok: false,
            statusCode: 400,
            code: "INSUFFICIENT_CAPACITY",
            message: `Selected table capacity (${totalCapacity}) is less than party size (${guestCount}).`,
        };
    }

    const settings = resolveBranchReservationSettings(branchSettingDoc);
    const slotWindow = resolveReservationSlotWindow(
        reservation,
        branchHoursDoc?.timezone || reservation.timezone || "UTC",
        settings.defaultDurationMinutes,
        settings.bufferMinutes
    );

    const lockKey = `${owner?.dbName || ownerDbConnection?.name || "db"}:${reservation.branchid}`;
    const lockResult = await withBranchTableSlotLock(lockKey, async () => {
        if (slotWindow) {
            const conflicts = await findConflictingReservations({
                TableReservationModel: ReservationModel,
                branchId: Number(reservation.branchid),
                tableIds,
                startUtc: slotWindow.startUtc,
                endWithBufferUtc: slotWindow.endWithBufferUtc,
                timezone: branchHoursDoc?.timezone || reservation.timezone || "UTC",
                defaultDurationMinutes: settings.defaultDurationMinutes,
                defaultBufferMinutes: settings.bufferMinutes,
                excludeReservationId: reservation._id,
                holdPendingSlots: settings.holdPendingSlots,
                noShowGraceMinutes: settings.noShowGraceMinutes,
            });

            if (conflicts.length > 0) {
                const c = conflicts[0];
                return {
                    ok: false,
                    statusCode: 409,
                    code: "SLOT_TABLE_CONFLICT",
                    message: `Selected table is already locked by reservation #${c.reservationid} (${c.reservationtime}).`,
                    conflict: {
                        reservationid: c.reservationid,
                        customername: c.customername,
                        reservationtime: c.reservationtime,
                        status: c.status,
                    },
                };
            }
        }

        const sortedTables = [...tablesDocs].sort((a, b) =>
            String(a.tableno || "").localeCompare(String(b.tableno || ""), undefined, { numeric: true, sensitivity: "base" })
        );
        const primary = sortedTables[0];
        const combinedTableno = sortedTables.map((t) => t.tableno).filter(Boolean).join(", ");
        const combinedAreaname = [...new Set(sortedTables.map((t) => t.areaname).filter(Boolean))].join(", ");
        const assignedTables = sortedTables.map((t) => ({
            areaid: Number(t.areaid),
            areaname: t.areaname || "",
            tableid: Number(t.tableid),
            tableno: t.tableno || "",
            capacity: Number(t.capacity) || 0,
        }));

        const nowIso = new Date().toISOString();
        const previousTableLabel = reservation.tableno ? String(reservation.tableno) : "Unassigned";
        const statusLog = {
            newStatus: `${reservation.status} (Table ${previousTableLabel} -> ${combinedTableno})`,
            updatedByEmployeeName: updatedByRole,
            updatedAt: nowIso,
        };

        const assignmentFields = {
            areaid: Number(primary.areaid),
            areaname: combinedAreaname || primary.areaname || "",
            tableid: Number(primary.tableid),
            tableno: combinedTableno,
            capacity: totalCapacity,
            assignedTables,
            tableAssignedBy: updatedByRole,
            tableAssignedAt: nowIso,
            durationMinutes: reservation.durationMinutes || settings.defaultDurationMinutes,
            bufferMinutes: reservation.bufferMinutes ?? settings.bufferMinutes,
            ...(slotWindow
                ? {
                    slotStartUtc: slotWindow.startUtc instanceof Date ? slotWindow.startUtc.toISOString() : slotWindow.startUtc,
                    slotEndUtc: slotWindow.endWithBufferUtc instanceof Date ? slotWindow.endWithBufferUtc.toISOString() : slotWindow.endWithBufferUtc,
                }
                : {}),
            updatedAt: nowIso,
        };

        const updatedReservation = await ReservationModel.findByIdAndUpdate(
            reservation._id,
            {
                $set: assignmentFields,
                $push: { statusLogs: statusLog },
            },
            { new: true }
        );

        return { ok: true, updatedReservation, assignmentFields, statusLog, combinedTableno, previousTableLabel };
    });

    if (!lockResult.ok) return lockResult;
    const { updatedReservation, assignmentFields, statusLog, combinedTableno, previousTableLabel } = lockResult;

    const { customerDbConnection, updatedCustomerReservation } = await syncCustomerReservation(
        reservation,
        assignmentFields,
        statusLog
    );

    if (String(reservation.status || "").toLowerCase() === "confirmed" && previousTableLabel !== combinedTableno) {
        notifyCustomerOnReservationStatusUpdate({
            reservation: updatedReservation || reservation,
            customerReservation: updatedCustomerReservation,
            status: updatedReservation?.status || reservation.status,
            reason: `Assigned to table ${combinedTableno}`,
            owner,
            ownerDbConnection,
            customerDb: customerDbConnection,
        }).catch((err) => {
            console.warn("Unable to notify customer on table reassignment:", err?.message || err);
        });
    }

    return { ok: true, statusCode: 200, reservation: updatedReservation };
}

/**
 * Validates reservation status transition against table slot locks and updates live Table.availiblity.
 */
async function prepareStatusTransition({
    owner,
    ownerDbConnection,
    reservation,
    nextStatusRaw,
    tableIds = [],
    allowCapacityOverride = false,
    forceSeat = false,
    updatedByRole = "Owner",
}) {
    const previousStatus = String(reservation.status || "").trim().toLowerCase();
    const nextStatus = String(nextStatusRaw || "").trim().toLowerCase();

    let workingReservation = reservation;

    // Optional table assignment carried inside Confirm / Seated request
    if (tableIds.length > 0 && (nextStatus === "confirmed" || nextStatus === "seated")) {
        const assignRes = await assignTablesToReservation({
            owner,
            ownerDbConnection,
            reservation: workingReservation,
            tableIds,
            allowCapacityOverride,
            updatedByRole,
            requireCapacityCheck: !allowCapacityOverride,
        });
        if (!assignRes.ok) return assignRes;
        workingReservation = assignRes.reservation;
    }

    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", TableReservationSchema);
    const BranchHoursModel = getOrCompile(ownerDbConnection, "BranchHours", BranchHours);
    const BranchSettingModel = getOrCompile(ownerDbConnection, "BranchSetting", BranchSetting);
    const TableModel = getOrCompile(ownerDbConnection, "Table", Table);
    const OrderModel = getOrCompile(ownerDbConnection, "Order", Order);

    const effectiveTableIds = extractReservationTableIds(workingReservation);

    if (nextStatus === "confirmed" && effectiveTableIds.length > 0) {
        const [branchHoursDoc, branchSettingDoc] = await Promise.all([
            BranchHoursModel.findOne({ branchid: Number(workingReservation.branchid) }).lean(),
            BranchSettingModel.findOne({ branchid: Number(workingReservation.branchid) }).lean(),
        ]);
        const settings = resolveBranchReservationSettings(branchSettingDoc);
        const slotWindow = resolveReservationSlotWindow(
            workingReservation,
            branchHoursDoc?.timezone || workingReservation.timezone || "UTC",
            settings.defaultDurationMinutes,
            settings.bufferMinutes
        );

        if (slotWindow) {
            const confirmedConflicts = await findConflictingReservations({
                TableReservationModel: ReservationModel,
                branchId: Number(workingReservation.branchid),
                tableIds: effectiveTableIds,
                startUtc: slotWindow.startUtc,
                endWithBufferUtc: slotWindow.endWithBufferUtc,
                timezone: branchHoursDoc?.timezone || workingReservation.timezone || "UTC",
                defaultDurationMinutes: settings.defaultDurationMinutes,
                defaultBufferMinutes: settings.bufferMinutes,
                excludeReservationId: workingReservation._id,
                holdPendingSlots: false, // check strictly against Confirmed/Seated bookings
                noShowGraceMinutes: settings.noShowGraceMinutes,
            });

            if (confirmedConflicts.length > 0) {
                const c = confirmedConflicts[0];
                return {
                    ok: false,
                    statusCode: 409,
                    code: "SLOT_TABLE_CONFLICT",
                    message: `Table ${workingReservation.tableno} is already confirmed/seated for #${c.reservationid} (${c.reservationtime}). Please reassign another table.`,
                    conflict: {
                        reservationid: c.reservationid,
                        customername: c.customername,
                        reservationtime: c.reservationtime,
                        status: c.status,
                    },
                };
            }
        }
    }

    if (nextStatus === "seated") {
        if (effectiveTableIds.length === 0) {
            return {
                ok: false,
                statusCode: 400,
                code: "TABLE_REQUIRED_FOR_SEATING",
                message: "Please assign a table before marking this reservation as Seated.",
            };
        }

        const tableDocs = await TableModel.find({
            branchid: Number(workingReservation.branchid),
            tableid: { $in: effectiveTableIds },
        }).lean();

        const occupiedDocs = tableDocs.filter(
            (t) => String(t.availiblity || "").trim().toLowerCase() === "occupied"
        );
        if (occupiedDocs.length > 0 && !forceSeat && previousStatus !== "seated") {
            return {
                ok: false,
                statusCode: 409,
                code: "TABLE_CURRENTLY_OCCUPIED",
                message: `Table ${occupiedDocs.map((t) => t.tableno).join(", ")} is currently marked Occupied. Reassign another table or confirm seating.`,
                occupiedTables: occupiedDocs.map((t) => ({ tableid: t.tableid, tableno: t.tableno })),
            };
        }

        await TableModel.updateMany(
            { branchid: Number(workingReservation.branchid), tableid: { $in: effectiveTableIds } },
            { $set: { availiblity: "Occupied" } }
        );
    }

    if (
        previousStatus === "seated" &&
        ["cancelled", "canceled", "no show", "noshow", "rejected"].includes(nextStatus) &&
        effectiveTableIds.length > 0
    ) {
        for (const tId of effectiveTableIds) {
            const activeOrderOnTable = await OrderModel.findOne({
                branchid: Number(workingReservation.branchid),
                orderstatus: { $nin: ACTIVE_ORDER_FINAL_STATUSES },
                "areatabledetails.tables.tableid": tId,
            }).lean();

            if (!activeOrderOnTable) {
                await TableModel.updateOne(
                    { branchid: Number(workingReservation.branchid), tableid: tId },
                    { $set: { availiblity: "Available" } }
                );
            }
        }
    }

    return { ok: true, statusCode: 200, reservation: workingReservation };
}

/**
 * Validates whether requested tables can accept a new Dine-in order.
 * Regular Occupied tables are rejected, EXCEPT when occupied solely by an active
 * Seated reservation that has not yet placed an open running order.
 */
async function validateTablesForOrder({ ownerDbConnection, branchId, tables = [] }) {
    const tableList = Array.isArray(tables) ? tables.filter(Boolean) : [];
    if (tableList.length === 0) {
        return { ok: true, blockedTable: null, seatedReservations: [] };
    }

    const numericBranchId = Number(branchId);
    const OrderModel = getOrCompile(ownerDbConnection, "Order", Order);
    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", TableReservationSchema);

    const occupiedOrReserved = tableList.filter((dt) => {
        const avail = String(dt.availiblity || "").trim().toLowerCase();
        return avail === "occupied" || avail === "reserved";
    });

    if (occupiedOrReserved.length === 0) {
        return { ok: true, blockedTable: null, seatedReservations: [] };
    }

    const occupiedIds = occupiedOrReserved.map((t) => Number(t.tableid)).filter(Boolean);
    const [activeOrders, seatedDocs] = await Promise.all([
        OrderModel.find({
            branchid: numericBranchId,
            orderstatus: { $nin: ACTIVE_ORDER_FINAL_STATUSES },
            "areatabledetails.tables.tableid": { $in: occupiedIds },
        })
            .select("orderno areatabledetails")
            .lean(),
        ReservationModel.find({
            branchid: numericBranchId,
            status: "Seated",
            $or: [
                { tableid: { $in: occupiedIds } },
                { "assignedTables.tableid": { $in: occupiedIds } },
            ],
        }).lean(),
    ]);

    const activeOrderTableIds = new Set();
    for (const o of activeOrders) {
        for (const area of o.areatabledetails || []) {
            for (const tbl of area?.tables || []) {
                if (tbl?.tableid != null) activeOrderTableIds.add(Number(tbl.tableid));
            }
        }
    }

    const seatedByTableId = new Map();
    for (const resDoc of seatedDocs) {
        for (const tId of extractReservationTableIds(resDoc)) {
            if (!seatedByTableId.has(tId)) seatedByTableId.set(tId, resDoc);
        }
    }

    const seatedResMap = new Map();
    for (const dt of occupiedOrReserved) {
        const tId = Number(dt.tableid);
        if (activeOrderTableIds.has(tId)) {
            return {
                ok: false,
                blockedTable: dt,
                message: `Table ${dt.tableno} already has a running order. Please add items to that order or select another table.`,
                seatedReservations: [],
            };
        }
        const seatedRes = seatedByTableId.get(tId);
        if (!seatedRes) {
            return {
                ok: false,
                blockedTable: dt,
                message: `Table ${dt.tableno} is already occupied. Please select an available table.`,
                seatedReservations: [],
            };
        }
        seatedResMap.set(String(seatedRes._id), seatedRes);
    }

    return {
        ok: true,
        blockedTable: null,
        seatedReservations: Array.from(seatedResMap.values()),
    };
}

/**
 * Links a newly created order (`orderNo`) to any active Seated reservation on the ordered tables,
 * persisting `linkedOrderNo` in both OwnerDB and CustomerDB.
 */
async function linkOrderToSeatedReservations({
    ownerDbConnection,
    branchId,
    tableIds = [],
    orderNo,
    updatedByRole = "POS",
}) {
    const cleanIds = [...new Set((tableIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    if (!cleanIds.length || orderNo == null) return [];

    const ReservationModel = getOrCompile(ownerDbConnection, "TableReservation", TableReservationSchema);
    const seatedList = await ReservationModel.find({
        branchid: Number(branchId),
        status: "Seated",
        $or: [
            { tableid: { $in: cleanIds } },
            { "assignedTables.tableid": { $in: cleanIds } },
        ],
    }).lean();

    if (!seatedList.length) return [];

    const nowIso = new Date().toISOString();
    const numericOrderNo = Number(orderNo);
    const linked = [];

    for (const resDoc of seatedList) {
        const statusLog = {
            newStatus: `${resDoc.status} (Linked Order #${numericOrderNo})`,
            updatedByEmployeeName: updatedByRole,
            updatedAt: nowIso,
        };
        const patchFields = {
            linkedOrderNo: numericOrderNo,
            updatedAt: nowIso,
        };
        const updatedOwnerRes = await ReservationModel.findByIdAndUpdate(
            resDoc._id,
            { $set: patchFields, $push: { statusLogs: statusLog } },
            { new: true }
        );
        await syncCustomerReservation(resDoc, patchFields, statusLog).catch((err) => {
            console.warn("Unable to sync linkedOrderNo to customer reservation:", err?.message || err);
        });
        if (updatedOwnerRes) linked.push(updatedOwnerRes);
    }

    return linked;
}

module.exports = {
    parseRequestedTableIds,
    syncCustomerReservation,
    assignTablesToReservation,
    prepareStatusTransition,
    validateTablesForOrder,
    linkOrderToSeatedReservations,
};
