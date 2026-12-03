const Customer = require("../../../models/UserType/customer-model");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/s3Config-admin");

const getCustomer = async (req, res) => {
    try {
        const customer = await Customer(req.db).findOne({ _id: req.params.customerId },);
        if (!customer) return res.status(404).json({ message: "Customer not found" });
        return res.status(200).json(customer);
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateCustomer = async (req, res) => {
    try {

        const customer = await Customer(req.db).findOne({ _id: req.params.customerId });
        uploadToS3("customer/profile")(req, res, async () => {

            const { firstName, lastName, email, mobileNumber, address, countryname, statename, cityname, gender } = req.body;
            if (!customer) return res.status(404).json({ message: "Customer not found" });

            if (req.file) {
                if (customer.profileurl) {
                    await deleteImageFromS3(customer.profileurl, "customer/profile");
                    customer.profileurl = req.file.location;
                }
                else customer.profileurl = req.file.location;
            }

            if (email && email !== customer.email) {
                const existingCustomer = await Customer(req.db).findOne({ email, _id: { $ne: req.params.customerId } });
                if (existingCustomer) return res.status(400).json({ message: "Email already registered" });
            }

            if (mobileNumber && mobileNumber !== customer.phone) {
                const existingCustomerByPhone = await Customer(req.db).findOne({ phone: mobileNumber, _id: { $ne: req.params.customerId } });
                if (existingCustomerByPhone) return res.status(400).json({ message: "Phone number already registered" });
            }

            customer.customerfirstname = firstName;
            customer.customerlastname = lastName;
            customer.email = email;
            customer.phone = mobileNumber;
            if (address !== undefined) customer.address = address;
            if (countryname !== undefined) customer.countryname = countryname;
            if (statename !== undefined) customer.statename = statename;
            if (cityname !== undefined) customer.cityname = cityname;
            if (gender !== undefined) customer.gender = gender;

            await customer.save();
            return res.status(200).json({ message: "Customer updated successfully", customer });
        });
    } catch (error) {
        console.log(error.message);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getCustomer, updateCustomer };