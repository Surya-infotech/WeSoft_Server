const ReviewSchema = require("../../../models/Customer/Order/review-model");
const Customer = require("../../../models/UserType/customer-model");
const {
    resolveCustomerDateTimeSettings,
    attachTimestampFields,
} = require("../../../utils/customerDateTimeHelper");

const get_myreviews = async (req, res) => {
    try {
        const customer = await Customer(req.db).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found." });

        const ReviewModel = req.db.model("Review", ReviewSchema);
        const [myreviews, dtSettings] = await Promise.all([
            ReviewModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 }),
            resolveCustomerDateTimeSettings(customer, req.db),
        ]);

        return res.status(200).json(myreviews.map((rev) => attachTimestampFields(rev, dtSettings)));
    } catch (error) {
        console.log('Error fetching myreviews:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_myreviews }; 