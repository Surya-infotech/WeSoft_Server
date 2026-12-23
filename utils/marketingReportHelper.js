"use strict";

const mongoose = require("mongoose");
const moment = require("moment-timezone");
const Owner = require("../models/UserType/owner-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const BusinessSchema = require("../models/Owner/Main/business-model");
const FiscalYearSchema = require("../models/Owner/System/Setting/fiscalyear-model");
const MiscSettingSchema = require("../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const { verifyManagerPermission } = require("./hrmsPermissionHelper");

const buildOwnerLookup = (ownerIdParam) => {
    const str = String(ownerIdParam || "").trim();
    const numericId = Number(str);
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(str)) {
        clauses.push({ _id: str });
    }
    if (str !== "" && Number.isFinite(numericId)) {
        clauses.push({ ownerid: numericId });
    }
    if (clauses.length === 0) return null;
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
};

const parseDateMoment = (value, timeZone) => {
    const clean = String(value || "").trim();
    if (!clean) return null;
    const formats = ["YYYY-MM-DD", "DD/MM/YYYY", "DD-MM-YYYY", moment.ISO_8601];
    const parsed = moment.tz(clean, formats, true, timeZone);
    if (parsed.isValid()) return parsed;
    const loose = moment.tz(clean, timeZone);
    return loose.isValid() ? loose : null;
};

const paginateArray = (arr, { page = 1, limit = 10, all = "false" }) => {
    const fetchAll = String(all).toLowerCase() === "true";
    if (fetchAll) {
        return {
            items: arr,
            totalRecords: arr.length,
            totalPages: 1,
            currentPage: 1,
            pageSize: arr.length,
            isPaginated: false,
        };
    }
    const safeLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 10));
    const totalRecords = arr.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / safeLimit));
    const currentPage = Math.max(1, Math.min(totalPages, parseInt(page, 10) || 1));
    return {
        items: arr.slice((currentPage - 1) * safeLimit, currentPage * safeLimit),
        totalRecords,
        totalPages,
        currentPage,
        pageSize: safeLimit,
        isPaginated: true,
    };
};

const sortRecords = (list, sortBy, order, numericFields) => {
    const isAsc = String(order || "desc").toLowerCase() === "asc";
    return [...list].sort((a, b) => {
        if (sortBy === "createdAt" || sortBy === "createdAtFormatted" || sortBy === "rawDate") {
            return isAsc ? (a.rawDate || 0) - (b.rawDate || 0) : (b.rawDate || 0) - (a.rawDate || 0);
        }
        if (sortBy === "lastActivityAt" || sortBy === "lastActivityFormatted" || sortBy === "lastActivityRaw") {
            return isAsc ? (a.lastActivityRaw || 0) - (b.lastActivityRaw || 0) : (b.lastActivityRaw || 0) - (a.lastActivityRaw || 0);
        }
        if (numericFields.has(sortBy)) {
            return isAsc ? (Number(a[sortBy]) || 0) - (Number(b[sortBy]) || 0) : (Number(b[sortBy]) || 0) - (Number(a[sortBy]) || 0);
        }
        return isAsc
            ? String(a[sortBy] || "").localeCompare(String(b[sortBy] || ""))
            : String(b[sortBy] || "").localeCompare(String(a[sortBy] || ""));
    });
};

/**
 * Shared loader for Gift Card & Cashback report context (owner, module, permission, branch, fiscal year, currency).
 */
