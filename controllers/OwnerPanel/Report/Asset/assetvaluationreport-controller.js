const Asset = require("../../../../models/Owner/Asset/asset-model");
const AssetCategory = require("../../../../models/Owner/Asset/asset-category-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

// Asset Valuation & Inventory Report Controller
const getAssetValuationReport = async (req, res) => {
    try {
        const { ownerId, selectedBranch } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchId = selectedBranch;
        const { category, categoryId, status, search, sortBy, order, page, limit, all } = req.query;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const AssetModel = ownerDbConnection.models.Asset || ownerDbConnection.model("Asset", Asset, "assets");
        const CategoryModel = ownerDbConnection.models.AssetCategory || ownerDbConnection.model("AssetCategory", AssetCategory, "asset_categories");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");

        const query = { ownerid: owner.ownerid, branchid: Number(branchId) };
        if (categoryId) query.categoryid = Number(categoryId);
        if (status && status !== "all") query.status = status;
        if (search && search.trim()) {
            const regex = new RegExp(search.trim(), "i");
            query.$or = [
                { assetname: regex },
                { assetcode: regex },
                { serialnumber: regex },
                { location: regex }
            ];
        }

        const [assets, categories, branches] = await Promise.all([
            AssetModel.find(query).sort({ createdAt: -1 }),
            CategoryModel.find({ ownerid: owner.ownerid }),
            BranchModel.find({ ownerid: owner.ownerid })
        ]);

        const catMap = {};
        categories.forEach(c => { catMap[c.categoryid] = c.categoryname; });
        const branchMap = {};
        branches.forEach(b => { branchMap[b.branchid] = b; });

        let rows = assets.map(item => {
            const obj = item.toObject ? item.toObject() : { ...item };
            if (!obj.categoryname && obj.categoryid && catMap[obj.categoryid]) {
                obj.categoryname = catMap[obj.categoryid];
                obj.category = obj.categoryname;
            }
            if (branchMap[obj.branchid]) {
                const b = branchMap[obj.branchid];
                if (!obj.branchname) obj.branchname = b.branchname;
                if (!obj.currencysymbol) obj.currencysymbol = b.currencysymbol || "";
                if (!obj.currencyposition) obj.currencyposition = b.currencyposition || "before";
                if (obj.decimal === undefined && b.decimal !== undefined) obj.decimal = b.decimal;
                if (!obj.thousandseparator) obj.thousandseparator = b.thousandseparator || ",";
                if (!obj.decimalseparator) obj.decimalseparator = b.decimalseparator || ".";
            }
            return obj;
        });

        if (category && category !== "all") {
            const catLower = category.toLowerCase().trim();
            rows = rows.filter(r => (r.categoryname || r.category || "").toLowerCase() === catLower);
        }

        const activeBranch = branchMap[branchId] || branches[0] || {};

        const totalValuation = rows.reduce((sum, r) => sum + (Number(r.purchasecost) || 0), 0);
        const inUseCount = rows.filter(r => r.status === "in_use").length;
        const maintenanceCount = rows.filter(r => r.status === "under_maintenance").length;
        const inTransitCount = rows.filter(r => r.status === "in_transit").length;
        const disposedCount = rows.filter(r => r.status === "disposed").length;

        const valuationByCurrency = {};
        rows.forEach(r => {
            const sym = r.originalcurrencysymbol || r.currencysymbol || activeBranch.currencysymbol || "";
            const key = sym || r.originalcurrency || r.currency || "default";
            if (!valuationByCurrency[key]) {
                valuationByCurrency[key] = {
                    total: 0,
                    currencysymbol: sym,
                    currencyposition: r.originalcurrencyposition || r.currencyposition || activeBranch.currencyposition || "before",
                    decimal: r.originaldecimal !== undefined ? r.originaldecimal : (r.decimal !== undefined ? r.decimal : (activeBranch.decimal !== undefined ? activeBranch.decimal : 2)),
                    thousandseparator: r.originalthousandseparator || r.thousandseparator || activeBranch.thousandseparator || ",",
                    decimalseparator: r.originaldecimalseparator || r.decimalseparator || activeBranch.decimalseparator || "."
                };
            }
            valuationByCurrency[key].total += Number(r.purchasecost) || 0;
        });

        const summary = {
            totalAssets: rows.length,
            totalValuation,
            valuationByCurrency: Object.values(valuationByCurrency),
            inUseCount,
            maintenanceCount,
            inTransitCount,
            disposedCount
        };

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
                if (sortBy === 'purchasedate' || sortBy === 'warrantyexpiry' || sortBy === 'createdAt') {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (status && status !== "all") || (category && category !== "all") || categoryId)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedRows.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                summary,
                rows: sliced,
                assets: sliced,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ summary, rows: pagedRows, assets: pagedRows, currencyDetails });
    } catch (err) {
        console.error("getAssetValuationReport error:", err);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getAssetValuationReport
};