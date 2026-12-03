const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const Customer = require("../../../models/UserType/customer-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");

const get_customer_details = async (req, res) => {
    try {
        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);

        const result = await paginateQuery(CustomerModel, req.query, {
            searchFields: ['customerfirstname', 'customerlastname', 'email', 'phone', 'cityname', 'statename', 'countryname', 'address'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json(result);
        }
        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching customer details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_customer_status = async (req, res) => {
    try {
        const { customerid } = req.params;
        const { status } = req.body;

        await connectCustomerDB();
        const customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection) return res.status(500).json({ message: "Failed to connect to customer database." });

        const CustomerModel = Customer(customerDbConnection);

        const prevCustomer = await CustomerModel.findById(customerid);
        if (!prevCustomer) return res.status(404).json({ message: "Customer not found in the customer database." });

        const oldStatus = prevCustomer.status;
        prevCustomer.status = status;
        prevCustomer.updatedAt = new Date().toISOString();
        await prevCustomer.save();
        const updatedCustomer = prevCustomer;

        const custName = [updatedCustomer.customerfirstname, updatedCustomer.customerlastname].filter(Boolean).join(" ") || "Customer";
        await logAuditEvent(req, {
            action: "Customer Status Changed",
            category: "Users",
            description: `Changed status for customer "${custName}" (${updatedCustomer.email}) to ${status ? "Active" : "Inactive"}`,
            targetResource: {
                resourceType: "Customer",
                resourceId: updatedCustomer._id,
                resourceName: custName,
            },
            changes: {
                before: { status: Boolean(oldStatus) },
                after: { status: Boolean(status) },
            },
            metadata: { email: updatedCustomer.email },
        });

        return res.status(200).json({ message: "Customer status updated successfully" });
    } catch (error) {
        console.log("Error updating customer status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_customer_details, update_customer_status };