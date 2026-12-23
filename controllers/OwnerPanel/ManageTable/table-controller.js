const mongoose = require("mongoose");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const Area = require("../../../models/Owner/ManageTable/area-model");
const Order = require("../../../models/Owner/Home/Order-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { buildFloorAvailability, attachUpcomingWarningsToTables } = require("../../../utils/reservationSlotHelper");
const { signTableQrPayload } = require("../../../utils/tableQrTokenHelper");

const normalizeLayoutInput = (layout) => {
    if (!layout || typeof layout !== "object") return undefined;
    const validShapes = new Set(["rect", "round", "square"]);
    const toNumOrNull = (val) => (val === null || val === undefined || val === "" || isNaN(Number(val)) ? null : Number(val));
    return {
        x: toNumOrNull(layout.x),
        y: toNumOrNull(layout.y),
        width: toNumOrNull(layout.width) ?? 12,
        height: toNumOrNull(layout.height) ?? 12,
        shape: validShapes.has(layout.shape) ? layout.shape : "rect",
        rotation: Number.isFinite(Number(layout.rotation)) ? Number(layout.rotation) : 0,
    };
};

const get_tables = async (req, res) => {
    try {
        const { selectedBranch } = req.params;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Businesses", Business);

        const filter = {};
        if (selectedBranch && !isNaN(parseInt(selectedBranch))) {
            filter.branchid = parseInt(selectedBranch);
        }

        let subdomain = "";
        if (selectedBranch && !isNaN(parseInt(selectedBranch))) {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) });
            if (branch && branch.businessid) {
                const business = await BusinessModel.findOne({ businessid: branch.businessid });
                if (business) {
                    subdomain = business.subdomain || "";
                }
            }
        }

        const result = await paginateQuery(TableModel, req.query, {
            baseFilter: filter,
            searchFields: ["tableno", "seatingcapacity", "area"],
            defaultSort: { updatedAt: -1 },
        });

        const numericSelectedBranch = selectedBranch && !isNaN(parseInt(selectedBranch))
            ? parseInt(selectedBranch)
            : null;

        let tablesList = result.data || [];
        let reservationSettings = null;
        if (numericSelectedBranch && tablesList.length > 0) {
            const enriched = await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: numericSelectedBranch,
                tables: tablesList,
                includeCustomerDetails: true,
            });
            tablesList = enriched.tables;
            reservationSettings = enriched.reservationSettings;
        }

        if (!result.isPaginated) {
            return res.status(200).json({
                tables: tablesList,
                subdomain,
                ...(reservationSettings ? { reservationSettings } : {}),
            });
        }

        return res.status(200).json({
            tables: tablesList,
            data: tablesList,
            totalRecords: result.totalRecords,
            totalPages: result.totalPages,
            currentPage: result.currentPage,
            pageSize: result.pageSize,
            subdomain,
            ...(reservationSettings ? { reservationSettings } : {}),
        });
    } catch (error) {
        console.log("Error fetching tables:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_tables_for_reservation = async (req, res) => {
    try {
        const { branchId } = req.params;
        if (!branchId) return res.status(400).json({ message: "Branch ID is required" });

        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const { date, time, guests, duration, excludeReservationId, mode } = req.query;

        // Backward-compatible: return plain table array if no slot date/time provided
        if (!date || !time) {
            const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
            const tables = await TableModel.find({ branchid: Number(branchId), status: true }).sort({ tableno: 1 });
            return res.status(200).json(tables);
        }

        const isStaff = String(mode || "").toLowerCase() === "staff";
        const floorData = await buildFloorAvailability({
            ownerDbConnection,
            branchId: Number(branchId),
            dateStr: date,
            timeStr: time,
            guests: guests ? Number(guests) : 0,
            durationMinutes: duration ? Number(duration) : null,
            excludeReservationId: excludeReservationId || null,
            includeBookingInfo: isStaff,
            allowPast: isStaff,
        });

        if (!floorData.valid) {
            return res.status(400).json({ message: floorData.message, ...floorData });
        }

        return res.status(200).json(floorData);
    } catch (error) {
        console.log("Error fetching tables for reservation:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_reservation_floor_availability = async (req, res) => {
    try {
        const { branchId } = req.params;
        if (!branchId) return res.status(400).json({ message: "Branch ID is required" });

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const { date, time, guests, duration, excludeReservationId, mode } = req.query;
        const isStaff = String(mode || "").toLowerCase() === "staff";

        if (!date || !time) {
            const AreaModel = ownerDbConnection.models.Area || ownerDbConnection.model("Area", Area);
            const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
            const [areas, tables] = await Promise.all([
                AreaModel.find().sort({ areaname: 1 }).lean(),
                TableModel.find({ branchid: Number(branchId) }).sort({ areaname: 1, tableno: 1 }).lean(),
            ]);
            return res.status(200).json({ valid: true, areas, tables });
        }

        const floorData = await buildFloorAvailability({
            ownerDbConnection,
            branchId: Number(branchId),
            dateStr: date,
            timeStr: time,
            guests: guests ? Number(guests) : 0,
            durationMinutes: duration ? Number(duration) : null,
            excludeReservationId: excludeReservationId || null,
            includeBookingInfo: isStaff,
            allowPast: isStaff,
        });

        if (!floorData.valid) {
            return res.status(400).json({ message: floorData.message, ...floorData });
        }

        return res.status(200).json(floorData);
    } catch (error) {
        console.log("Error fetching reservation floor availability:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const save_floor_layout = async (req, res) => {
    try {
        const { branchId } = req.params;
        const { tables: layoutUpdates } = req.body;

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        if (!Array.isArray(layoutUpdates) || layoutUpdates.length === 0) {
            return res.status(400).json({ message: "Tables layout array is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const numericBranchId = Number(branchId);
        const nowIso = new Date().toISOString();

        const bulkOps = [];
        for (const item of layoutUpdates) {
            const normalizedLayout = normalizeLayoutInput(item?.layout || item);
            if (!normalizedLayout) continue;

            let filter = null;
            if (item?._id && mongoose.Types.ObjectId.isValid(item._id)) {
                filter = { _id: item._id, branchid: numericBranchId };
            } else if (item?.tableid != null && !isNaN(Number(item.tableid))) {
                filter = { tableid: Number(item.tableid), branchid: numericBranchId };
            }
            if (!filter) continue;

            bulkOps.push({
                updateOne: {
                    filter,
                    update: {
                        $set: {
                            layout: normalizedLayout,
                            updatedAt: nowIso,
                        },
                    },
                },
            });
        }

        if (bulkOps.length === 0) {
            return res.status(400).json({ message: "No valid table layout entries provided" });
        }

        const result = await TableModel.bulkWrite(bulkOps);
        const updatedTables = await TableModel.find({ branchid: numericBranchId }).sort({ areaname: 1, tableno: 1 }).lean();

        return res.status(200).json({
            message: "Floor layout saved successfully",
            modifiedCount: result.modifiedCount ?? result.nModified ?? 0,
            tables: updatedTables,
        });
    } catch (error) {
        console.log("Error saving floor layout:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_table = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { areaid, tableno, capacity, branchid, businessid, layout } = req.body;
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const BusinessModel = ownerDbConnection.model("Businesses", Business);
        const BranchModel = ownerDbConnection.model("Branch", Branch);

        const business = await BusinessModel.findOne({ businessid });
        if (!business) return res.status(400).json({ message: "Please Select Business Details" });

        const branch = await BranchModel.findOne({ branchid });
        if (!branch) return res.status(400).json({ message: "Branch not found" });

        const area = await AreaModel.findOne({ areaid: areaid });
        if (!area) return res.status(400).json({ message: "Area not found" });

        const existingTable = await TableModel.findOne({ areaid: areaid, branchid: branchid, tableno: tableno, businessid: businessid });
        if (existingTable) return res.status(400).json({ message: "Table number already exists in this area and branch" });

        const maxTableId = await TableModel.findOne().sort({ tableid: -1 });
        const nextTableId = maxTableId ? parseInt(maxTableId.tableid) + 1 : 1;

        const normalizedLayout = normalizeLayoutInput(layout);

        const newTable = new TableModel({
            ownerid: owner.ownerid,
            areaid: areaid,
            tableid: nextTableId,
            businessid,
            businessname: business.businessname,
            branchid: branchid,
            branchname: branch.branchname,
            areaname: area.areaname,
            tableno: tableno,
            capacity: capacity,
            availiblity: "Available",
            status: true,
            ...(normalizedLayout ? { layout: normalizedLayout } : {}),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newTable.save();
        return res.status(201).json({ message: "Table added successfully" });
    } catch (error) {
        console.log("Error adding table:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_table = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);
        const table = await TableModel.findOne({ _id: req.params.tableId });
        if (!table) return res.status(404).json({ message: "Table not found" });

        return res.status(200).json(table);
    } catch (error) {
        console.log("Error fetching table by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updatetable_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);

        const table = await TableModel.findByIdAndUpdate(req.params.tableId, { status: req.body.status }, { new: true });
        if (!table) return res.status(404).json({ message: "Table not found" });

        return res.status(200).json(table);
    } catch (error) {
        console.log("Error updating Table status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_table = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { areaid, tableno, capacity, branchid, businessid, status, layout } = req.body;
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const OrderModel = ownerDbConnection.model("Order", Order);
        const BusinessModel = ownerDbConnection.model("Businesses", Business);

        const business = await BusinessModel.findOne({ businessid });
        if (!business) return res.status(400).json({ message: "Please Select Business Details" });

        const area = await AreaModel.findOne({ areaid: areaid });
        if (!area) return res.status(400).json({ message: "Area not found" });

        const branch = await BranchModel.findOne({ branchid: branchid });
        if (!branch) return res.status(400).json({ message: "Branch not found" });

        const existingTable = await TableModel.findOne({
            areaid: areaid,
            businessid: businessid,
            branchid: branchid,
            tableno: tableno,
            _id: { $ne: req.params.tableId }
        });
        if (existingTable) return res.status(400).json({ message: "Table number already exists in this area and Branch" });

        const normalizedLayout = normalizeLayoutInput(layout);

        const updatedTableData = {
            areaid: areaid,
            tableno: tableno,
            capacity: capacity,
            businessid,
            businessname: business.businessname,
            branchid: branchid,
            branchname: branch.branchname,
            areaname: area.areaname,
            status,
            ...(normalizedLayout ? { layout: normalizedLayout } : {}),
            updatedAt: new Date().toISOString()
        };

        const table = await TableModel.findByIdAndUpdate(req.params.tableId, updatedTableData, { new: true });
        if (!table) return res.status(404).json({ message: "Table not found" });

        await OrderModel.updateMany(
            { tableid: table.tableid },
            { $set: { tableno } }
        );

        return res.status(200).json(table);
    } catch (error) {
        console.log("Error updating table:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_table = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.model("Table", Table);

        const table = await TableModel.findOne({ _id: req.params.tableId });
        if (!table) return res.status(404).json({ message: "Table not found" });

        await TableModel.deleteOne({ _id: req.params.tableId });
        return res.status(200).json({ message: "Table deleted successfully" });
    } catch (error) {
        console.log("Error deleting table:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const generate_table_qr = async (req, res) => {
    try {
        const { ownerId, branchId, tableId } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);
        const table = await TableModel.findOne({ _id: tableId, branchid: Number(branchId) }).lean();
        if (!table) return res.status(404).json({ message: "Table not found" });

        const qrToken = signTableQrPayload({
            ownerId: String(owner._id),
            branchId: String(table.branchid),
            tableId: String(table._id),
        });
        return res.status(200).json({ qrToken, tableno: table.tableno });
    } catch (error) {
        console.error("Error generating signed table QR:", error);
        return res.status(500).json({ message: "Failed to generate table QR token" });
    }
};

module.exports = {
    get_tables,
    add_table,
    edit_table,
    updatetable_status,
    update_table,
    delete_table,
    generate_table_qr,
    get_tables_for_reservation,
    get_reservation_floor_availability,
    save_floor_layout
};