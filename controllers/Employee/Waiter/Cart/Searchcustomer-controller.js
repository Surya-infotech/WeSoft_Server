const Customer = require("../../../../models/UserType/customer-model");

const searchCustomerByMobile = async (req, res) => {
    try {
        const customer = await Customer(req.db).findOne({ phone: req.params.fullMobileNumber });

        if (!customer) return res.status(404).json({ message: "Customer not found with this mobile number." });

        return res.status(200).json({ message: "Customer found successfully.", customer });

    } catch (error) {
        console.log("Error searching customer by mobile:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { searchCustomerByMobile };