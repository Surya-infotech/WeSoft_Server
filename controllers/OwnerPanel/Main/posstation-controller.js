const mongoose = require("mongoose");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const PosStationSchema = require("../../../models/Owner/Main/posstation-model");
const PosRegisterShiftSchema = require("../../../models/Owner/Home/posregistershift-model");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const resolveOwnerAndDb = async (req, ownerIdParam) => {
    const adminDb = req.db || req.app.locals.mainDB;
    if (!adminDb) throw new Error("Admin database connection not available");

    const isMongoId = mongoose.Types.ObjectId.isValid(ownerIdParam);
    const owner = await Owner(adminDb).findOne(
        isMongoId ? { _id: ownerIdParam } : { ownerid: Number(ownerIdParam) }
    );
    if (!owner) throw new Error("Owner not found");
    if (!owner.dbName) throw new Error("Database not found for this owner");

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { owner, ownerDbConnection };
};

const resolveBranch = async (ownerDbConnection, branchIdParam) => {
    const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
    let branch = null;
    if (mongoose.Types.ObjectId.isValid(branchIdParam)) {
        branch = await BranchModel.findOne({ _id: branchIdParam });
    }
    if (!branch && !isNaN(Number(branchIdParam))) {
        branch = await BranchModel.findOne({ branchid: Number(branchIdParam) });
    }
    return branch;
};

// GET: List all POS stations for a branch with active shift status
const get_pos_stations = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const requestedStationId = stationId || req.query.posStationId || req.query.stationId;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const stations = await PosStationModel.find({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        }).sort({ posstationid: 1 }).lean();

        // Check active Open shift for each station
        const activeShifts = await PosRegisterShiftModel.find({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            status: "Open",
        }).lean();

        const activeShiftMap = new Map();
        activeShifts.forEach((s) => activeShiftMap.set(Number(s.posstationid), s));

        const enrichedStations = stations.map((st) => {
            const shift = activeShiftMap.get(Number(st.posstationid));
            return {
                ...st,
                activeShift: shift
                    ? {
                          _id: shift._id,
                          shiftNo: shift.shiftNo,
                          openedByEmployeeName: shift.openedByEmployeeName,
                          openedAt: shift.openedAt,
                          openingFloat: shift.openingFloat,
                          status: shift.status,
                      }
                    : null,
            };
        });

        if (requestedStationId) {
            const rawId = String(requestedStationId).trim();
            const matched = enrichedStations.find(
                (s) => String(s._id) === rawId || String(s.posstationid) === rawId
            );
            if (!matched) {
                return res.status(404).json({ message: "POS station not found or inactive" });
            }
            return res.status(200).json({
                success: true,
                branchid: branch.branchid,
                branchname: branch.branchname,
                stations: [matched],
                station: matched,
            });
        }

        return res.status(200).json({
            success: true,
            branchid: branch.branchid,
            branchname: branch.branchname,
            stations: enrichedStations,
        });
    } catch (error) {
        console.error("Error fetching POS stations:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching POS stations"));
    }
};

// POST: Add new POS station
const add_pos_station = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const {
            posstationname,
            stationcode = "",
            status = true,
            description = "",
        } = req.body;

        if (!posstationname || !String(posstationname).trim()) {
            return res.status(400).json({ message: "POS station name is required" });
        }

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);

        // Check for duplicate station name within this branch
        const duplicate = await PosStationModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            posstationname: { $regex: new RegExp(`^${String(posstationname).trim()}$`, "i") },
        });
        if (duplicate) {
            return res.status(400).json({ message: "A POS station with this name already exists in this branch" });
        }

        const maxStation = await PosStationModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        }).sort({ posstationid: -1 });
        const nextStationId = maxStation && maxStation.posstationid ? maxStation.posstationid + 1 : 1;

        const newStation = new PosStationModel({
            ownerid: owner.ownerid,
            businessid: branch.businessid,
            branchid: branch.branchid,
            posstationid: nextStationId,
            posstationname: String(posstationname).trim(),
            stationcode: String(stationcode || "").trim().toUpperCase(),
            status: status !== undefined ? Boolean(status) : true,
            description: String(description || "").trim(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newStation.save();

        return res.status(201).json({
            success: true,
            message: "POS Station created successfully",
            station: newStation,
        });
    } catch (error) {
        console.error("Error adding POS station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error adding POS station"));
    }
};

// PUT: Update an existing POS station
const update_pos_station = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);

        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await PosStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { posstationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "POS Station not found" });

        const {
            posstationname,
            stationcode,
            status,
            description,
        } = req.body;

        if (posstationname !== undefined) {
            const trimmed = String(posstationname).trim();
            if (!trimmed) return res.status(400).json({ message: "POS station name cannot be empty" });

            const duplicate = await PosStationModel.findOne({
                _id: { $ne: station._id },
                ownerid: owner.ownerid,
                branchid: branch.branchid,
                posstationname: { $regex: new RegExp(`^${trimmed}$`, "i") },
            });
            if (duplicate) {
                return res.status(400).json({ message: "A POS station with this name already exists in this branch" });
            }
            station.posstationname = trimmed;
        }

        if (stationcode !== undefined) station.stationcode = String(stationcode || "").trim().toUpperCase();
        if (description !== undefined) station.description = String(description || "").trim();
        if (status !== undefined) station.status = Boolean(status);

        station.updatedAt = new Date().toISOString();
        await station.save();

        return res.status(200).json({
            success: true,
            message: "POS Station updated successfully",
            station,
        });
    } catch (error) {
        console.error("Error updating POS station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating POS station"));
    }
};

// DELETE: Remove a POS station
const delete_pos_station = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);
        const PosRegisterShiftModel = ownerDbConnection.models.PosRegisterShift || ownerDbConnection.model("PosRegisterShift", PosRegisterShiftSchema);

        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await PosStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { posstationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "POS Station not found" });

        // Check if there is an active Open shift on this station
        const activeShift = await PosRegisterShiftModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            posstationid: station.posstationid,
            status: "Open",
        });
        if (activeShift) {
            return res.status(400).json({
                message: "Cannot delete this station while a cash register shift is currently open. Please close the shift first.",
            });
        }

        await PosStationModel.deleteOne({ _id: station._id });

        return res.status(200).json({
            success: true,
            message: "POS Station deleted successfully",
        });
    } catch (error) {
        console.error("Error deleting POS station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error deleting POS station"));
    }
};

// PUT: Update status of POS station
const update_posstation_status = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { status } = req.body;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStationSchema);
        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await PosStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { posstationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "POS Station not found" });

        station.status = Boolean(status);
        station.updatedAt = new Date().toISOString();
        await station.save();

        return res.status(200).json({
            success: true,
            message: "POS Station status updated successfully",
            status: station.status,
            station,
        });
    } catch (error) {
        console.error("Error updating POS station status:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating POS station status"));
    }
};

// Public GET: List active POS stations for public POS launcher & modals
const public_get_pos_stations = async (req, res) => {
    return get_pos_stations(req, res);
};

module.exports = {
    get_pos_stations,
    add_pos_station,
    update_pos_station,
    update_posstation_status,
    delete_pos_station,
    public_get_pos_stations,
};