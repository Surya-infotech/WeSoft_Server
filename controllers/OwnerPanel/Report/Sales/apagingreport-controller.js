const Purchase = require("../../../../models/Owner/Inventory/purchase-model");
const Supplier = require("../../../../models/Owner/Inventory/supplier-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getAPAgingReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;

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

        const supplierOptions = suppliers.map((s) => ({
            _id: s._id,
            supplierid: s.supplierid,
            suppliername: s.suppliername,
        }));

        if (purchases.length === 0) {
            return res.status(200).json({
                currencyDetails,
                summary: {
                    totalOutstanding: 0,
                    current: 0,
                    overdue30: 0,
                    overdue60: 0,
                    overdue90: 0,
                    totalInvoicesCount: 0,
                    overdueInvoicesCount: 0,
                },
                suppliersList: [],
                suppliers: supplierOptions,
            });
        }

        const today = moment.tz(timeZone).startOf("day");

        const summary = {
            totalOutstanding: 0,
            current: 0,
            overdue30: 0,
            overdue60: 0,
            overdue90: 0,
            totalInvoicesCount: 0,
            overdueInvoicesCount: 0,
            suppliersMap: {},
        };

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

        purchases.forEach((p) => {
            const total = Number(p.totalamount) || 0;
            const paid = Number(p.paidamount) || (p.paymentstatus === "Paid" ? total : 0);
            const due = Math.max(0, total - paid);

            if (due <= 0.001 || p.paymentstatus === "Paid") return;

            let pDate;
            if (p.purchasedate && typeof p.purchasedate === "string" && p.purchasedate.includes("/")) {
                const parts = p.purchasedate.split("/");
                if (parts.length === 3) {
                    pDate = moment.tz(`${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`, timeZone).startOf("day");
                }
            }
            if (!pDate || !pDate.isValid()) {
                pDate = moment.tz(p.purchasedate, timeZone).startOf("day");
            }
            const elapsedDays = pDate.isValid() ? Math.max(0, today.diff(pDate, "days")) : 0;

            const supId = String(p.supplierid ?? p.suppliername ?? "unknown");
            const supplierName = p.suppliername || "Unknown Supplier";

            const matchedSup = supplierLookup[String(p.supplierid)] ||
                (p.suppliername ? supplierLookup[p.suppliername.toLowerCase().trim()] : null);

            summary.totalOutstanding += due;
            summary.totalInvoicesCount += 1;

            const isOverdue = elapsedDays > 30;
            if (isOverdue) summary.overdueInvoicesCount += 1;

            if (!summary.suppliersMap[supId]) {
                summary.suppliersMap[supId] = {
                    _id: matchedSup?._id || "",
                    supplierid: matchedSup?.supplierid ?? p.supplierid,
                    suppliername: matchedSup?.suppliername || supplierName,
                    contact: p.supplierphone || p.phone || p.email || matchedSup?.phone || "—",
                    email: p.supplieremail || p.email || matchedSup?.email || "",
                    current: 0,
                    overdue30: 0,
                    overdue60: 0,
                    overdue90: 0,
                    totalDue: 0,
                    invoiceCount: 0,
                    oldestBillDays: 0,
                };
            }

            const sup = summary.suppliersMap[supId];
            if (!sup._id && matchedSup?._id) sup._id = matchedSup._id;
            sup.totalDue += due;
            sup.invoiceCount += 1;
            if (elapsedDays > sup.oldestBillDays) sup.oldestBillDays = elapsedDays;

            if (elapsedDays <= 30) {
                summary.current += due;
                sup.current += due;
            } else if (elapsedDays <= 60) {
                summary.overdue30 += due;
                sup.overdue30 += due;
            } else if (elapsedDays <= 90) {
                summary.overdue60 += due;
                sup.overdue60 += due;
            } else {
                summary.overdue90 += due;
                sup.overdue90 += due;
            }
        });

        let suppliersList = Object.values(summary.suppliersMap)
            .sort((a, b) => b.totalDue - a.totalDue)
            .map((s) => ({
                ...s,
                current: Number(s.current.toFixed(2)),
                overdue30: Number(s.overdue30.toFixed(2)),
                overdue60: Number(s.overdue60.toFixed(2)),
                overdue90: Number(s.overdue90.toFixed(2)),
                totalDue: Number(s.totalDue.toFixed(2)),
            }));

        const summaryObj = {
            totalOutstanding: Number(summary.totalOutstanding.toFixed(2)),
            current: Number(summary.current.toFixed(2)),
            overdue30: Number(summary.overdue30.toFixed(2)),
            overdue60: Number(summary.overdue60.toFixed(2)),
            overdue90: Number(summary.overdue90.toFixed(2)),
            totalInvoicesCount: summary.totalInvoicesCount,
            overdueInvoicesCount: summary.overdueInvoicesCount,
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
                suppliersList: paged,
                suppliers: supplierOptions,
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
            suppliersList,
            suppliers: supplierOptions,
        });
    } catch (error) {
        console.error("Error generating Accounts Payable Aging report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getAPAgingReport };