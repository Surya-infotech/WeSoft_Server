const Owner = require("../../../models/UserType/owner-model");
const Policy = require("../../../models/Owner/System/policy-model");
const Business = require("../../../models/Owner/Main/business-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_policies = async (req, res) => {
    const { ownerId } = req.params;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);

        const policies = await PolicyModel.find().sort({ updatedAt: -1 });

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedPolicies = [...policies];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedPolicies = pagedPolicies.filter(p =>
                (p.title && p.title.toLowerCase().includes(q)) ||
                (p.policyType && p.policyType.toLowerCase().includes(q)) ||
                (p.businessname && p.businessname.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedPolicies.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedPolicies.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedPolicies.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                policies: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json(policies);
    } catch (error) {
        console.log("Error fetching policies:", error);
        return res.status(500).json({ message: "Server error" });
    }
};
const add_policy = async (req, res) => {
    try {
        const { businessid, policyType, title, content } = req.body;
        if (!businessid || !policyType || !title) return res.status(400).json({ message: "All fields are required" });

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);
        const BusinessModel = ownerDbConnection.model("Business", Business);

        const business = await BusinessModel.findOne({ businessid: Number(businessid) });
        const businessname = business ? business.businessname : "";

        const existingPolicy = await PolicyModel.findOne({
            businessid: Number(businessid),
            policyType: policyType,
            title: { $regex: new RegExp(`^${title.trim()}$`, "i") },
        });
        if (existingPolicy) return res.status(400).json({ message: "Policy Already Exists" });

        const maxPolicyId = await PolicyModel.findOne().sort({ policyid: -1 });
        const nextPolicyId = maxPolicyId ? parseInt(maxPolicyId.policyid) + 1 : 1;

        const newPolicy = new PolicyModel({
            ownerid: owner.ownerid,
            policyid: nextPolicyId,
            businessid: Number(businessid),
            businessname,
            policyType,
            title: title.trim(),
            content: content || "",
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        await newPolicy.save();
        return res.status(201).json({ message: "Policy added successfully" });
    } catch (error) {
        console.log("Error adding policy:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_policy = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);

        const policy = await PolicyModel.findOne({ _id: req.params.policyId });
        if (!policy) return res.status(404).json({ message: "Policy not found" });

        return res.status(200).json(policy);
    } catch (error) {
        console.log("Error fetching Policy by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_policy_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);

        const status = req.body.status;
        const policy = await PolicyModel.findByIdAndUpdate(
            req.params.policyId,
            { status, updatedAt: new Date().toISOString() },
            { new: true }
        );
        if (!policy) return res.status(404).json({ message: "Policy not found" });

        return res.status(200).json(policy);
    } catch (error) {
        console.log("Error updating Policy status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_policy = async (req, res) => {
    try {
        const { businessid, policyType, title, content, status } = req.body;
        if (!businessid || !policyType || !title) return res.status(400).json({ message: "All fields are required" });

        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);
        const BusinessModel = ownerDbConnection.model("Business", Business);

        const business = await BusinessModel.findOne({ businessid: Number(businessid) });
        const businessname = business ? business.businessname : "";

        const existingPolicy = await PolicyModel.findOne({
            businessid: Number(businessid),
            policyType: policyType,
            title: { $regex: new RegExp(`^${title.trim()}$`, "i") },
            _id: { $ne: req.params.policyId }
        });
        if (existingPolicy) return res.status(400).json({ message: "Policy Already Exists" });

        const policy = await PolicyModel.findByIdAndUpdate(
            req.params.policyId,
            {
                businessid: Number(businessid),
                businessname,
                policyType,
                title: title.trim(),
                content: content || "",
                status,
                updatedAt: new Date().toISOString()
            },
            { new: true }
        );
        if (!policy) return res.status(404).json({ message: "Policy not found" });

        return res.status(200).json(policy);
    } catch (error) {
        console.log("Error updating Policy:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_policy = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PolicyModel = ownerDbConnection.model("Policy", Policy);

        const policy = await PolicyModel.findOne({ _id: req.params.policyId });
        if (!policy) return res.status(404).json({ message: "Policy not found" });

        await PolicyModel.deleteOne({ _id: req.params.policyId });
        return res.status(200).json({ message: "Policy deleted successfully" });
    } catch (error) {
        console.log("Error deleting Policy:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_policies,
    add_policy,
    edit_policy,
    update_policy_status,
    update_policy,
    delete_policy
};