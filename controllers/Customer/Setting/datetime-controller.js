const DateTime = require("../../../models/Customer/Setting/datetime-model");
const Customer = require("../../../models/UserType/customer-model");
const { resolveCustomerConnection } = require("../../../utils/dbConnectionResolvers");

const get_datetime = async (req, res) => {
    try {
        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: req.params.customerId });
        if (!customer) return res.status(404).json({ message: "Customer not found." });

        const DateTimeModel = DateTime(customerDb);
        let datetime = customer.customerid != null ? await DateTimeModel.findOne({ customerid: customer.customerid }) : null;

        if (!datetime && customer.customerid != null) {
            datetime = new DateTimeModel({
                customerid: customer.customerid,
                dateformat: "DD/MM/YYYY",
                timeformat: "hh:mm A",
                timezone: "Asia/Kolkata",
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            await datetime.save();
        }

        return res.status(200).json(datetime || {
            customerid: customer.customerid,
            dateformat: "DD/MM/YYYY",
            timeformat: "hh:mm A",
            timezone: "Asia/Kolkata",
        });
    } catch (error) {
        console.log('Error fetching DateTime:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_datetime = async (req, res) => {
    try {
        const { dateformat, timeformat, timezone } = req.body;
        const customerId = req.params.customerId;

        const customerDb = await resolveCustomerConnection(req);
        if (!customerDb) return res.status(500).json({ message: "Failed to connect to customer database." });
        const customer = await Customer(customerDb).findOne({ _id: customerId });
        if (!customer) return res.status(404).json({ message: 'Customer not found.' });

        const DateTimeModel = DateTime(customerDb);
        const existingDateTime = await DateTimeModel.findOne({ customerid: customer.customerid });

        if (!existingDateTime) {
            const newDateTime = new DateTimeModel({
                customerid: customer.customerid,
                dateformat,
                timeformat,
                timezone,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
            const updatedDateTime = await newDateTime.save();
            return res.status(201).json({ message: 'Date & Time settings created successfully!', updatedDateTime });
        }

        existingDateTime.dateformat = dateformat;
        existingDateTime.timeformat = timeformat;
        existingDateTime.timezone = timezone;
        existingDateTime.updatedAt = new Date().toISOString();

        const updatedDateTime = await existingDateTime.save();
        return res.status(200).json({ message: 'Date & Time settings updated successfully!', updatedDateTime });
    } catch (error) {
        console.log('Error updating DateTime:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_datetime, edit_datetime }; 