const resolveMarketingReportContext = async (req, res, { moduleKey, lockedMessage, permissionKeys }) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) {
        res.status(500).json({ message: "Admin database connection unavailable" });
        return null;
    }

    const ownerQuery = buildOwnerLookup(ownerId);
    if (!ownerQuery) {
        res.status(400).json({ message: "Invalid owner ID" });
        return null;
    }

    const owner = await Owner(adminDb).findOne(ownerQuery).lean();
    if (!owner) {
        res.status(404).json({ message: "Owner not found" });
        return null;
    }
    if (!owner.dbName) {
        res.status(400).json({ message: "Database not found for this owner" });
        return null;
    }

    const fiscalYearNum = parseInt(selectedFiscalYear, 10);
    const branchIdNum = parseInt(selectedBranch, 10);
    if (
        Number.isNaN(fiscalYearNum) ||
        Number.isNaN(branchIdNum) ||
        fiscalYearNum <= 0 ||
        branchIdNum <= 0
    ) {
        res.status(400).json({ message: "Invalid fiscal year or branch" });
        return null;
    }

    const moduleEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, moduleKey);
    if (!moduleEnabled) {
        res.status(403).json({
            success: false,
            code: "MODULE_LOCKED",
            module: moduleKey,
            message: lockedMessage,
        });
        return null;
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const permErr = await verifyManagerPermission(req, ownerDbConnection, permissionKeys);
    if (permErr) {
        res.status(permErr.errorStatus).json({ message: permErr.errorMessage });
        return null;
    }

    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
    const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", BusinessSchema);
    const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYearSchema);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    const [generalSettings, branchDoc, fallbackBranchDoc, allBranches, businesses, fiscalYearDoc] =
        await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ ownerid: owner.ownerid, branchid: branchIdNum }).lean(),
            BranchModel.findOne({ branchid: branchIdNum }).lean(),
            BranchModel.find({ ownerid: owner.ownerid }).select("branchid businessid branchname currency").lean(),
            BusinessModel.find({ ownerid: owner.ownerid }).select("businessid businessname").lean(),
            FiscalYearModel.findOne({ ownerid: owner.ownerid, fiscalyearid: fiscalYearNum }).lean(),
        ]);

    const branch = branchDoc || fallbackBranchDoc;
    if (!branch) {
        res.status(404).json({ message: "Branch not found" });
        return null;
    }

    const rawTz = String(generalSettings?.timeZone || "UTC").trim();
    const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";
    const dateFormat = generalSettings?.dateFormat || "DD/MM/YYYY";
    const timeFormat = generalSettings?.timeFormat || "hh:mm A";

    const fyStartMoment = parseDateMoment(fiscalYearDoc?.startdate, timeZone);
    const fyEndMoment = parseDateMoment(fiscalYearDoc?.enddate, timeZone);
    const fyStartIso = fyStartMoment ? fyStartMoment.startOf("day").toISOString() : null;
    const fyEndIso = fyEndMoment ? fyEndMoment.endOf("day").toISOString() : null;

    const reqStartMoment = parseDateMoment(fromDate, timeZone);
    const reqEndMoment = parseDateMoment(toDate, timeZone);
    const reqStartIso = reqStartMoment ? reqStartMoment.startOf("day").toISOString() : null;
    const reqEndIso = reqEndMoment ? reqEndMoment.endOf("day").toISOString() : null;

    let gteIso = fyStartIso;
    if (reqStartIso && (!gteIso || reqStartIso > gteIso)) gteIso = reqStartIso;
    let lteIso = fyEndIso;
    if (reqEndIso && (!lteIso || reqEndIso < lteIso)) lteIso = reqEndIso;

    const targetBusinessId = branch.businessid != null ? Number(branch.businessid) : null;
    const branchMap = new Map(allBranches.map((b) => [Number(b.branchid), b.branchname || `Branch #${b.branchid}`]));
    const bizMap = new Map(businesses.map((b) => [Number(b.businessid), b.businessname || ""]));

    const createdAtWindow = gteIso || lteIso
        ? { createdAt: { ...(gteIso ? { $gte: gteIso } : {}), ...(lteIso ? { $lte: lteIso } : {}) } }
        : {};

    const bizScopedFilter = {
        ownerid: owner.ownerid,
        ...(targetBusinessId != null ? { businessid: targetBusinessId } : {}),
    };

    const formatLedgerTs = (iso) => (iso ? moment.tz(iso, timeZone).format(`${dateFormat} ${timeFormat}`) : "-");

    return {
        owner,
        ownerDbConnection,
        fiscalYearNum,
        branchIdNum,
        branch,
        targetBusinessId,
        allBranches,
        branchMap,
        bizMap,
        createdAtWindow,
        bizScopedFilter,
        formatLedgerTs,
        currencyDetails: {
            currency: branch.currency || "USD",
            currencysymbol: branch.currencysymbol || "$",
            currencyposition: branch.currencyposition || "left",
            decimal: branch.decimal ?? 2,
            thousandseparator: branch.thousandseparator || ",",
            decimalseparator: branch.decimalseparator || ".",
        },
    };
};

module.exports = {
    paginateArray,
    sortRecords,
    resolveMarketingReportContext,
};
