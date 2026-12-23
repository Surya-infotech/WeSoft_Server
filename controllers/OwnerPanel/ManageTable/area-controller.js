const { getDatabaseConnection } = require("../../../src/dbManager");
const Owner = require("../../../models/UserType/owner-model");
const Area = require("../../../models/Owner/ManageTable/area-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_areas = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AreaModel = ownerDbConnection.model("Area", Area);

        const result = await paginateQuery(AreaModel, req.query, {
            searchFields: ["areaname"],
            defaultSort: { updatedAt: -1 },
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.log("Error fetching areas:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_area = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { areaname } = req.body;
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AreaModel = ownerDbConnection.model("Area", Area);

        const existingArea = await AreaModel.findOne({ areaname });
        if (existingArea) return res.status(400).json({ message: "Area Name Already Exists" });

        const maxAreaId = await AreaModel.findOne().sort({ areaid: -1 });
        const nextAreaId = maxAreaId ? parseInt(maxAreaId.areaid) + 1 : 1;

        const newArea = new AreaModel({
            areaid: nextAreaId,
            ownerid: owner.ownerid,
            areaname,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        await newArea.save();
        return res.status(201).json({ message: "Area added successfully" });

    } catch (error) {
        console.log("Error adding area:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_area = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const area = await AreaModel.findOne({ _id: req.params.areaId });
        if (!area) return res.status(404).json({ message: "Area not found" });
        return res.status(200).json(area);
    } catch (error) {
        console.log("Error fetching area by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_area = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { areaname } = req.body;
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const TableModel = ownerDbConnection.model("Table", Table);

        const existingArea = await AreaModel.findOne({ areaname, _id: { $ne: req.params.areaId } });
        if (existingArea) return res.status(400).json({ message: "Area Name Already Exists" });

        const area = await AreaModel.findByIdAndUpdate(req.params.areaId, { areaname: areaname, updatedAt: new Date().toISOString() }, { new: true });
        if (!area) return res.status(404).json({ message: "Area not found" });

        await TableModel.updateMany(
            { areaid: area.areaid },
            { $set: { areaname } }
        );

        return res.status(200).json(area);
    } catch (error) {
        console.log("Error updating area:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_area = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AreaModel = ownerDbConnection.model("Area", Area);
        const TableModel = ownerDbConnection.model("Table", Table);

        const area = await AreaModel.findOne({ _id: req.params.areaId });
        if (!area) return res.status(404).json({ message: "Area not found" });

        await TableModel.deleteMany({ areaid: area.areaid });

        await AreaModel.deleteOne({ _id: req.params.areaId });

        return res.status(200).json({ message: "Area deleted successfully" });
    } catch (error) {
        console.log("Error deleting area:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_areas, add_area, edit_area, update_area, delete_area };