const Owner = require("../../../models/UserType/owner-model");
const EmployeePermission = require("../../../models/Owner/HRMS/employeepermission-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getManagerActiveBranchIds } = require("../Main/branch-controller");
const { findOwnerSafely } = require("../../../utils/attendanceHelper");
const { paginateQuery } = require("../../../utils/paginationHelper");
const {
    resolveGranularPermissionFlags,
    verifyManagerPermission,
} = require("../../../utils/hrmsPermissionHelper");
const {
    EDITABLE_STATUSES,
    roundQty,
    getActorNameFromReq,
    buildStockCountQuery,
    getModels,
    recomputeStockCountSummary,
    sanitizeStockCountForViewer,
    createStockCountSession,
    applyScanOperationsToStockCount,
    submitStockCountSession,
    approveAndPostStockCountSession,
} = require("../../../utils/stockCountHelper");

const resolveViewerPermissions = async (req, ownerDbConnection) => {
    if (!req?.user || (req.userType !== "Manager" && !req.user.employeeid)) {
        return {
            canCount: true,
            canApprove: true,
            canViewExpected: true,
        };
    }

    const employeeId = Number(req.user.employeeid);
    if (!Number.isFinite(employeeId) || employeeId <= 0 || !ownerDbConnection) {
        return {
            canCount: false,
            canApprove: false,
            canViewExpected: false,
        };
    }

    const EmployeePermissionModel =
        ownerDbConnection.models.EmployeePermission ||
        ownerDbConnection.model("EmployeePermission", EmployeePermission);
    const record = await EmployeePermissionModel.findOne({ employeeid: employeeId }).lean();
    const flags = resolveGranularPermissionFlags(record?.permissions || {});
    return {
        canCount: Boolean(flags.inventory_stock_count),
        canApprove: Boolean(flags.approve_stock_count),
        canViewExpected: Boolean(flags.view_expected_stock_in_count),
    };
};

const get_stock_counts = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, ["inventory_stock_count", "approve_stock_count"]);
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        const { StockCountModel } = getModels(ownerDbConnection);

        const baseFilter = { ownerid: owner.ownerid };
        const rawBranch = req.params.selectedBranch ?? req.query.branchid ?? req.query.branchId;
        if (rawBranch !== undefined && rawBranch !== "" && String(rawBranch).toLowerCase() !== "all") {
            const bId = Number(rawBranch);
            if (!Number.isFinite(bId)) {
                return res.status(400).json({ message: "Invalid selectedBranch" });
            }
            if (managerBranchIds !== null && !managerBranchIds.includes(bId)) {
                return res.status(200).json(
                    req.query.page !== undefined || req.query.limit !== undefined
                        ? { isPaginated: true, data: [], totalRecords: 0, totalPages: 0, currentPage: 1, pageSize: Number(req.query.limit) || 10 }
                        : []
                );
            }
            baseFilter.branchid = bId;
        } else if (managerBranchIds !== null) {
            baseFilter.branchid = { $in: managerBranchIds };
        }

        if (req.query.fiscalyearid) {
            const fyId = Number(req.query.fiscalyearid);
            if (Number.isFinite(fyId)) baseFilter.fiscalyearid = fyId;
        }

        const result = await paginateQuery(StockCountModel, req.query, {
            baseFilter,
            searchFields: ["countNo", "branchname", "categoryname", "startedByName", "submittedByName", "approvedByName", "notes"],
            defaultSort: { createdAt: -1 },
            customFilter: (filter, qp) => {
                if (qp.fromDate || qp.toDate) {
                    const range = {};
                    if (qp.fromDate) range.$gte = `${String(qp.fromDate).trim().slice(0, 10)}T00:00:00.000Z`;
                    if (qp.toDate) range.$lte = `${String(qp.toDate).trim().slice(0, 10)}T23:59:59.999Z`;
                    filter.createdAt = range;
                }
                return filter;
            },
            transform: (row) =>
                sanitizeStockCountForViewer(row, {
                    canViewExpected: viewerPerms.canViewExpected,
                    includeItems: false,
                }),
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching stock counts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_stock_count_detail = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, ["inventory_stock_count", "approve_stock_count"]);
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const { StockCountModel } = getModels(ownerDbConnection);
        const countDoc = await StockCountModel.findOne(buildStockCountQuery(owner.ownerid, req.params.countId)).lean();
        if (!countDoc) return res.status(404).json({ message: "Stock count session not found" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(countDoc.branchid))) {
            return res.status(403).json({ message: "Access denied for this branch stock count" });
        }

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(200).json({
            stockCount: sanitizeStockCountForViewer(countDoc, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
            permissions: viewerPerms,
        });
    } catch (error) {
        console.error("Error fetching stock count detail:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const create_stock_count = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, "inventory_stock_count");
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const body = req.body || {};
        const branchId = body.branchid ?? body.branchId;
        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(branchId))) {
            return res.status(403).json({ message: "Access denied for this branch" });
        }

        const result = await createStockCountSession({
            owner,
            ownerDbConnection,
            branchId,
            scopeType: body.scopeType,
            categoryId: body.categoryid ?? body.categoryId,
            ingredientIds: body.ingredientIds,
            blindCount: body.blindCount,
            freezeMode: body.freezeMode,
            status: body.status,
            notes: body.notes,
            actorName: getActorNameFromReq(req, body.startedByName, owner),
            actorEmployeeId: req.user?.employeeid ? Number(req.user.employeeid) : null,
        });

        if (result.statusCode !== 201) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(201).json({
            message: "Stock count session created",
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error creating stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const scan_stock_count_item = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, "inventory_stock_count");
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const { StockCountModel } = getModels(ownerDbConnection);
        const countDoc = await StockCountModel.findOne(buildStockCountQuery(owner.ownerid, req.params.countId));
        if (!countDoc) return res.status(404).json({ message: "Stock count session not found" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(countDoc.branchid))) {
            return res.status(403).json({ message: "Access denied for this branch" });
        }

        const body = req.body || {};
        const operations = Array.isArray(body.scans) ? body.scans : [body];
        const result = await applyScanOperationsToStockCount({
            ownerDbConnection,
            ownerId: owner.ownerid,
            countDoc,
            operations,
            actorName: getActorNameFromReq(req, body.employeeName, owner),
            actorEmployeeId: req.user?.employeeid ? Number(req.user.employeeid) : null,
            defaultSource: body.source || "WEB_HID",
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(200).json({
            message: "Stock count updated",
            lastMatch: result.results[0] || null,
            results: result.results,
            errors: result.errors,
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error scanning stock count item:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const refresh_stock_count_snapshot = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, ["inventory_stock_count", "approve_stock_count"]);
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const { StockCountModel, InventoryItemModel } = getModels(ownerDbConnection);
        const countDoc = await StockCountModel.findOne(buildStockCountQuery(owner.ownerid, req.params.countId));
        if (!countDoc) return res.status(404).json({ message: "Stock count session not found" });

        if (!EDITABLE_STATUSES.includes(countDoc.status) && countDoc.status !== "PENDING_APPROVAL") {
            return res.status(400).json({ message: `Cannot refresh snapshot when status is ${countDoc.status}` });
        }

        const ingIds = (countDoc.items || []).map((i) => Number(i.ingredientid)).filter(Boolean);
        const freshIngredients = await InventoryItemModel.find({
            ownerid: owner.ownerid,
            ingredientid: { $in: ingIds },
        }).lean();
        const byId = new Map(freshIngredients.map((i) => [Number(i.ingredientid), i]));

        for (const item of countDoc.items || []) {
            const fresh = byId.get(Number(item.ingredientid));
            if (!fresh) continue;
            const bStock = (fresh.branchstocks || []).find((bs) => Number(bs.branchid) === Number(countDoc.branchid));
            if (bStock) {
                item.expectedStock = roundQty(Number(bStock.currentstock) || 0);
                item.costPerBaseUnit = roundQty(Number(bStock.costperbaseunit) || 0);
            }
        }

        recomputeStockCountSummary(countDoc);
        countDoc.updatedAt = new Date().toISOString();
        await countDoc.save();

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(200).json({
            message: "Expected stock snapshot refreshed",
            stockCount: sanitizeStockCountForViewer(countDoc, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error refreshing stock count snapshot:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const submit_stock_count = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, "inventory_stock_count");
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const { StockCountModel } = getModels(ownerDbConnection);
        const countDoc = await StockCountModel.findOne(buildStockCountQuery(owner.ownerid, req.params.countId));
        if (!countDoc) return res.status(404).json({ message: "Stock count session not found" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(countDoc.branchid))) {
            return res.status(403).json({ message: "Access denied for this branch" });
        }

        const result = await submitStockCountSession({
            owner,
            adminDb: req.db,
            countDoc,
            actorName: getActorNameFromReq(req, req.body?.submittedByName, owner),
            actorEmployeeId: req.user?.employeeid ? Number(req.user.employeeid) : null,
            notes: req.body?.notes,
        });

        if (result.statusCode !== 200) {
            return res.status(result.statusCode).json({ message: result.message });
        }

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(200).json({
            message: "Stock count submitted for approval",
            stockCount: sanitizeStockCountForViewer(result.stockCount, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error submitting stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const approve_and_post_stock_count = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, "approve_stock_count");
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const countQuery = buildStockCountQuery(owner.ownerid, req.params.countId);
        const { StockCountModel } = getModels(ownerDbConnection);
        const previewDoc = await StockCountModel.findOne(countQuery).select("branchid").lean();
        if (!previewDoc) return res.status(404).json({ message: "Stock count session not found" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(previewDoc.branchid))) {
            return res.status(403).json({ message: "Access denied for this branch" });
        }

        const result = await approveAndPostStockCountSession({
            owner,
            adminDb: req.db,
            ownerDbConnection,
            countQuery,
            actorName: getActorNameFromReq(req, req.body?.approvedByName, owner),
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
        console.error("Error approving stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const cancel_stock_count = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const permError = await verifyManagerPermission(req, ownerDbConnection, ["inventory_stock_count", "approve_stock_count"]);
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const { StockCountModel } = getModels(ownerDbConnection);
        const countDoc = await StockCountModel.findOne(buildStockCountQuery(owner.ownerid, req.params.countId));
        if (!countDoc) return res.status(404).json({ message: "Stock count session not found" });

        const managerBranchIds = await getManagerActiveBranchIds(owner, req);
        if (managerBranchIds !== null && !managerBranchIds.includes(Number(countDoc.branchid))) {
            return res.status(403).json({ message: "Access denied for this branch" });
        }

        if (countDoc.status === "COMPLETED") {
            return res.status(409).json({ message: "Completed stock counts cannot be cancelled" });
        }
        if (countDoc.status === "CANCELLED") {
            return res.status(409).json({ message: "Stock count is already cancelled" });
        }

        const now = new Date().toISOString();
        countDoc.status = "CANCELLED";
        countDoc.cancelledByName = getActorNameFromReq(req, req.body?.cancelledByName, owner);
        countDoc.cancelledAt = now;
        if (typeof req.body?.notes === "string" && req.body.notes.trim()) {
            countDoc.notes = req.body.notes.trim();
        }
        countDoc.updatedAt = now;
        await countDoc.save();

        const viewerPerms = await resolveViewerPermissions(req, ownerDbConnection);
        return res.status(200).json({
            message: "Stock count cancelled",
            stockCount: sanitizeStockCountForViewer(countDoc, {
                canViewExpected: viewerPerms.canViewExpected,
                includeItems: true,
            }),
        });
    } catch (error) {
        console.error("Error cancelling stock count:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_stock_counts,
    get_stock_count_detail,
    create_stock_count,
    scan_stock_count_item,
    refresh_stock_count_snapshot,
    submit_stock_count,
    approve_and_post_stock_count,
    cancel_stock_count,
};
