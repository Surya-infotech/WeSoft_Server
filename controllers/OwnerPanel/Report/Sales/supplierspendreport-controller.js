const Purchase = require("../../../../models/Owner/Inventory/purchase-model");
const Supplier = require("../../../../models/Owner/Inventory/supplier-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getSupplierSpendReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PurchaseModel = ownerDbConnection.models.Purchase || ownerDbConnection.model("Purchase", Purchase, "inventorypurchases");
        const SupplierModel = ownerDbConnection.models.Supplier || ownerDbConnection.model("Supplier", Supplier, "suppliers");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch, "branches");
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting, "miscsettings");

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        const purchases = await PurchaseModel.find(matchQuery).lean();
        const suppliers = await SupplierModel.find({ status: true }, { supplierid: 1, suppliername: 1, phone: 1, email: 1 }).lean();

        let currencyDetails = {};
        if (purchases.length > 0) {
            const first = purchases[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || "$",
                currencyposition: first.currencyposition || "left",
                decimal: first.decimal ?? 2,
                thousandseparator: first.thousandseparator || ",",
                decimalseparator: first.decimalseparator || ".",
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
            if (branch) {
                currencyDetails = {
                    currencysymbol: branch?.currencysymbol || "$",
                    currencyposition: branch?.currencyposition || "left",
                    decimal: branch?.decimal ?? 2,
                    thousandseparator: branch?.thousandseparator || ",",
                    decimalseparator: branch?.decimalseparator || ".",
                };
            }
        }

        if (purchases.length === 0) {
            return res.status(200).json({
                currencyDetails,
                summary: {
                    totalSpend: 0,
                    totalOrders: 0,
                    activeSuppliersCount: 0,
                    topSupplier: null,
                    totalPaid: 0,
                    totalDue: 0,
                },
                suppliers: [],
            });
        }

        // Date filtering if fromDate or toDate specified
        let startMoment = null;
        let endMoment = null;
        if (fromDate) {
            startMoment = moment.tz(fromDate, timeZone).startOf("day");
        }
        if (toDate) {
            endMoment = moment.tz(toDate, timeZone).endOf("day");
        }

        const filteredPurchases = purchases.filter((p) => {
            if (!startMoment && !endMoment) return true;
            if (!p.purchasedate) return false;

            let pMoment;
            if (typeof p.purchasedate === "string" && p.purchasedate.includes("/")) {
                const parts = p.purchasedate.split("/");
                if (parts.length === 3) {
                    pMoment = moment.tz(`${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`, timeZone);
                }
            }
            if (!pMoment || !pMoment.isValid()) {
                pMoment = moment.tz(p.purchasedate, timeZone);
            }
            if (!pMoment.isValid()) return false;

            if (startMoment && pMoment.isBefore(startMoment)) return false;
            if (endMoment && pMoment.isAfter(endMoment)) return false;
            return true;
        });

        // Supplier Lookup
        const supplierLookup = {};
        suppliers.forEach((s) => {
            if (s.supplierid !== undefined && s.supplierid !== null) {
                supplierLookup[String(s.supplierid)] = s;
            }
            if (s._id) {
                supplierLookup[String(s._id)] = s;
            }
            if (s.suppliername) {
                supplierLookup[s.suppliername.toLowerCase().trim()] = s;
            }
        });

        let totalSpend = 0;
        let totalPaid = 0;
        let totalDue = 0;
        const supplierStatsMap = {};

        filteredPurchases.forEach((p) => {
            const total = Number(p.totalamount) || 0;
            const paid = Number(p.paidamount) || (p.paymentstatus === "Paid" ? total : 0);
            const due = Math.max(0, total - paid);
            const supId = String(p.supplierid ?? p.suppliername ?? "unknown");
            const supName = p.suppliername || "Unknown Supplier";

            const matchedSup = supplierLookup[String(p.supplierid)] ||
                (p.suppliername ? supplierLookup[p.suppliername.toLowerCase().trim()] : null);

            totalSpend += total;
            totalPaid += paid;
            totalDue += due;

            if (!supplierStatsMap[supId]) {
                supplierStatsMap[supId] = {
                    _id: matchedSup?._id || "",
                    supplierid: matchedSup?.supplierid ?? p.supplierid,
                    suppliername: matchedSup?.suppliername || supName,
                    orderCount: 0,
                    totalSpend: 0,
                    totalPaid: 0,
                    totalDue: 0,
                    lastOrderDate: p.purchasedate || "",
                    itemsPurchasedCount: 0,
                };
            }

            const s = supplierStatsMap[supId];
            if (!s._id && matchedSup?._id) s._id = matchedSup._id;
            s.orderCount += 1;
            s.totalSpend += total;
            s.totalPaid += paid;
            s.totalDue += due;
            s.itemsPurchasedCount += (p.items ? p.items.length : 0);

            if (p.purchasedate) {
                if (!s.lastOrderDate || p.purchasedate > s.lastOrderDate) {
                    s.lastOrderDate = p.purchasedate;
                }
            }
        });

        let suppliersList = Object.values(supplierStatsMap).map((s) => ({
            ...s,
            totalSpend: Number(s.totalSpend.toFixed(2)),
            totalPaid: Number(s.totalPaid.toFixed(2)),
            totalDue: Number(s.totalDue.toFixed(2)),
            spendShare: totalSpend > 0 ? Number(((s.totalSpend / totalSpend) * 100).toFixed(1)) : 0,
            averageOrderValue: s.orderCount > 0 ? Number((s.totalSpend / s.orderCount).toFixed(2)) : 0,
        })).sort((a, b) => b.totalSpend - a.totalSpend);

        const summaryObj = {
            totalSpend: Number(totalSpend.toFixed(2)),
            totalPaid: Number(totalPaid.toFixed(2)),
            totalDue: Number(totalDue.toFixed(2)),
            totalOrders: filteredPurchases.length,
            activeSuppliersCount: suppliersList.length,
            topSupplier: suppliersList[0] || null,
        };

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            suppliersList = suppliersList.filter(s =>
                (s.suppliername && s.suppliername.toLowerCase().includes(q)) ||
                (s.phone && s.phone.toLowerCase().includes(q)) ||
                (s.email && s.email.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            suppliersList.sort((a, b) => {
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
            const totalRecords = suppliersList.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = suppliersList.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                currencyDetails,
                summary: summaryObj,
                suppliers: paged,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            currencyDetails,
            summary: summaryObj,
            suppliers: suppliersList,
        });
    } catch (error) {
        console.error("Error generating Supplier Spend report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getSupplierSpendReport };