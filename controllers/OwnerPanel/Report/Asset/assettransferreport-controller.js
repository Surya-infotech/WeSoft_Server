const AssetTransfer = require("../../../../models/Owner/Asset/asset-transfer-model");
const Asset = require("../../../../models/Owner/Asset/asset-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

// Asset Transfer Report Controller
const getAssetTransferReport = async (req, res) => {
    try {
        const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchId = selectedBranch;
        const fiscalYearId = selectedFiscalYear;
        const { status, search, sortBy, order, page, limit, all } = req.query;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const TransferModel = ownerDbConnection.models.AssetTransfer || ownerDbConnection.model("AssetTransfer", AssetTransfer, "asset_transfers");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");

        const query = {
            ownerid: owner.ownerid,
            $or: [{ frombranchid: Number(branchId) }, { tobranchid: Number(branchId) }],
            fiscalyearid: Number(fiscalYearId)
        };
        if (status && status !== "all") query.status = status;
        if (search && search.trim()) {
            const regex = new RegExp(search.trim(), "i");
            query.$and = [
                {
                    $or: [
                        { assetname: regex },
                        { frombranchname: regex },
                        { tobranchname: regex },
                        { reason: regex }
                    ]
                }
            ];
        }

        const [transfers, assets, branches] = await Promise.all([
            TransferModel.find(query).sort({ transferdate: -1, createdAt: -1 }),
            AssetModel.find({ ownerid: owner.ownerid }),
            BranchModel.find({ ownerid: owner.ownerid })
        ]);

        const assetMap = {};
        assets.forEach(a => { assetMap[a.assetid] = a; });

        const branchMap = {};
        branches.forEach(b => { branchMap[b.branchid] = b; });

        let dispatchedCount = 0;
        let receivedCount = 0;
        let cancelledCount = 0;

        const rows = transfers.map(item => {
            const obj = item.toObject ? item.toObject() : { ...item };
            const ast = assetMap[obj.assetid] || {};
            if (obj.status === "dispatched") dispatchedCount++;
            else if (obj.status === "received") receivedCount++;
            else if (obj.status === "cancelled") cancelledCount++;

            return {
                _id: obj._id,
                transferid: obj.transferid,
                fiscalyearid: obj.fiscalyearid,
                assetid: obj.assetid,
                asset_id: ast._id ? String(ast._id) : (obj.asset_id || ""),
                assetname: obj.assetname || ast.assetname || "",
                frombranchid: obj.frombranchid,
                frombranchname: obj.frombranchname || "",
                tobranchid: obj.tobranchid,
                tobranchname: obj.tobranchname || "",
                transferdate: obj.transferdate || "",
                receiveddate: obj.receiveddate || "",
                reason: obj.reason || "",
                status: obj.status || "dispatched",
                createdAt: obj.createdAt
            };
        });

        const summary = {
            totalTransfers: rows.length,
            dispatchedCount,
            receivedCount,
            cancelledCount
        };

        const activeBranch = branchMap[branchId] || branches[0] || {};
        const currencyDetails = {
            currencysymbol: activeBranch.currencysymbol || "",
            currencyposition: activeBranch.currencyposition || "before",
            decimal: activeBranch.decimal !== undefined ? activeBranch.decimal : 2,
            thousandseparator: activeBranch.thousandseparator || ",",
            decimalseparator: activeBranch.decimalseparator || "."
        };

        let pagedRows = [...rows];
        if (sortBy) {
            const isAsc = order === "asc";
            pagedRows.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (sortBy === 'transferdate' || sortBy === 'receiveddate' || sortBy === 'createdAt') {
                    const da = new Date(va).getTime() || 0;
                    const db = new Date(vb).getTime() || 0;
                    return isAsc ? da - db : db - da;
                }
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (status && status !== "all"))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedRows.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                summary,
                rows: sliced,
                transfers: sliced,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ summary, rows: pagedRows, transfers: pagedRows, currencyDetails });
    } catch (err) {
        console.error("getAssetTransferReport error:", err);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getAssetTransferReport
};