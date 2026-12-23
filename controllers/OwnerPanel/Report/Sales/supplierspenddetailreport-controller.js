const Purchase = require("../../../../models/Owner/Inventory/purchase-model");
const Supplier = require("../../../../models/Owner/Inventory/supplier-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getSupplierSpendDetailReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const supplierId = req.params.supplierId || req.query.supplierId;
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

        // Find supplier from suppliers collection
        const allSuppliers = await SupplierModel.find({}).lean();
        let matchedSupplier = null;
        if (supplierId) {
            const decSupplierId = decodeURIComponent(String(supplierId)).trim();
            matchedSupplier = allSuppliers.find(s =>
                String(s._id) === decSupplierId ||
                String(s.supplierid) === decSupplierId ||
                (s.suppliername && s.suppliername.toLowerCase().trim() === decSupplierId.toLowerCase())
            );
        }

        const purchases = await PurchaseModel.find({ fiscalyearid: parseInt(selectedFiscalYear), branchid: parseInt(selectedBranch) }).sort({ purchasedate: -1, updatedAt: -1 }).lean();

        // Filter purchases for this specific supplier
        const decSupplierId = supplierId ? decodeURIComponent(String(supplierId)).trim() : "";
        const supplierPurchases = purchases.filter(p => {
            if (matchedSupplier) {
                if (matchedSupplier._id && String(p.supplierid) === String(matchedSupplier._id)) return true;
                if (matchedSupplier.supplierid !== undefined && matchedSupplier.supplierid !== null && String(p.supplierid) === String(matchedSupplier.supplierid)) return true;
                if (matchedSupplier.suppliername && p.suppliername && p.suppliername.toLowerCase().trim() === matchedSupplier.suppliername.toLowerCase().trim()) return true;
            }
            if (decSupplierId) {
                if (String(p.supplierid) === decSupplierId) return true;
                if (p.suppliername && p.suppliername.toLowerCase().trim() === decSupplierId.toLowerCase()) return true;
            }
            return false;
        });

        // Date filtering if fromDate or toDate specified
        let startMoment = null;
        let endMoment = null;
        if (fromDate) {
            startMoment = moment.tz(fromDate, timeZone).startOf("day");
        }
        if (toDate) {
            endMoment = moment.tz(toDate, timeZone).endOf("day");
        }

        const filteredPurchases = supplierPurchases.filter((p) => {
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

        // Currency details
        let currencyDetails = {};
        if (filteredPurchases.length > 0) {
            const first = filteredPurchases[0];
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

        // Summary calculations
        let totalSpend = 0;
        let totalPaid = 0;
        let totalDue = 0;

        filteredPurchases.forEach((p) => {
            const total = Number(p.totalamount) || 0;
            const paid = Number(p.paidamount) || (p.paymentstatus === "Paid" ? total : 0);
            const due = Math.max(0, total - paid);

            totalSpend += total;
            totalPaid += paid;
            totalDue += due;
        });

        const supplierName = matchedSupplier?.suppliername || (filteredPurchases[0]?.suppliername) || "Supplier Details";
        const supplierInfo = {
            _id: matchedSupplier?._id || "",
            supplierid: matchedSupplier?.supplierid ?? filteredPurchases[0]?.supplierid ?? "",
            suppliername: supplierName,
            phone: matchedSupplier?.phone || filteredPurchases[0]?.supplierphone || "—",
            email: matchedSupplier?.email || filteredPurchases[0]?.supplieremail || "—",
            address: matchedSupplier?.address || filteredPurchases[0]?.supplieraddress || "—",
        };

        let resultPurchases = filteredPurchases;
        let totalRecords = filteredPurchases.length;
        let totalPages = 1;
        let page = 1;
        let pageSize = filteredPurchases.length;

        if (req.query.all !== "true" && (req.query.page !== undefined || req.query.limit !== undefined || req.query.search || req.query.sortBy)) {
            page = Math.max(1, parseInt(req.query.page, 10) || 1);
            pageSize = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 10));
            if (req.query.search) {
                const s = String(req.query.search).toLowerCase();
                resultPurchases = resultPurchases.filter(p => (p.invoiceno || "").toLowerCase().includes(s) || (p.paymentstatus || "").toLowerCase().includes(s));
            }
            if (req.query.sortBy) {
                const col = req.query.sortBy;
                const dir = req.query.order === "desc" ? -1 : 1;
                resultPurchases.sort((a, b) => {
                    let valA = a[col] ?? "";
                    let valB = b[col] ?? "";
                    if (typeof valA === "string") valA = valA.toLowerCase();
                    if (typeof valB === "string") valB = valB.toLowerCase();
                    if (valA < valB) return -1 * dir;
                    if (valA > valB) return 1 * dir;
                    return 0;
                });
            }
            totalRecords = resultPurchases.length;
            totalPages = Math.ceil(totalRecords / pageSize) || 1;
            resultPurchases = resultPurchases.slice((page - 1) * pageSize, page * pageSize);
        }

        return res.status(200).json({
            currencyDetails,
            supplierInfo,
            summary: {
                totalSpend: Number(totalSpend.toFixed(2)),
                totalPaid: Number(totalPaid.toFixed(2)),
                totalDue: Number(totalDue.toFixed(2)),
                orderCount: filteredPurchases.length,
            },
            purchases: resultPurchases,
            data: resultPurchases,
            totalRecords,
            totalPages,
            currentPage: page,
            pageSize,
        });
    } catch (error) {
        console.error("Error generating Supplier Spend Detail report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getSupplierSpendDetailReport };