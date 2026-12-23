const mongoose = require("mongoose");
const { getDatabaseConnection } = require("../../../src/dbManager");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const KotStationSchema = require("../../../models/Owner/Main/kotstation-model");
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

// GET: List all KOT stations for a branch
const get_kot_stations = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);
        const stations = await KotStationModel.find({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        }).sort({ stationid: 1 });

        return res.status(200).json({
            success: true,
            branchid: branch.branchid,
            branchname: branch.branchname,
            stations,
        });
    } catch (error) {
        console.error("Error fetching KOT stations:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching KOT stations"));
    }
};

// POST: Add new KOT station
const add_kot_station = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const {
            stationname,
            stationcode = "",
            color = "#10b981",
            status = true,
            description = "",
            assignedMenus = [],
        } = req.body;

        if (!stationname || !String(stationname).trim()) {
            return res.status(400).json({ message: "Station name is required" });
        }

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);

        // Check for duplicate station name within this branch
        const duplicate = await KotStationModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            stationname: { $regex: new RegExp(`^${String(stationname).trim()}$`, "i") },
        });
        if (duplicate) {
            return res.status(400).json({ message: "A KOT station with this name already exists in this branch" });
        }

        const maxStation = await KotStationModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
        }).sort({ stationid: -1 });
        const nextStationId = maxStation && maxStation.stationid ? maxStation.stationid + 1 : 1;

        const newStation = new KotStationModel({
            ownerid: owner.ownerid,
            businessid: branch.businessid,
            branchid: branch.branchid,
            stationid: nextStationId,
            stationname: String(stationname).trim(),
            stationcode: String(stationcode || "").trim().toUpperCase(),
            color: color || "#10b981",
            status: status !== undefined ? Boolean(status) : true,
            description: String(description || "").trim(),
            assignedMenus: Array.isArray(assignedMenus)
                ? assignedMenus.map((m) => ({
                      menuid: Number(m.menuid),
                      menuname: String(m.menuname || "").trim(),
                  }))
                : [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newStation.save();

        return res.status(201).json({
            success: true,
            message: "KOT Station created successfully",
            station: newStation,
        });
    } catch (error) {
        console.error("Error adding KOT station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error adding KOT station"));
    }
};

// PUT: Update an existing KOT station
const update_kot_station = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);

        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await KotStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { stationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "KOT Station not found" });

        const {
            stationname,
            stationcode,
            color,
            status,
            description,
            assignedMenus,
        } = req.body;

        if (stationname !== undefined) {
            const trimmed = String(stationname).trim();
            if (!trimmed) return res.status(400).json({ message: "Station name cannot be empty" });

            const duplicate = await KotStationModel.findOne({
                _id: { $ne: station._id },
                ownerid: owner.ownerid,
                branchid: branch.branchid,
                stationname: { $regex: new RegExp(`^${trimmed}$`, "i") },
            });
            if (duplicate) {
                return res.status(400).json({ message: "A KOT station with this name already exists in this branch" });
            }
            station.stationname = trimmed;
        }

        if (stationcode !== undefined) station.stationcode = String(stationcode || "").trim().toUpperCase();
        if (color !== undefined) station.color = color;
        if (description !== undefined) station.description = String(description || "").trim();
        if (status !== undefined) station.status = Boolean(status);

        if (Array.isArray(assignedMenus)) {
            station.assignedMenus = assignedMenus.map((m) => ({
                menuid: Number(m.menuid),
                menuname: String(m.menuname || "").trim(),
            }));
        }

        station.updatedAt = new Date().toISOString();
        await station.save();

        return res.status(200).json({
            success: true,
            message: "KOT Station updated successfully",
            station,
        });
    } catch (error) {
        console.error("Error updating KOT station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating KOT station"));
    }
};

// DELETE: Remove a KOT station
const delete_kot_station = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);

        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await KotStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { stationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "KOT Station not found" });

        await KotStationModel.deleteOne({ _id: station._id });

        return res.status(200).json({
            success: true,
            message: "KOT Station deleted successfully",
        });
    } catch (error) {
        console.error("Error deleting KOT station:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error deleting KOT station"));
    }
};

// PUT: Update status of KOT station
const update_kotstation_status = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const { status } = req.body;
        const { owner, ownerDbConnection } = await resolveOwnerAndDb(req, ownerId);
        const branch = await resolveBranch(ownerDbConnection, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const KotStationModel = ownerDbConnection.models.KotStation || ownerDbConnection.model("KotStation", KotStationSchema);
        const isMongoId = mongoose.Types.ObjectId.isValid(stationId);
        const station = await KotStationModel.findOne(
            isMongoId
                ? { _id: stationId, ownerid: owner.ownerid, branchid: branch.branchid }
                : { stationid: Number(stationId), ownerid: owner.ownerid, branchid: branch.branchid }
        );
        if (!station) return res.status(404).json({ message: "KOT Station not found" });

        station.status = Boolean(status);
        station.updatedAt = new Date().toISOString();
        await station.save();

        return res.status(200).json({
            success: true,
            message: "KOT Station status updated successfully",
            status: station.status,
            station,
        });
    } catch (error) {
        console.error("Error updating KOT station status:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating KOT station status"));
    }
};

module.exports = {
    get_kot_stations,
    add_kot_station,
    update_kot_station,
    update_kotstation_status,
    delete_kot_station,
};