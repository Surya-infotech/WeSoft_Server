const mongoose = require("mongoose");
require("dotenv").config();

let customerDBConnection = null;

const connectCustomerDB = async () => {
    if (!customerDBConnection) {
        try {
            customerDBConnection = await mongoose.createConnection(process.env.MONGODB_CUSTOMER_URI, {});
            console.log("✅ Customer Database (CustomerDB) Connected");
        } catch (error) {
            console.log("❌ Customer Database Connection Failed:", error);
        }
    }
    return customerDBConnection;
};

const getCustomerDBConnection = () => customerDBConnection;

module.exports = { connectCustomerDB, getCustomerDBConnection };