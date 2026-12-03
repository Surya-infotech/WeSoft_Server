const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { attachUpcomingWarningsToTables } = require("../../../utils/reservationSlotHelper");

const get_tabledetails = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const TableModel = ownerDbConnection.model("Table", Table);

        const branch = await BranchModel.findOne({ branchid: req.params.branchId });
        if (!branch) return res.status(404).json({ message: "Branch not found" });
        const tableDoc = await TableModel.findOne({ _id: req.params.tableId });
        if (!tableDoc) return res.status(404).json({ message: "Table not found" });

        const { tables: enrichedTables } = await attachUpcomingWarningsToTables({
            ownerDbConnection,
            branchId: Number(branch.branchid),
            tables: [tableDoc],
            includeCustomerDetails: true,
        });

        return res.status(200).json({ branchDetails: branch, tableDetails: enrichedTables[0] || tableDoc });
    } catch (error) {
        console.log("Error fetching table details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_tabledetails };