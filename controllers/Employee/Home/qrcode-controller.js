const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Table = require("../../../models/Owner/ManageTable/table-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { attachUpcomingWarningsToTables } = require("../../../utils/reservationSlotHelper");
const { verifyTableQrPayload } = require("../../../utils/tableQrTokenHelper");

const resolveEmployeeTablePayload = async (adminDb, ownerId, branchId, tableId) => {
    const owner = await Owner(adminDb).findOne({ _id: ownerId });
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };
    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.model("Branches", Branch);
    const TableModel = ownerDbConnection.model("Table", Table);

    const branch = await BranchModel.findOne({ branchid: branchId });
    if (!branch) return { errorStatus: 404, errorMessage: "Branch not found" };
    const tableDoc = await TableModel.findOne({ _id: tableId });
    if (!tableDoc) return { errorStatus: 404, errorMessage: "Table not found" };

    const { tables: enrichedTables } = await attachUpcomingWarningsToTables({
        ownerDbConnection,
        branchId: Number(branch.branchid),
        tables: [tableDoc],
        includeCustomerDetails: true,
    });

    return {
        errorStatus: null,
        ownerId: String(owner._id),
        branchId: String(branch.branchid),
        tableId: String(tableDoc._id),
        branchDetails: branch,
        tableDetails: enrichedTables[0] || tableDoc,
    };
};

const verify_table_qr = async (req, res) => {
    try {
        const rawQr = req.body?.qrData || req.body?.qr || req.body?.data || "";
        const verified = verifyTableQrPayload(rawQr);
        if (!verified.ok) {
            return res.status(400).json({ message: verified.message || "Invalid table QR code." });
        }
        const result = await resolveEmployeeTablePayload(req.db, verified.ownerId, verified.branchId, verified.tableId);
        if (result.errorStatus) {
            return res.status(result.errorStatus).json({ message: result.errorMessage });
        }
        return res.status(200).json({
            ownerId: result.ownerId,
            branchId: result.branchId,
            tableId: result.tableId,
            branchDetails: result.branchDetails,
            tableDetails: result.tableDetails,
        });
    } catch (error) {
        console.error("Error verifying employee table QR:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { verify_table_qr };