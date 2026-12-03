const mongoose = require("mongoose");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const PosStation = require("../../../models/Owner/Main/posstation-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

// In-memory store for live POS Customer Facing Display states
// Key: `${ownerId}_${branchId}_${stationId}`
const customerDisplayStore = new Map();

// Periodic cleanup of stale sessions older than 2 hours
setInterval(() => {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    for (const [key, val] of customerDisplayStore.entries()) {
        if (!val || val.updatedAt < twoHoursAgo) {
            customerDisplayStore.delete(key);
        }
    }
}, 30 * 60 * 1000);

/**
 * Resolves the admin database connection without requiring user session or login.
 */
const resolveAdminDb = async (req) => {
    if (req.db) return req.db;
    if (req.app?.locals?.mainDB) return req.app.locals.mainDB;
    return await mongoose.createConnection(process.env.ADMIN_DB_URL, {});
};

/**
 * Safely resolves a branch by MongoDB ObjectId _id or numeric branchid.
 */
const resolveBranchDoc = async (BranchModel, branchId) => {
    if (!branchId) return null;
    const strId = String(branchId).trim();
    if (/^[0-9a-fA-F]{24}$/.test(strId)) {
        const doc = await BranchModel.findOne({ _id: strId });
        if (doc) return doc;
    }
    if (!isNaN(strId) && !isNaN(parseFloat(strId))) {
        const doc = await BranchModel.findOne({ branchid: Number(strId) });
        if (doc) return doc;
    }
    return null;
};

/**
 * Safely resolves a POS station by MongoDB ObjectId _id or numeric posstationid.
 */
const resolvePosStationDoc = async (PosStationModel, stationId, branchIdNum) => {
    if (!stationId) return null;
    const strId = String(stationId).trim();
    if (/^[0-9a-fA-F]{24}$/.test(strId)) {
        const doc = await PosStationModel.findOne({ _id: strId });
        if (doc) return doc;
    }
    if (!isNaN(strId) && !isNaN(parseFloat(strId))) {
        const query = { posstationid: Number(strId) };
        if (branchIdNum) query.branchid = branchIdNum;
        const doc = await PosStationModel.findOne(query);
        if (doc) return doc;
    }
    return null;
};

/**
 * Public Customer Display - Fetch metadata, banners, branch branding and current live cart state.
 * GET /Owner/Home/PublicCustomerDisplay/:ownerId/:branchId/:stationId
 */
const public_get_customer_display = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;

        const adminDb = await resolveAdminDb(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database connection not available" });

        const owner = await Owner(adminDb).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", Branch);
        const branch = await resolveBranchDoc(BranchModel, branchId);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const branchIdNum = Number(branch.branchid);

        // Fetch Business Info for logo / branding fallback
        let business = null;
        if (branch.businessid) {
            const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
            business = await BusinessModel.findOne({ businessid: branch.businessid }).lean();
        }

        // Fetch POS Station
        const PosStationModel = ownerDbConnection.models.PosStation || ownerDbConnection.model("PosStation", PosStation);
        const station = await resolvePosStationDoc(PosStationModel, stationId, branchIdNum);

        // Retrieve live in-memory display state
        const storeKey = `${ownerId}_${branch.branchid || branchId}_${stationId}`;
        const liveState = customerDisplayStore.get(storeKey) || customerDisplayStore.get(`${ownerId}_${branch._id}_${stationId}`) || null;

        // Fetch Branch Order Types for textual name resolution
        let orderTypeDetails = [];
        try {
            const BranchSettingModel = ownerDbConnection.models.BranchSetting || ownerDbConnection.model("BranchSetting", BranchSetting);
            const branchSetting = await BranchSettingModel.findOne({
                branchid: branch.branchid,
                businessid: branch.businessid,
            }).lean();
            const rawOrderTypes = branchSetting?.ordertypes || branch.ordertypes || [];
            orderTypeDetails = rawOrderTypes
                .filter((ot) => ot.isEnabled === true)
                .map((ot) => ({
                    ordertypeid: ot.ordertypeid,
                    ordertypename: ot.ordertypename,
                }));
        } catch (otErr) {
            console.warn("Could not load branch ordertypes for customer display:", otErr.message);
        }

        return res.status(200).json({
            success: true,
            branch: {
                branchid: branch.branchid,
                branchname: branch.branchname,
                logo: branch.logo || business?.logo || "",
                address: branch.address || "",
                phonenumber: branch.phonenumber || branch.phone || "",
                currency: branch.currency || "USD",
                currencysymbol: branch.currencysymbol || "$",
                decimalseparator: branch.decimalseparator || ".",
                thousandseparator: branch.thousandseparator || ",",
                decimal: branch.decimal !== undefined ? branch.decimal : 2,
                currencyposition: branch.currencyposition || "left",
                status: branch.status,
                orderTypeDetails
            },
            station: station ? {
                posstationid: station.posstationid,
                posstationname: station.posstationname,
                stationcode: station.stationcode || "",
                status: station.status !== false
            } : {
                posstationname: "POS Station",
                stationcode: "",
                status: true
            },
            displayState: liveState && (Date.now() - liveState.updatedAt < 3600000) ? liveState : {
                state: "IDLE",
                cartLines: [],
                totals: {
                    subtotal: 0,
                    itemDiscount: 0,
                    overallDiscount: 0,
                    beforeTaxCharges: [],
                    taxBreakdown: [],
                    taxesTotal: 0,
                    afterTaxCharges: [],
                    serviceCharges: 0,
                    deliveryCharges: 0,
                    tip: 0,
                    roundoff: null,
                    roundedAmount: 0,
                    grandTotal: 0
                },
                paymentInfo: null,
                orderSuccess: null,
                updatedAt: Date.now()
            }
        });
    } catch (err) {
        console.error("public_get_customer_display error:", err);
        return res.status(500).json({ message: "Server error loading customer display", error: err.message });
    }
};

/**
 * Public Customer Display Sync - POS Terminal posts live cart / payment state
 * POST /Owner/Home/PublicSyncCustomerDisplay/:ownerId/:branchId/:stationId
 */
const public_sync_customer_display = async (req, res) => {
    try {
        const { ownerId, branchId, stationId } = req.params;
        const {
            state = "IDLE",
            orderType = "Quick",
            cartLines = [],
            totals = {},
            paymentInfo = null,
            orderSuccess = null
        } = req.body;

        const storeKey = `${ownerId}_${branchId}_${stationId}`;
        const payload = {
            state,
            orderType,
            cartLines,
            totals,
            paymentInfo,
            orderSuccess,
            updatedAt: Date.now()
        };

        customerDisplayStore.set(storeKey, payload);

        return res.status(200).json({
            success: true,
            timestamp: payload.updatedAt
        });
    } catch (err) {
        console.error("public_sync_customer_display error:", err);
        return res.status(500).json({ message: "Server error syncing customer display", error: err.message });
    }
};

module.exports = {
    public_get_customer_display,
    public_sync_customer_display
};