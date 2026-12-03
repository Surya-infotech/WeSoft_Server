const Owner = require("../../../models/UserType/owner-model");
const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_customers = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerCustomerModel = ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

        const result = await paginateQuery(OwnerCustomerModel, req.query, {
            searchFields: ['customerfirstname', 'customerlastname', 'email', 'phone'],
            defaultSort: { updatedAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json({
                data: result.data,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching customers for owner:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_customers };