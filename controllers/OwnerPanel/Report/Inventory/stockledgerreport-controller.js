const StockLedger = require("../../../../models/Owner/Inventory/stockledger-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { paginateQuery } = require("../../../../utils/paginationHelper");
const moment = require("moment-timezone");

// Stock Ledger Report
const getStockLedgerReport = async (req, res) => {
    try {
        const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchId = selectedBranch || req.query.branchId;
        const fiscalYearId = selectedFiscalYear || req.query.fiscalyearid || req.query.selectedFiscalYear;
        const { itemId, type, fromDate, toDate } = req.query;

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const StockLedgerModel = ownerDbConnection.models.StockLedger || ownerDbConnection.model("StockLedger", StockLedger, "stockledgers");
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        let miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        if (!miscSetting) {
            miscSetting = await MiscSettingModel.findOne();
        }

        const dateFormat = miscSetting?.dateFormat || miscSetting?.dateformat || "DD/MM/YYYY";
        const timeFormat = miscSetting?.timeFormat || miscSetting?.timeformat || "hh:mm A";
        const timeZone = miscSetting?.timeZone || miscSetting?.timezone || "Asia/Kolkata";

        const query = {
            ownerid: owner.ownerid,
            branchid: Number(branchId),
            fiscalyearid: Number(fiscalYearId)
        };
        if (itemId) {
            query.ingredientid = Number(itemId);
        }
        if (type && type !== "all") {
            query.transactiontype = type;
        }
        if (fromDate || toDate) {
            query.createdat = {};
            if (fromDate) {
                query.createdat.$gte = moment.tz(fromDate, timeZone).startOf("day").toISOString();
            }
            if (toDate) {
                query.createdat.$lte = moment.tz(toDate, timeZone).endOf("day").toISOString();
            }
        }

        const branches = await BranchModel.find({ ownerid: owner.ownerid });
        const branchMap = {};
        branches.forEach(b => {
            branchMap[b.branchid] = b.branchname;
        });

        const transformFn = (l) => {
            const obj = typeof l.toObject === "function" ? l.toObject() : { ...l };
            obj.branchname = branchMap[obj.branchid] || `Branch ${obj.branchid}`;

            let formattedDate = "-";
            if (obj.createdat) {
                try {
                    const parsed = moment(obj.createdat);
                    if (parsed.isValid()) {
                        formattedDate = parsed.tz(timeZone).format(`${dateFormat} ${timeFormat}`);
                    } else {
                        formattedDate = moment.utc(obj.createdat).tz(timeZone).format(`${dateFormat} ${timeFormat}`);
                    }
                } catch {
                    formattedDate = String(obj.createdat).replace("T", " ").slice(0, 19);
                }
            }
            obj.dateFormatted = formattedDate;
            obj.createdatFormatted = formattedDate;

            if (obj.referenceno) {
                let ref = String(obj.referenceno).trim();
                const stripped = ref.replace(/^Adjustment\s*:\s*/i, "").trim();
                const upper = stripped.toUpperCase();
                if (upper === "COUNT_CORRECTION_SUB") {
                    ref = "Count Correction (-)";
                } else if (upper === "COUNT_CORRECTION_ADD") {
                    ref = "Count Correction (+)";
                } else if (upper === "WASTAGE") {
                    ref = "Wastage (-)";
                } else if (upper === "EXPIRED") {
                    ref = "Expired (-)";
                } else if (upper === "DAMAGE" || upper === "DAMAGED") {
                    ref = "Damaged (-)";
                } else if (upper === "COUNT_CORRECTION") {
                    ref = "Count Correction";
                } else {
                    ref = ref.replace(/^Transfer\s*:?\s*/i, "").trim();
                }
                obj.referenceno = ref || "-";
            }
            return obj;
        };

        const result = await paginateQuery(StockLedgerModel, req.query, {
            baseFilter: query,
            searchFields: ["ingredientname", "referenceno", "reason"],
            defaultSort: { createdat: -1 },
            transform: transformFn
        });

        if (!result.isPaginated) {
            return res.status(200).json(result.data);
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching stock ledger report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getStockLedgerReport
};