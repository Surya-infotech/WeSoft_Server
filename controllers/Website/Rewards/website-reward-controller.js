"use strict";

const moment = require("moment-timezone");
const jwt = require("jsonwebtoken");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Customer = require("../../../models/UserType/customer-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { validateAndComputeRewardRedemption } = require("../../../utils/rewardValidator");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    roundMoney,
    getRewardModels,
    getOrCreateRewardAccount,
    hasMultipleBranchCurrencies,
    resolveRewardProgramForScope,
} = require("../../../utils/rewardHelpers");
const { extractCustomerTokenFromRequest } = require("../../../utils/cookieConfig");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const resolveAuthenticatedWebsiteCustomer = async (req, rawCustomerId = null) => {
    let tokenCustomerObjectId = null;
    const rawToken = extractCustomerTokenFromRequest(req);
    if (rawToken && process.env.JWT_KEY) {
        try {
            const decoded = jwt.verify(rawToken, process.env.JWT_KEY);
            tokenCustomerObjectId = decoded?.customerId ? String(decoded.customerId) : null;
        } catch {
            return { authError: true, customer: null };
        }
    }

    if (!tokenCustomerObjectId) {
        return { authError: false, customer: null };
    }

    const effectiveParam = rawCustomerId || tokenCustomerObjectId;
    if (!effectiveParam) return { authError: false, customer: null };

    await connectCustomerDB();
    const customerDb = getCustomerDBConnection();
    if (!customerDb) return { authError: false, customer: null };
    const CustomerModel = Customer(customerDb);
    const trimmed = String(effectiveParam).trim();
    const query = isValidObjectIdString(trimmed)
        ? { _id: trimmed }
        : Number.isFinite(Number(trimmed))
            ? { customerid: Number(trimmed) }
            : null;
    if (!query) return { authError: false, customer: null };
    const found = await CustomerModel.findOne(query).lean();
    if (!found) return { authError: false, customer: null };
    if (tokenCustomerObjectId && String(found._id) !== tokenCustomerObjectId) {
        return { authError: true, customer: null };
    }
    return { authError: false, customer: found };
};

