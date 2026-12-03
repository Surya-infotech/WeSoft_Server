const BranchHours = require("../../../models/Owner/Main/branchours-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_branchhours_by_branchid = async (req, res) => {
    try {
        const { ownerId, branchid } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        // First, get branch details using branchid
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const branchHours = await BranchHoursModel.findOne({ branchid: branch.branchid });
        if (!branchHours) return res.status(404).json({ message: "Branch hours not found" });

        return res.status(200).json({ branchHours: branchHours });
    } catch (error) {
        console.error("Error in get_branchhours_by_branchid:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branchhours_by_branchid_TableReservation = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        // First, get branch details using branchid
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        const branchHours = await BranchHoursModel.findOne({ branchid: branchId });
        if (!branchHours) return res.status(404).json({ message: "Branch hours not found" });

        return res.status(200).json({ branchHours: branchHours });
    } catch (error) {
        console.error("Error in get_branchhours_by_branchid_TableReservation:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_branchhours = async (req, res) => {
    try {
        const { ownerId, branchid } = req.params;
        const { timezone, workinghours } = req.body;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        // First, get branch details using branchid
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        // Find existing branch hours
        const existingBranchHours = await BranchHoursModel.findOne({ branchid: branch.branchid });
        if (!existingBranchHours) return res.status(404).json({ message: "Branch hours not found" });

        // Update branch hours
        const updatedBranchHours = await BranchHoursModel.findOneAndUpdate(
            { branchid: branch.branchid },
            {
                timezone: timezone || existingBranchHours.timezone,
                workinghours: workinghours || existingBranchHours.workinghours,
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );

        return res.status(200).json({ message: "Branch hours updated successfully", branchHours: updatedBranchHours });
    } catch (error) {
        console.error("Error in update_branchhours:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_branchhours_by_branchid, update_branchhours, get_branchhours_by_branchid_TableReservation };