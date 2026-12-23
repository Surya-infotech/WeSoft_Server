"use strict";

const moment = require("moment-timezone");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const {
    getGiftCardModels,
    buildBranchCurrencyLookup,
    resolveGiftCardCurrencyMeta,
} = require("../../../utils/giftCardHelpers");
const {
    normalizePhoneDigits,
} = require("../../../utils/cashbackHelpers");
const {
    resolveAuthenticatedCustomer,
    handleGetGiftCardConfig,
    handleCreateGiftCardPaymentSession,
    handleVerifyGiftCardPayment,
    handleCheckGiftCardBalance,
    enrichPublicGiftCardsWithQr,
} = require("../../Customer/GiftCards/customer-giftcard-controller");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const resolveWebsiteGiftCardContext = async (req, { businessIdParam = null, branchIdParam = null } = {}) => {
    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const subdomain = String(req.headers["x-subdomain"] || req.query.subdomain || "").trim().toLowerCase();
    let business = null;

    if (subdomain) {
        business = await Business_Admin(adminDb).findOne({ subdomain }).lean();
    } else if (businessIdParam != null && Number.isFinite(Number(businessIdParam))) {
        business = await Business_Admin(adminDb).findOne({ businessid: Number(businessIdParam) }).lean();
    } else if (businessIdParam && isValidObjectIdString(businessIdParam)) {
        business = await Business_Admin(adminDb).findOne({ _id: String(businessIdParam).trim() }).lean();
    }

    if (!business) {
        return { errorStatus: 404, errorMessage: "Business not found for this website." };
    }

    const owner = await Owner(adminDb).findOne({ ownerid: business.ownerid }).lean();
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner database not found." };
    }

    const [giftCardsEnabled, cashbackEnabled] = await Promise.all([
        isOwnerModuleEnabled(adminDb, owner.ownerid, "giftcards"),
        isOwnerModuleEnabled(adminDb, owner.ownerid, "cashback"),
    ]);

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    let branchDoc = null;
    if (branchIdParam != null && String(branchIdParam).trim() !== "" && String(branchIdParam) !== "0") {
        if (isValidObjectIdString(branchIdParam)) {
            branchDoc = await BranchModel.findOne({ _id: String(branchIdParam).trim(), businessid: business.businessid }).lean();
            if (!branchDoc) {
                const adminBranch = await Branch_Admin(adminDb).findOne({ _id: String(branchIdParam).trim() }).lean();
                if (adminBranch?.branchid != null) {
                    branchDoc = await BranchModel.findOne({ branchid: Number(adminBranch.branchid), businessid: business.businessid }).lean();
                }
            }
        } else if (Number.isFinite(Number(branchIdParam))) {
            branchDoc = await BranchModel.findOne({ branchid: Number(branchIdParam), businessid: business.businessid }).lean();
        }
    }
    if (!branchDoc) {
        branchDoc = await BranchModel.findOne({ ownerid: owner.ownerid, businessid: business.businessid, status: true })
            .sort({ branchid: 1 })
            .lean();
    }

    const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";

    return {
        adminDb,
        owner,
        business,
        ownerDbConnection,
        giftCardsEnabled,
        cashbackEnabled,
        branchDoc,
        branchId: branchDoc?.branchid != null ? Number(branchDoc.branchid) : null,
        timeZone,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "hh:mm A",
        currencyDetails: {
            currency: branchDoc?.currency || "USD",
            currencysymbol: branchDoc?.currencysymbol || "$",
            currencyposition: branchDoc?.currencyposition || "left",
            decimal: branchDoc?.decimal ?? 2,
            thousandseparator: branchDoc?.thousandseparator || ",",
            decimalseparator: branchDoc?.decimalseparator || ".",
        },
    };
};

const get_gift_card_config = (req, res) =>
    handleGetGiftCardConfig(req, res, resolveWebsiteGiftCardContext);

const create_gift_card_payment_session = (req, res) =>
    handleCreateGiftCardPaymentSession(req, res, resolveWebsiteGiftCardContext, "website");

const verify_gift_card_payment = (req, res) =>
    handleVerifyGiftCardPayment(req, res, resolveWebsiteGiftCardContext);

const check_gift_card_balance = (req, res) =>
    handleCheckGiftCardBalance(req, res, resolveWebsiteGiftCardContext);

/**
 * GET /Website/GiftCards/MyGiftCards
 */
const get_my_gift_cards = async (req, res) => {
    try {
        const ctx = await resolveWebsiteGiftCardContext(req, {
            businessIdParam: req.query?.businessId ?? req.params?.businessId ?? null,
            branchIdParam: req.query?.branchId ?? req.params?.branchId ?? null,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const resolved = await resolveAuthenticatedCustomer(req);
        if (resolved.authError) return res.status(401).json({ message: "Unauthorized customer session." });
        const customer = resolved.customer;
        if (!customer) return res.status(401).json({ message: "Customer authentication is required." });

        const { owner, ownerDbConnection, business, giftCardsEnabled, currencyDetails } = ctx;
        const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
        const { GiftCardModel } = getGiftCardModels(ownerDbConnection);
        const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
        const digits = normalizePhoneDigits(customer.phone || "");
        const programActive = await isGiftCardProgramActive(
            ownerDbConnection,
            business.businessid,
            Boolean(giftCardsEnabled)
        );

        let giftCards = [];
        if (programActive) {
            const gcClauses = [
                { claimedByCustomerId: Number(customer.customerid) },
                { purchaserCustomerId: Number(customer.customerid) },
            ];
            if (customer.email) gcClauses.push({ purchaserEmail: customer.email });
            if (digits.length >= 6) {
                const tail = digits.slice(-10);
                gcClauses.push({ purchaserPhone: { $regex: `${tail}$` } });
            }
            const [rawCards, bizBranches] = await Promise.all([
                GiftCardModel.find({
                    businessid: Number(business.businessid),
                    status: { $ne: "pending_payment" },
                    $or: gcClauses,
                })
                    .select("-cardCodeHash -pinHash")
                    .sort({ createdAt: -1 })
                    .lean(),
                BranchModel.find({
                    ownerid: owner.ownerid,
                    businessid: business.businessid,
                })
                    .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                    .lean(),
            ]);
            const branchLookup = buildBranchCurrencyLookup(bizBranches);
            giftCards = await enrichPublicGiftCardsWithQr(rawCards, (c) =>
                resolveGiftCardCurrencyMeta(c, branchLookup, currencyDetails)
            );
        }

        return res.status(200).json({
            giftCardsEnabled: Boolean(programActive),
            giftCards,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in website get_my_gift_cards:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    resolveWebsiteGiftCardContext,
    get_gift_card_config,
    create_gift_card_payment_session,
    verify_gift_card_payment,
    check_gift_card_balance,
    get_my_gift_cards,
};
