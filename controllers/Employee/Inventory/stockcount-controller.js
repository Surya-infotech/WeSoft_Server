const Owner = require("../../../models/UserType/owner-model");
const JobHistory = require("../../../models/Employee/Profile/jobhistory-model");
const Employee_Owner = require("../../../models/Owner/HRMS/employee-model");
const EmployeePermission = require("../../../models/Owner/HRMS/employeepermission-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const { connectAdminDB, getAdminDBConnection } = require("../../../src/adminDB");
const { connectEmployeeDB, getEmployeeDBConnection } = require("../../../src/employeeDB");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const {
    resolveGranularPermissionFlags,
    hasGranularPermission,
} = require("../../../utils/hrmsPermissionHelper");
const {
    buildStockCountQuery,
    getModels,
    sanitizeStockCountForViewer,
    createStockCountSession,
    applyScanOperationsToStockCount,
    submitStockCountSession,
    approveAndPostStockCountSession,
} = require("../../../utils/stockCountHelper");

const resolveAuthenticatedEmployeeStockContext = async (req, requiredPermission = "inventory_stock_count") => {
    const centralEmployee = req.user;
    if (!centralEmployee || !centralEmployee.employeeid) {
        return { errorStatus: 401, errorMessage: "Employee authentication required" };
    }

    await connectEmployeeDB();
    const empDb = req.db && req.userRole === "employee" ? req.db : getEmployeeDBConnection();
    const activeJob = await JobHistory(empDb)
        .findOne({
            employeeid: centralEmployee.employeeid,
            status: true,
            availabilitystatus: "Active",
        })
        .lean();

    if (!activeJob) {
        return { errorStatus: 404, errorMessage: "No active branch assignment found" };
    }

    await connectAdminDB();
    const adminDb = req.app?.locals?.mainDB || getAdminDBConnection();
    const owner = await findOwnerSafely(Owner(adminDb), activeJob.ownerid);
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner workspace not found" };
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.model("Branches", Branch);
    const branch = await findBranchSafely(BranchModel, activeJob.branchid);
    if (!branch) {
        return { errorStatus: 404, errorMessage: "Branch not found" };
    }

    const EmployeeModel = ownerDbConnection.models.Employee || ownerDbConnection.model("Employee", Employee_Owner);
    const EmployeePermissionModel =
        ownerDbConnection.models.EmployeePermission ||
        ownerDbConnection.model("EmployeePermission", EmployeePermission);

    const [tenantEmployee, permDoc] = await Promise.all([
        EmployeeModel.findOne({
            employeeid: centralEmployee.employeeid,
            branchid: branch.branchid,
            status: true,
        }).lean(),
        EmployeePermissionModel.findOne({
            employeeid: centralEmployee.employeeid,
        }).lean(),
    ]);

    if (!tenantEmployee) {
        return { errorStatus: 403, errorMessage: "Active branch employee profile not found" };
    }

    const rawPerms = permDoc?.permissions || {};
    const flags = resolveGranularPermissionFlags(rawPerms);
    if (requiredPermission && (Object.keys(rawPerms).length === 0 || !hasGranularPermission(rawPerms, requiredPermission))) {
        const permLabel = Array.isArray(requiredPermission) ? requiredPermission.join(" or ") : requiredPermission;
        return {
            errorStatus: 403,
            errorMessage: `Permission denied: missing ${permLabel}`,
        };
    }

    const actorName = `${tenantEmployee.employeefirstname || centralEmployee.employeefirstname || ""} ${tenantEmployee.employeelastname || centralEmployee.employeelastname || ""}`.trim() || "Staff";

    return {
        owner,
        adminDb,
        ownerDbConnection,
        branch,
        employee: tenantEmployee,
        actorName,
        flags,
    };
};

const get_stock_count_meta = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, ["inventory_stock_count", "approve_stock_count"]);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, flags } = ctx;
        const { InventoryItemModel, InventoryCategoryModel } = getModels(ownerDbConnection);

        const [categories, branchIngredients] = await Promise.all([
            InventoryCategoryModel.find({ ownerid: owner.ownerid, status: true })
                .select("categoryid categoryname")
                .sort({ categoryname: 1 })
                .lean(),
            InventoryItemModel.find({
                ownerid: owner.ownerid,
                status: true,
                "branchstocks.branchid": Number(branch.branchid),
            })
                .select("ingredientid ingredientname ingredientcode barcode barcodes baseunit categoryid category branchstocks")
                .lean(),
        ]);

        let lowStockCount = 0;
        for (const ing of branchIngredients) {
            const bStock = (ing.branchstocks || []).find((bs) => Number(bs.branchid) === Number(branch.branchid));
            if (bStock && (Number(bStock.currentstock) || 0) <= (Number(bStock.lowstockthreshold) || 0)) {
                lowStockCount += 1;
            }
        }

        return res.status(200).json({
            branchid: branch.branchid,
            branchname: branch.branchname,
            totalBranchIngredients: branchIngredients.length,
            lowStockCount,
            categories,
            permissions: {
                inventory_stock_count: Boolean(flags.inventory_stock_count),
                approve_stock_count: Boolean(flags.approve_stock_count),
                view_expected_stock_in_count: Boolean(flags.view_expected_stock_in_count),
            },
        });
    } catch (error) {
        console.error("Error fetching employee stock count meta:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branch_stock_counts = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, ["inventory_stock_count", "approve_stock_count"]);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, flags } = ctx;
        const { StockCountModel } = getModels(ownerDbConnection);

        const query = {
            ownerid: owner.ownerid,
            branchid: Number(branch.branchid),
        };
        if (req.query.status && req.query.status !== "all") {
            query.status = String(req.query.status).toUpperCase();
        }

        const docs = await StockCountModel.find(query)
            .select("-items -scanLogs")
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();

        const stockCounts = docs.map((doc) =>
            sanitizeStockCountForViewer(doc, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: false,
            })
        );

        return res.status(200).json({
            branchid: branch.branchid,
            branchname: branch.branchname,
            permissions: {
                inventory_stock_count: Boolean(flags.inventory_stock_count),
                approve_stock_count: Boolean(flags.approve_stock_count),
                view_expected_stock_in_count: Boolean(flags.view_expected_stock_in_count),
            },
            stockCounts,
        });
    } catch (error) {
        console.error("Error fetching employee branch stock counts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_branch_stock_count_detail = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, ["inventory_stock_count", "approve_stock_count"]);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, flags } = ctx;
        const { StockCountModel } = getModels(ownerDbConnection);

        const countDoc = await StockCountModel.findOne({
            ...buildStockCountQuery(owner.ownerid, req.params.countId),
            branchid: Number(branch.branchid),
        }).lean();

        if (!countDoc) {
            return res.status(404).json({ message: "Stock count session not found for your branch" });
        }

        return res.status(200).json({
            stockCount: sanitizeStockCountForViewer(countDoc, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: true,
            }),
            permissions: {
                inventory_stock_count: Boolean(flags.inventory_stock_count),
                approve_stock_count: Boolean(flags.approve_stock_count),
                view_expected_stock_in_count: Boolean(flags.view_expected_stock_in_count),
            },
        });
    } catch (error) {
        console.error("Error fetching employee stock count detail:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_branch_stock_count = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, "inventory_stock_count");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, employee, actorName, flags } = ctx;
        const body = req.body || {};

        const result = await createStockCountSession({
            owner,
            ownerDbConnection,
            branchId: branch.branchid,
            scopeType: body.scopeType || "FULL_BRANCH",
            categoryId: body.categoryid ?? body.categoryId,
            ingredientIds: body.ingredientIds,
            blindCount: body.blindCount,
            freezeMode: body.freezeMode,
            status: body.status,
            notes: body.notes,
            actorName,
            actorEmployeeId: employee.employeeid,
        });

        if (result.statusCode !== 201) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        return res.status(201).json({
            message: "Stock count session created",
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error creating employee stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const scan_branch_stock_count_item = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, "inventory_stock_count");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, employee, actorName, flags } = ctx;
        const { StockCountModel } = getModels(ownerDbConnection);

        const countDoc = await StockCountModel.findOne({
            ...buildStockCountQuery(owner.ownerid, req.params.countId),
            branchid: Number(branch.branchid),
        });
        if (!countDoc) {
            return res.status(404).json({ message: "Stock count session not found for your branch" });
        }

        const body = req.body || {};
        const operations = Array.isArray(body.scans) ? body.scans : [body];
        const result = await applyScanOperationsToStockCount({
            ownerDbConnection,
            ownerId: owner.ownerid,
            countDoc,
            operations,
            actorName,
            actorEmployeeId: employee.employeeid,
            defaultSource: body.source || "MOBILE_CAMERA",
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        return res.status(200).json({
            message: "Stock count updated",
            lastMatch: result.results[0] || null,
            results: result.results,
            errors: result.errors,
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error scanning employee stock count item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const sync_branch_stock_count_scans = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, "inventory_stock_count");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, branch, employee, actorName, flags } = ctx;
        const { StockCountModel } = getModels(ownerDbConnection);

        const countDoc = await StockCountModel.findOne({
            ...buildStockCountQuery(owner.ownerid, req.params.countId),
            branchid: Number(branch.branchid),
        });
        if (!countDoc) {
            return res.status(404).json({ message: "Stock count session not found for your branch" });
        }

        const scans = Array.isArray(req.body?.scans) ? req.body.scans : [];
        const result = await applyScanOperationsToStockCount({
            ownerDbConnection,
            ownerId: owner.ownerid,
            countDoc,
            operations: scans,
            actorName,
            actorEmployeeId: employee.employeeid,
            defaultSource: req.body?.source || "MOBILE_CAMERA",
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        return res.status(200).json({
            message: "Offline scans synced",
            results: result.results,
            errors: result.errors,
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error syncing employee offline scans:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const submit_branch_stock_count = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, "inventory_stock_count");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, adminDb, ownerDbConnection, branch, employee, actorName, flags } = ctx;
        const { StockCountModel } = getModels(ownerDbConnection);

        const countDoc = await StockCountModel.findOne({
            ...buildStockCountQuery(owner.ownerid, req.params.countId),
            branchid: Number(branch.branchid),
        });
        if (!countDoc) {
            return res.status(404).json({ message: "Stock count session not found for your branch" });
        }

        const result = await submitStockCountSession({
            owner,
            adminDb,
            countDoc,
            actorName,
            actorEmployeeId: employee.employeeid,
            notes: req.body?.notes,
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        return res.status(200).json({
            message: "Stock count submitted for approval",
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: Boolean(flags.view_expected_stock_in_count),
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error submitting employee stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const approve_branch_stock_count = async (req, res) => {
    try {
        const ctx = await resolveAuthenticatedEmployeeStockContext(req, "approve_stock_count");
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, adminDb, ownerDbConnection, branch, actorName } = ctx;
        const countQuery = {
            ...buildStockCountQuery(owner.ownerid, req.params.countId),
            branchid: Number(branch.branchid),
        };

        const result = await approveAndPostStockCountSession({
            owner,
            adminDb,
            ownerDbConnection,
            countQuery,
            actorName,
            notes: req.body?.notes,
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        return res.status(200).json({
            message: "Stock count approved and posted to inventory ledger",
            postedAdjustmentsCount: result.postedAdjustmentsCount,
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: true,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error approving employee stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_stock_count_meta,
    get_branch_stock_counts,
    get_branch_stock_count_detail,
    create_branch_stock_count,
    scan_branch_stock_count_item,
    sync_branch_stock_count_scans,
    submit_branch_stock_count,
    approve_branch_stock_count,
};
