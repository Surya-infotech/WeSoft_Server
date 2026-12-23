const ReviewSchema = require("../../../models/Customer/Order/review-model");
const Customer = require("../../../models/UserType/customer-model");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");
const {
    resolveCustomerDateTimeSettings,
    attachTimestampFields,
} = require("../../../utils/customerDateTimeHelper");

const get_myreviews = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found." });

        const ReviewModel = customerDb.model("Review", ReviewSchema);
        const [myreviews, dtSettings] = await Promise.all([
            ReviewModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 }),
            resolveCustomerDateTimeSettings(customer, customerDb),
        ]);

        return res.status(200).json(myreviews.map((rev) => attachTimestampFields(rev, dtSettings)));
    } catch (error) {
        console.log('Error fetching myreviews:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_myreviews }; 