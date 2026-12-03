const mongoose = require("mongoose");
require("dotenv").config();

const connections = {};

const getDatabaseConnection = async (dbName) => {
    if (!dbName) throw new Error("Database name is missing!");
    if (connections[dbName]) return connections[dbName];

    try {
        // Get MongoDB connection string from environment variables
        const MONGODB_CONNECTION_STRING = process.env.MONGODB_CONNECTION_STRING;
        
        if (!MONGODB_CONNECTION_STRING) {
            throw new Error("MONGODB_CONNECTION_STRING environment variable is not set. Please add it to your .env file.");
        }
        
        // Construct the connection URL with database name
        // MONGODB_CONNECTION_STRING should be in format: mongodb+srv://username:password@cluster.mongodb.net/
        const connectionUrl = `${MONGODB_CONNECTION_STRING}${dbName}?retryWrites=true&w=majority`;
        
        const newConnection = await mongoose.createConnection(connectionUrl);

        // Guard against OverwriteModelError when model is compiled repeatedly
        const originalModel = newConnection.model.bind(newConnection);
        newConnection.model = function (name, schema, collection) {
            if (this.models[name]) {
                return this.models[name];
            }
            return originalModel(name, schema, collection);
        };

        newConnection.on("error", (err) => console.log(`MongoDB Error (${dbName}):`, err));
        newConnection.on("connected", () => console.log(`Connected to DB: ${dbName}`));
        newConnection.on("disconnected", () => console.log(`Disconnected from DB: ${dbName}`));

        connections[dbName] = newConnection;
        return newConnection;
    } catch (error) {
        console.log(`Error connecting to DB ${dbName}:`, error);
        throw error;
    }
};

module.exports = { getDatabaseConnection };