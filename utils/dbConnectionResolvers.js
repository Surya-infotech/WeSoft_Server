"use strict";

const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../src/employeeDB");
const { resolveAdminConnection } = require("./subscriptionModuleHelper");

/**
 * Resolves the central CustomerDB connection regardless of which `x-user` header the client sent.
 * Preserves unit-test mock `req.db` when `req.userRole === "customer"` (or when passed a raw mock connection).
 */
const resolveCustomerConnection = async (reqOrDb = null) => {
    if (reqOrDb && typeof reqOrDb.model === "function" && reqOrDb.models) return reqOrDb;
    if (reqOrDb?.userRole === "customer" && reqOrDb?.db) return reqOrDb.db;

    let customerDb = getCustomerDBConnection();
    if (!customerDb && typeof connectCustomerDB === "function" && process.env.MONGODB_CUSTOMER_URI) {
        customerDb = await connectCustomerDB();
    }
    return customerDb || reqOrDb?.db || null;
};

/**
 * Resolves the central EmployeeDB connection regardless of which `x-user` header the client sent.
 * Preserves unit-test mock `req.db` when `req.userRole === "employee"` (or when passed a raw mock connection).
 */
const resolveEmployeeConnection = async (reqOrDb = null) => {
    if (reqOrDb && typeof reqOrDb.model === "function" && reqOrDb.models) return reqOrDb;
    if (reqOrDb?.userRole === "employee" && reqOrDb?.db) return reqOrDb.db;

    let employeeDb = getEmployeeDBConnection();
    if (!employeeDb && typeof connectEmployeeDB === "function" && process.env.MONGODB_EMPLOYEE_URI) {
        employeeDb = await connectEmployeeDB();
    }
    return employeeDb || reqOrDb?.db || null;
};

module.exports = {
    resolveAdminConnection,
    resolveCustomerConnection,
    resolveEmployeeConnection,
};
