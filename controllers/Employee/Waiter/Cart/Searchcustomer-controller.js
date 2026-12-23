const Customer = require("../../../../models/UserType/customer-model");
const Owner = require("../../../../models/UserType/owner-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../../src/customerDB");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { findOwnerSafely } = require("../../../../utils/attendanceHelper");
const { computeLightweightGuestInsight, normalizePhoneDigits } = require("../../../../utils/customer360Helper");

const searchCustomerByMobile = async (req, res) => {
    try {
        const rawPhone = String(req.params.fullMobileNumber || "").trim();
        const digits = normalizePhoneDigits(rawPhone);
        const ownerIdParam = req.query?.ownerId;
        const branchIdParam = req.query?.branchId;

        let CustomerModel;
        if (req.userRole === "customer") {
            CustomerModel = Customer(req.db);
        } else {
            await connectCustomerDB();
            const cdb = getCustomerDBConnection();
            CustomerModel = cdb ? Customer(cdb) : null;
        }

        let customer = null;
        if (CustomerModel && rawPhone) {
            customer = await CustomerModel.findOne({ phone: rawPhone });
            if (!customer && digits.length >= 6) {
                customer = await CustomerModel.findOne({ phone: { $regex: new RegExp(`${digits.slice(-8)}$`) } });
            }
        }

        let guestSummary = null;
        if (ownerIdParam && req.userRole === "admin") {
            const owner = await findOwnerSafely(Owner(req.db), ownerIdParam);
            if (owner?.dbName) {
                const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                guestSummary = await computeLightweightGuestInsight({
                    ownerDbConnection,
                    ownerId: owner.ownerid,
                    branchId: branchIdParam,
                    customerId: customer?.customerid ?? null,
                    phone: rawPhone,
                });
            }
        }

        if (!customer && !guestSummary) {
            return res.status(404).json({ message: "Customer not found with this mobile number." });
        }

        return res.status(200).json({
            message: "Customer found successfully.",
            customer: customer || {
                customerid: guestSummary?.customerid ?? null,
                customerfirstname: guestSummary?.fullname || "Walk-In",
                customerlastname: "",
                phone: guestSummary?.phone || rawPhone,
            },
            guestSummary,
        });
    } catch (error) {
        console.log("Error searching customer by mobile:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Lightweight guest insight lookup for EmployeeApp Waiter & Cashier carts.
 */
const get_employee_guest_summary = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const rawPhone = String(req.query?.phone || req.body?.phone || "").trim();
        const customerIdParam = req.query?.customerId ?? req.body?.customerId ?? null;
        const digits = normalizePhoneDigits(rawPhone);

        if (!customerIdParam && digits.length < 6) {
            return res.status(200).json({ guestSummary: null });
        }

        const owner = await findOwnerSafely(Owner(req.db), ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const guestSummary = await computeLightweightGuestInsight({
            ownerDbConnection,
            ownerId: owner.ownerid,
            branchId,
            customerId: customerIdParam,
            phone: rawPhone,
        });

        return res.status(200).json({ guestSummary: guestSummary || null });
    } catch (error) {
        console.log("Error fetching Employee guest summary:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { searchCustomerByMobile, get_employee_guest_summary };