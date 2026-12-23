const ManageAddress = require("../../../models/Customer/Profile/manageaddress-model");
const Customer = require("../../../models/UserType/customer-model");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");

const get_manageaddresses = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const ManageAddressModel = ManageAddress(customerDb);
        const addresses = await ManageAddressModel.find({ customerid: customer.customerid }).sort({ createdAt: -1 });

        return res.status(200).json(addresses);
    } catch (error) {
        console.log('Error fetching manage addresses:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_manageaddress = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found" });

        const { address, addresstype, country, state, city, postalcode } = req.body;

        if (!address || !addresstype || !country || !state || !city || !postalcode) {
            return res.status(400).json({ message: "All address fields are required" });
        }

        const ManageAddressModel = ManageAddress(customerDb);

        const maxAddress = await ManageAddressModel.findOne({ customerid: customer.customerid }).sort({ addressid: -1 });
        const nextAddressId = maxAddress ? parseInt(maxAddress.addressid) + 1 : 1;

        const now = new Date().toISOString();
        const newAddress = new ManageAddressModel({
            customerid: customer.customerid,
            addressid: nextAddressId,
            address,
            addresstype,
            city,
            state,
            country,
            postalcode,
            createdAt: now,
            updatedAt: now,
        });

        await newAddress.save();

        return res.status(201).json(newAddress);
    } catch (error) {
        console.log('Error adding manage address:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_manageaddress_details = async (req, res) => {
    try {
        const { addressId } = req.params;
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });

        const ManageAddressModel = ManageAddress(customerDb);
        const address = await ManageAddressModel.findOne({ _id: addressId });

        if (!address) return res.status(404).json({ message: "Address not found" });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(address.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot access another customer's address." });
        }

        return res.status(200).json(address);
    } catch (error) {
        console.log('Error fetching manage address details:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_manageaddress = async (req, res) => {
    try {
        const { addressId } = req.params;

        const { address, addresstype, country, state, city, postalcode } = req.body;

        if (!address || !addresstype || !country || !state || !city || !postalcode) {
            return res.status(400).json({ message: "All address fields are required" });
        }

        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });

        const ManageAddressModel = ManageAddress(customerDb);
        const existingAddress = await ManageAddressModel.findOne({ _id: addressId });
        if (!existingAddress) return res.status(404).json({ message: "Address not found" });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(existingAddress.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot modify another customer's address." });
        }

        const updatedAddress = await ManageAddressModel.findOneAndUpdate(
            { _id: addressId },
            {
                address,
                addresstype,
                city,
                state,
                country,
                postalcode,
                updatedAt: new Date().toISOString(),
            },
            { new: true }
        );

        if (!updatedAddress) return res.status(404).json({ message: "Address not found" });

        return res.status(200).json(updatedAddress);
    } catch (error) {
        console.log('Error updating manage address:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_manageaddress = async (req, res) => {
    try {
        const { addressId } = req.params;
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });

        const ManageAddressModel = ManageAddress(customerDb);
        const address = await ManageAddressModel.findOne({ _id: addressId });

        if (!address) return res.status(404).json({ message: "Address not found" });
        if (
            req.authenticatedCustomerNumericId != null &&
            Number(address.customerid) !== Number(req.authenticatedCustomerNumericId)
        ) {
            return res.status(403).json({ message: "Forbidden: Cannot delete another customer's address." });
        }

        await ManageAddressModel.deleteOne({ _id: addressId });

        return res.status(200).json({ message: "Address deleted successfully" });
    } catch (error) {
        console.log('Error deleting manage address:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_manageaddresses, get_manageaddress_details, add_manageaddress, update_manageaddress, delete_manageaddress };