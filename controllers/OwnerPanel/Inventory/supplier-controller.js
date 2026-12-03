const Supplier = require("../../../models/Owner/Inventory/supplier-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { paginateQuery } = require("../../../utils/paginationHelper");

const get_suppliers = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const result = await paginateQuery(SupplierModel, req.query, {
            baseFilter: { ownerid: owner.ownerid },
            searchFields: ["suppliername", "contactperson", "email", "phone", "city"],
            defaultSort: { updatedAt: -1 }
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching suppliers:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_suppliers_statustrue = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");
        const suppliers = await SupplierModel.find({ ownerid: owner.ownerid, status: true }).sort({ suppliername: 1 });
        return res.status(200).json(suppliers);
    } catch (error) {
        console.error("Error fetching active suppliers:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_supplier = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { suppliername, contactperson, phone, email, taxnumber, address, country, countryname, countrycode, state, statename, city, cityname } = req.body;
        if (!suppliername || !phone) {
            return res.status(400).json({ message: "Supplier name and phone are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const existingSupplier = await SupplierModel.findOne({
            ownerid: owner.ownerid,
            $or: [
                { suppliername: { $regex: new RegExp(`^${suppliername.trim()}$`, "i") } },
                { phone: phone.trim() }
            ]
        });
        if (existingSupplier) {
            if (existingSupplier.suppliername.toLowerCase() === suppliername.trim().toLowerCase()) {
                return res.status(400).json({ message: "Supplier name already exists" });
            }
            return res.status(400).json({ message: "Phone number already exists" });
        }

        const maxSupplierId = await SupplierModel.findOne().sort({ supplierid: -1 });
        const supplierid = maxSupplierId ? parseInt(maxSupplierId.supplierid) + 1 : 1;
        const now = new Date().toISOString();
        const finalTaxNumber = String(taxnumber !== undefined ? taxnumber : "").trim();

        const newSupplier = new SupplierModel({
            ownerid: owner.ownerid,
            supplierid,
            suppliername: suppliername.trim(),
            contactperson: contactperson ? contactperson.trim() : "",
            phone: phone.trim(),
            email: email ? email.trim() : "",
            taxnumber: finalTaxNumber,
            address: address ? address.trim() : "",
            country: countryname || country || "",
            countryname: countryname || country || "",
            countrycode: countrycode || "",
            state: statename || state || "",
            statename: statename || state || "",
            city: cityname || city || "",
            cityname: cityname || city || "",
            status: true,
            createdAt: now,
            updatedAt: now
        });

        await newSupplier.save();
        return res.status(201).json(newSupplier);
    } catch (error) {
        console.error("Error adding supplier:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_supplier = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const supplier = await SupplierModel.findOne({ ownerid: owner.ownerid, _id: req.params.supplierId });
        if (!supplier) return res.status(404).json({ message: "Supplier not found" });

        return res.status(200).json(supplier);
    } catch (error) {
        console.error("Error fetching supplier details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_supplier = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const { suppliername, contactperson, phone, email, taxnumber, address, country, countryname, countrycode, state, statename, city, cityname, status } = req.body;
        if (!suppliername || !phone) {
            return res.status(400).json({ message: "Supplier name and phone are required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const supplier = await SupplierModel.findOne({ ownerid: owner.ownerid, _id: req.params.supplierId });
        if (!supplier) return res.status(404).json({ message: "Supplier not found" });

        const duplicate = await SupplierModel.findOne({
            ownerid: owner.ownerid,
            _id: { $ne: supplier._id },
            $or: [
                { suppliername: { $regex: new RegExp(`^${suppliername.trim()}$`, "i") } },
                { phone: phone.trim() }
            ]
        });
        if (duplicate) {
            if (duplicate.suppliername.toLowerCase() === suppliername.trim().toLowerCase()) {
                return res.status(400).json({ message: "Supplier name already exists" });
            }
            return res.status(400).json({ message: "Phone number already exists" });
        }

        const finalTaxNumber = String(taxnumber !== undefined ? taxnumber : (supplier.taxnumber || "")).trim();

        supplier.suppliername = suppliername.trim();
        supplier.contactperson = contactperson ? contactperson.trim() : "";
        supplier.phone = phone.trim();
        supplier.email = email ? email.trim() : "";
        supplier.taxnumber = finalTaxNumber;
        supplier.address = address ? address.trim() : "";
        supplier.country = countryname || country || supplier.country || "";
        supplier.countryname = countryname || country || supplier.countryname || "";
        supplier.countrycode = countrycode || supplier.countrycode || "";
        supplier.state = statename || state || supplier.state || "";
        supplier.statename = statename || state || supplier.statename || "";
        supplier.city = cityname || city || supplier.city || "";
        supplier.cityname = cityname || city || supplier.cityname || "";
        if (status !== undefined) {
            supplier.status = Boolean(status);
        }
        supplier.updatedAt = new Date().toISOString();

        await supplier.save();
        return res.status(200).json(supplier);
    } catch (error) {
        console.error("Error updating supplier:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_supplier_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const supplier = await SupplierModel.findOne({ ownerid: owner.ownerid, _id: req.params.supplierId });
        if (!supplier) return res.status(404).json({ message: "Supplier not found" });

        supplier.status = req.body.status !== undefined ? req.body.status : !supplier.status;
        supplier.updatedAt = new Date().toISOString();
        await supplier.save();

        return res.status(200).json(supplier);
    } catch (error) {
        console.error("Error updating supplier status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_supplier = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SupplierModel = ownerDbConnection.model("Supplier", Supplier, "suppliers");

        const supplier = await SupplierModel.findOne({ ownerid: owner.ownerid, _id: req.params.supplierId });
        if (!supplier) return res.status(404).json({ message: "Supplier not found" });

        await SupplierModel.deleteOne({ _id: supplier._id });

        return res.status(200).json({ message: "Supplier deleted successfully" });
    } catch (error) {
        console.error("Error deleting supplier:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_suppliers,
    get_suppliers_statustrue,
    add_supplier,
    edit_supplier,
    update_supplier,
    update_supplier_status,
    delete_supplier
};