const resolveWebsiteRewardContext = async (req, branchIdParam = null) => {
    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const subdomain = String(req.headers["x-subdomain"] || req.query.subdomain || "").trim().toLowerCase();
    let business = null;

    if (subdomain) {
        business = await Business_Admin(adminDb).findOne({ subdomain }).lean();
    } else if (req.query.businessId != null && Number.isFinite(Number(req.query.businessId))) {
        business = await Business_Admin(adminDb).findOne({ businessid: Number(req.query.businessId) }).lean();
    }

    if (!business) {
        return { errorStatus: 404, errorMessage: "Business not found for this website." };
    }

    const owner = await Owner(adminDb).findOne({ ownerid: business.ownerid }).lean();
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner database not found." };
    }

    const enabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "rewards");
    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", BranchSchema);
    const MiscSettingModel =
        ownerDbConnection.models.MiscSetting ||
        ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    let branchDoc = null;
    if (branchIdParam != null && String(branchIdParam).trim() !== "") {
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
        enabled,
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

const resolveWalletForCustomer = async ({ ownerDbConnection, businessId, customer = null, phone = "" }) => {
    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const digits = normalizePhoneDigits(phone || customer?.phone || "");
    if (digits.length >= 6) {
        const byDigits = await CustomerRewardAccountModel.findOne({
            businessid: Number(businessId),
            customerphone: digits,
        }).lean();
        if (byDigits) return byDigits;

        const phoneQ = buildPhoneLookupQuery(digits, "customerphone");
        if (phoneQ) {
            const byRegex = await CustomerRewardAccountModel.findOne({
                businessid: Number(businessId),
                ...phoneQ,
            }).lean();
            if (byRegex) return byRegex;
        }
    }
    if (customer?.customerid != null && Number.isFinite(Number(customer.customerid))) {
        return await CustomerRewardAccountModel.findOne({
            businessid: Number(businessId),
            customerid: Number(customer.customerid),
        }).lean();
    }
    return null;
};

/**
 * GET /Website/Rewards/GetProgramAndBalance
 */
const get_program_and_balance = async (req, res) => {
    try {
        const branchId = req.query.branchId ?? req.query.branchid ?? null;
        const customerIdParam = req.query.customerId ?? req.query.customerid ?? req.user?._id ?? req.user?.customerid ?? null;

        const ctx = await resolveWebsiteRewardContext(req, branchId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        if (!ctx.enabled) {
            return res.status(200).json({
                enabled: false,
                eligible: false,
                availablePoints: 0,
                program: null,
                account: null,
                currencyDetails: ctx.currencyDetails,
            });
        }

        const scopeRes = await resolveRewardProgramForScope({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.branchId,
        });

        const resolvedCust = await resolveAuthenticatedWebsiteCustomer(req, customerIdParam);
        if (resolvedCust.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolvedCust.customer;
        let account = customer
            ? await resolveWalletForCustomer({
                ownerDbConnection: ctx.ownerDbConnection,
                businessId: ctx.business.businessid,
                customer,
            })
            : null;

        if (!account && customer && scopeRes.eligible && Number(scopeRes.program?.signupBonusPoints || 0) > 0) {
            account = await getOrCreateRewardAccount({
                ownerDbConnection: ctx.ownerDbConnection,
                ownerId: ctx.owner.ownerid,
                businessId: ctx.business.businessid,
                branchId: ctx.branchId,
                customerid: customer.customerid ?? null,
                customername: `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim(),
                customerphone: customer.phone || "",
                customeremail: customer.email || "",
            });
        }

        const availablePoints = Math.max(0, Math.round(Number(account?.availablePoints || 0)));
        const program = scopeRes.program;

        const BranchModel =
            ctx.ownerDbConnection.models.Branches ||
            ctx.ownerDbConnection.models.Branch ||
            ctx.ownerDbConnection.model("Branches", BranchSchema);
        const bizBranches = await BranchModel.find({
            ownerid: ctx.owner.ownerid,
            businessid: Number(ctx.business.businessid),
            status: true,
        })
            .select("branchid currency")
            .lean();
        const hasMultipleCurrencies = hasMultipleBranchCurrencies(bizBranches);

        return res.status(200).json({
            enabled: true,
            eligible: Boolean(scopeRes.eligible && program),
            reason: scopeRes.reason || "",
            selectedBranchId: ctx.branchId,
            hasMultipleCurrencies,
            availablePoints,
            account: account || null,
            program: program
                ? {
                    programId: program.programId,
                    pointsPerCurrencyUnit: program.pointsPerCurrencyUnit,
                    currencyUnitAmount: program.currencyUnitAmount,
                    earnBasis: program.earnBasis,
                    earnRounding: program.earnRounding,
                    minOrderAmountToEarn: program.minOrderAmountToEarn,
                    signupBonusPoints: program.signupBonusPoints,
                    firstOrderBonusPoints: program.firstOrderBonusPoints,
                    birthdayBonusPoints: program.birthdayBonusPoints,
                    visitMilestoneEveryNOrders: program.visitMilestoneEveryNOrders,
                    visitMilestoneBonusPoints: program.visitMilestoneBonusPoints,
                    pointsPerDiscountUnit: program.pointsPerDiscountUnit,
                    discountValuePerUnit: program.discountValuePerUnit,
                    minPointsToRedeem: program.minPointsToRedeem,
                    maxPointsPerOrder: program.maxPointsPerOrder,
                    maxDiscountPercentOfSubtotal: program.maxDiscountPercentOfSubtotal,
                    allowStackWithCoupon: Boolean(program.allowStackWithCoupon),
                    allowStackWithMembership: Boolean(program.allowStackWithMembership),
                    expiryEnabled: Boolean(program.expiryEnabled),
                    expiryMode: program.expiryMode,
                    expiryDaysFromEarnOrActivity: program.expiryDaysFromEarnOrActivity,
                }
                : null,
            currencyDetails: ctx.currencyDetails,
            business: {
                businessid: ctx.business.businessid,
                businessname: ctx.business.businessname || "",
                imageUrl: ctx.business.imageUrl || "",
            },
        });
    } catch (error) {
        console.error("Error in get_program_and_balance (website):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * GET /Website/Rewards/GetHistory
 */
const get_history = async (req, res) => {
    try {
        const branchId = req.query.branchId ?? req.query.branchid ?? null;
        const customerIdParam = req.query.customerId ?? req.query.customerid ?? req.user?._id ?? req.user?.customerid ?? null;
        const type = req.query.type || "all";
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));

        const ctx = await resolveWebsiteRewardContext(req, branchId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        if (!ctx.enabled) {
            return res.status(200).json({
                enabled: false,
                account: null,
                ledger: [],
                pagination: { totalRecords: 0, currentPage: 1, totalPages: 1, pageSize: limit },
                currencyDetails: ctx.currencyDetails,
            });
        }

        const resolvedCust = await resolveAuthenticatedWebsiteCustomer(req, customerIdParam);
        if (resolvedCust.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolvedCust.customer;
        if (!customer) {
            return res.status(200).json({
                enabled: true,
                account: null,
                ledger: [],
                pagination: { totalRecords: 0, currentPage: 1, totalPages: 1, pageSize: limit },
                currencyDetails: ctx.currencyDetails,
            });
        }

        const account = await resolveWalletForCustomer({
            ownerDbConnection: ctx.ownerDbConnection,
            businessId: ctx.business.businessid,
            customer,
        });

        if (!account) {
            return res.status(200).json({
                enabled: true,
                account: null,
                ledger: [],
                pagination: { totalRecords: 0, currentPage: 1, totalPages: 1, pageSize: limit },
                currencyDetails: ctx.currencyDetails,
            });
        }

        const { RewardLedgerModel } = getRewardModels(ctx.ownerDbConnection);
        const filter = {
            businessid: Number(ctx.business.businessid),
            customerphone: account.customerphone,
        };
        const cleanType = String(type || "all").trim();
        if (cleanType && cleanType !== "all") {
            filter.type = cleanType === "bonus"
                ? { $in: ["signup_bonus", "first_order_bonus", "birthday_bonus", "visit_bonus"] }
                : cleanType;
        }

        const [totalRecords, entries] = await Promise.all([
            RewardLedgerModel.countDocuments(filter),
            RewardLedgerModel.find(filter)
                .sort({ createdAt: -1, ledgerId: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
        ]);

        const ledger = entries.map((e) => ({
            ...e,
            createdAtFormatted: moment(e.createdAt).tz(ctx.timeZone).format(`${ctx.dateFormat} ${ctx.timeFormat}`),
            expiresAtFormatted: e.expiresAt
                ? moment(e.expiresAt).tz(ctx.timeZone).format(`${ctx.dateFormat} ${ctx.timeFormat}`)
                : "",
        }));

        return res.status(200).json({
            enabled: true,
            account,
            ledger,
            pagination: {
                totalRecords,
                currentPage: page,
                totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
                pageSize: limit,
            },
            currencyDetails: ctx.currencyDetails,
        });
    } catch (error) {
        console.error("Error in get_history (website):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * POST /Website/Rewards/ValidateCheckoutReward
 */
const validate_checkout_reward = async (req, res) => {
    try {
        const body = req.body || {};
        const branchId = body.branchId ?? body.branchid ?? null;
        const customerIdParam = body.customerId ?? body.customerid ?? req.user?._id ?? req.user?.customerid ?? null;

        const ctx = await resolveWebsiteRewardContext(req, branchId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ valid: false, message: ctx.errorMessage });
        }

        const resolvedCust = await resolveAuthenticatedWebsiteCustomer(req, customerIdParam);
        if (resolvedCust.authError) {
            return res.status(401).json({ valid: false, message: "Unauthorized customer session." });
        }
        const customer = resolvedCust.customer;
        if (!customer) {
            return res.status(401).json({ valid: false, message: "Please sign in to redeem loyalty rewards." });
        }
        const fullSub = Math.max(0, Number(body.subtotalprice ?? body.subtotal ?? 0));
        const subBeforeLoyalty = body.subtotalAfterCouponAndMember != null
            ? Math.max(0, Number(body.subtotalAfterCouponAndMember))
            : fullSub;

        const validation = await validateAndComputeRewardRedemption({
            ownerDbConnection: ctx.ownerDbConnection,
            adminDb: ctx.adminDb,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.branchId,
            orderType: body.ordertype || body.orderType || "",
            channel: "website",
            subtotalBeforeLoyalty: subBeforeLoyalty,
            fullSubtotal: fullSub,
            items: Array.isArray(body.items) ? body.items : [],
            customerId: customer.customerid ?? null,
            customerPhone: customer.phone || "",
            pointsToRedeem: body.pointsToRedeem ?? 0,
            hasCoupon: Boolean(body.hasCoupon),
            hasMembership: Boolean(body.hasMembership),
            decimalPlaces: ctx.currencyDetails.decimal,
        });

        if (!validation.valid) {
            return res.status(validation.statusCode || 400).json({
                valid: false,
                message: validation.message,
            });
        }

        return res.status(200).json({
            valid: true,
            eligible: Boolean(validation.eligible),
            pointsToRedeem: validation.pointsToRedeem || 0,
            discountAmount: roundMoney(validation.discountAmount || 0),
            allowStackWithCoupon: Boolean(validation.allowStackWithCoupon),
            allowStackWithMembership: Boolean(validation.allowStackWithMembership),
            loyaltySnapshot: validation.loyaltySnapshot || null,
            availablePoints: validation.account?.availablePoints ?? 0,
        });
    } catch (error) {
        console.error("Error in validate_checkout_reward (website):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_program_and_balance,
    get_history,
    validate_checkout_reward,
};
