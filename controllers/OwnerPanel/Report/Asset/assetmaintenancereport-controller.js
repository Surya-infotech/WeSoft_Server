const AssetMaintenance = require("../../../../models/Owner/Asset/asset-maintenance-model");
const Asset = require("../../../../models/Owner/Asset/asset-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

// Asset Maintenance Report Controller
const getAssetMaintenanceReport = async (req, res) => {
    try {
        const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchId = selectedBranch;
        const fiscalYearId = selectedFiscalYear;
        const { serviceType, search, sortBy, order, page, limit, all } = req.query;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const MaintenanceModel = ownerDbConnection.models.AssetMaintenance || ownerDbConnection.model("AssetMaintenance", AssetMaintenance, "asset_maintenances");
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");

        const query = { ownerid: owner.ownerid, branchid: Number(branchId), fiscalyearid: Number(fiscalYearId) };
        if (serviceType && serviceType !== "all") query.servicetype = serviceType;
        if (search && search.trim()) {
            const regex = new RegExp(search.trim(), "i");
            query.$or = [
                { assetname: regex },
                { vendorname: regex },
                { technicianname: regex },
                { description: regex }
            ];
        }

        const [logs, branches, assets] = await Promise.all([
            MaintenanceModel.find(query).sort({ servicedate: -1, createdAt: -1 }),
            BranchModel.find({ ownerid: owner.ownerid }),
            AssetModel.find({ ownerid: owner.ownerid })
        ]);

        const branchMap = {};
        branches.forEach(b => { branchMap[b.branchid] = b; });

        const assetMap = {};
        assets.forEach(a => { assetMap[a.assetid] = a; });

        let totalCost = 0;
        let upcomingCount = 0;
        let overdueCount = 0;
        const todayStr = new Date().toISOString().split("T")[0];

        const rows = logs.map(item => {
            const obj = item.toObject ? item.toObject() : { ...item };
            const br = branchMap[obj.branchid] || {};
            const ast = assetMap[obj.assetid] || {};
            const cost = Number(obj.servicecost) || 0;
            totalCost += cost;

            if (obj.nextduedate) {
                if (obj.nextduedate < todayStr) overdueCount++;
                else upcomingCount++;
            }

            return {
                _id: obj._id,
                maintenanceid: obj.maintenanceid,
                fiscalyearid: obj.fiscalyearid,
                assetid: obj.assetid,
                asset_id: ast._id ? String(ast._id) : (obj.asset_id || ""),
                assetname: obj.assetname || ast.assetname || "",
                branchid: obj.branchid,
                branchname: obj.branchname || br.branchname || "",
                servicetype: obj.servicetype || "preventive",
                servicedate: obj.servicedate || "",
                servicecost: cost,
                currencysymbol: obj.currencysymbol || br.currencysymbol || "",
                currencyposition: obj.currencyposition || br.currencyposition || "before",
                decimal: obj.decimal !== undefined ? obj.decimal : (br.decimal !== undefined ? br.decimal : 2),
                thousandseparator: obj.thousandseparator || br.thousandseparator || ",",
                decimalseparator: obj.decimalseparator || br.decimalseparator || ".",
                vendorname: obj.vendorname || "",
                technicianname: obj.technicianname || "",
                description: obj.description || "",
                nextduedate: obj.nextduedate || "",
                statusafterservice: obj.statusafterservice || "in_use",
                createdAt: obj.createdAt
            };
        });

        const totalServices = rows.length;
        const averageCost = totalServices > 0 ? Number((totalCost / totalServices).toFixed(2)) : 0;

        const summary = {
            totalServices,
            totalCost,
            upcomingCount,
            overdueCount,
            averageCost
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
                if (sortBy === 'servicedate' || sortBy === 'nextduedate' || sortBy === 'createdAt') {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (serviceType && serviceType !== "all"))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedRows.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                summary,
                rows: sliced,
                logs: sliced,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ summary, rows: pagedRows, logs: pagedRows, currencyDetails });
    } catch (err) {
        console.error("getAssetMaintenanceReport error:", err);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getAssetMaintenanceReport
};