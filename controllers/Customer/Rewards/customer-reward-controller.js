"use strict";

const moment = require("moment-timezone");
const jwt = require("jsonwebtoken");
const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const SubscriptionHistory = require("../../../models/AdminPanel/Subscription/subscriptionhistory-model");
const Owner = require("../../../models/UserType/owner-model");
const Customer = require("../../../models/UserType/customer-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const MiscSettingSchema = require("../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { resolveAdminConnection, getOwnerActiveModules, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { validateAndComputeRewardRedemption } = require("../../../utils/rewardValidator");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    roundMoney,
    getRewardModels,
    getOrCreateRewardAccount,
    hasMultipleBranchCurrencies,
    resolveEffectiveRewardProgramRates,
    resolveRewardProgramForScope,
} = require("../../../utils/rewardHelpers");
const { extractCustomerTokenFromRequest } = require("../../../utils/cookieConfig");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const resolveCustomerRecord = async (req) => {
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

    const customerIdParam =
        req.params?.customerId ??
        req.query?.customerId ??
        req.query?.customerid ??
        req.body?.customerId ??
        req.body?.customerid ??
        req.user?._id ??
        req.user?.customerid ??
        tokenCustomerObjectId;

    if (!customerIdParam) return { authError: false, customer: null };
    await connectCustomerDB();
    const customerDb = getCustomerDBConnection();
    if (!customerDb) return { authError: false, customer: null };
    const CustomerModel = Customer(customerDb);
    const trimmed = String(customerIdParam).trim();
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

const resolveCustomerBusinessContext = async (req, { ownerIdParam = null, businessIdParam = null, branchIdParam = null } = {}) => {
    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const rawOwnerId = ownerIdParam ?? req.query?.ownerId ?? req.query?.ownerid ?? req.body?.ownerId ?? req.body?.ownerid ?? null;
    const explicitOwnerId = rawOwnerId != null && String(rawOwnerId).trim() !== "" && Number.isFinite(Number(rawOwnerId))
        ? Number(rawOwnerId)
        : null;

    let resolvedBusiness = null;
    let adminBranch = null;

    if (branchIdParam != null && String(branchIdParam).trim() !== "" && String(branchIdParam) !== "0") {
        const bQuery = isValidObjectIdString(branchIdParam)
            ? { _id: String(branchIdParam).trim() }
            : Number.isFinite(Number(branchIdParam))
                ? { branchid: Number(branchIdParam) }
                : null;
        if (bQuery) {
            adminBranch = await Branch_Admin(adminDb).findOne({
                ...bQuery,
                ...(explicitOwnerId != null ? { ownerid: explicitOwnerId } : {}),
            }).lean();
            if (!adminBranch && explicitOwnerId == null) {
                adminBranch = await Branch_Admin(adminDb).findOne(bQuery).lean();
            }
        }
    }

    const effectiveBizId =
        businessIdParam != null && Number.isFinite(Number(businessIdParam))
            ? Number(businessIdParam)
            : (adminBranch?.businessid != null ? Number(adminBranch.businessid) : null);

    const inferredOwnerId =
        explicitOwnerId != null
            ? explicitOwnerId
            : (adminBranch?.ownerid != null && effectiveBizId != null && Number(adminBranch.businessid) === effectiveBizId
                ? Number(adminBranch.ownerid)
                : null);

    if (effectiveBizId != null) {
        resolvedBusiness = await Business_Admin(adminDb).findOne({
            businessid: effectiveBizId,
            ...(inferredOwnerId != null ? { ownerid: inferredOwnerId } : {}),
        }).lean();
        if (!resolvedBusiness && inferredOwnerId != null) {
            resolvedBusiness = await Business_Admin(adminDb).findOne({ businessid: effectiveBizId }).lean();
        }
    } else if (businessIdParam && isValidObjectIdString(businessIdParam)) {
        resolvedBusiness = await Business_Admin(adminDb).findOne({ _id: String(businessIdParam).trim() }).lean();
    }

    if (!resolvedBusiness) {
        return { errorStatus: 404, errorMessage: "Business not found." };
    }

    const owner = await Owner(adminDb).findOne({ ownerid: resolvedBusiness.ownerid }).lean();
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

    const activeBranches = await BranchModel.find({
        ownerid: owner.ownerid,
        businessid: resolvedBusiness.businessid,
        status: true,
    })
        .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
        .sort({ branchid: 1 })
        .lean();

    let ownerBranchDoc = null;
    if (adminBranch?.branchid != null) {
        ownerBranchDoc = activeBranches.find((b) => Number(b.branchid) === Number(adminBranch.branchid)) || null;
        if (!ownerBranchDoc) {
            ownerBranchDoc = await BranchModel.findOne({
                branchid: Number(adminBranch.branchid),
                businessid: resolvedBusiness.businessid,
            }).lean();
        }
    }
    if (!ownerBranchDoc) {
        ownerBranchDoc = activeBranches[0] || null;
    }

    const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";

    return {
        adminDb,
        owner,
        business: resolvedBusiness,
        ownerDbConnection,
        enabled,
        activeBranches,
        branchId: ownerBranchDoc?.branchid != null ? Number(ownerBranchDoc.branchid) : null,
        timeZone,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "hh:mm A",
        currencyDetails: {
            currency: ownerBranchDoc?.currency || "USD",
            currencysymbol: ownerBranchDoc?.currencysymbol || "$",
            currencyposition: ownerBranchDoc?.currencyposition || "left",
            decimal: ownerBranchDoc?.decimal ?? 2,
            thousandseparator: ownerBranchDoc?.thousandseparator || ",",
            decimalseparator: ownerBranchDoc?.decimalseparator || ".",
        },
    };
};

const findCustomerAccountInOwnerDb = async ({ ownerDbConnection, businessId, customer = null, phone = "" }) => {
    const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
    const digits = normalizePhoneDigits(phone || customer?.phone || "");
    if (digits.length >= 6) {
        const exact = await CustomerRewardAccountModel.findOne({
            businessid: Number(businessId),
            customerphone: digits,
        }).lean();
        if (exact) return exact;

        const phoneQ = buildPhoneLookupQuery(digits, "customerphone");
        if (phoneQ) {
            const matched = await CustomerRewardAccountModel.findOne({
                businessid: Number(businessId),
                ...phoneQ,
            }).lean();
            if (matched) return matched;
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
 * GET /Customer/Rewards/MyBalances
 * Aggregates tenant-isolated loyalty wallets across all visited restaurants for the logged-in customer.
 */
const get_my_balances = async (req, res) => {
    try {
        const adminDb = (await resolveAdminConnection(req)) || req.db;
        if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });

        const resolved = await resolveCustomerRecord(req);
        if (resolved.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolved.customer;
        if (!customer) {
            return res.status(401).json({ message: "Customer authentication is required." });
        }
        const phoneParam = customer.phone || "";
        const digits = normalizePhoneDigits(phoneParam);

        if (digits.length < 6 && customer.customerid == null) {
            return res.status(400).json({ message: "Customer profile has no linked phone or ID." });
        }

        const SubHistModel = adminDb.models?.SubscriptionHistory || SubscriptionHistory(adminDb);
        const activeSubOwnerIds = await SubHistModel.distinct("ownerid", {
            status: { $regex: /^active$/i },
        });

        const numericOwnerIds = activeSubOwnerIds.map(Number).filter(Number.isFinite);
        if (numericOwnerIds.length === 0) {
            return res.status(200).json({ balances: [] });
        }

        const [owners, businesses, branches] = await Promise.all([
            Owner(adminDb).find({ ownerid: { $in: numericOwnerIds } }).select("ownerid dbName").lean(),
            Business_Admin(adminDb)
                .find({ ownerid: { $in: numericOwnerIds }, status: true })
                .select("ownerid businessid businessname imageUrl")
                .lean(),
            Branch_Admin(adminDb)
                .find({ ownerid: { $in: numericOwnerIds }, status: true })
                .select("ownerid businessid branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .sort({ branchid: 1 })
                .lean(),
        ]);

        const bizByOwnerAndId = new Map(businesses.map((b) => [`${b.ownerid}_${b.businessid}`, b]));
        const branchesByBiz = new Map();
        for (const br of branches) {
            const k = `${br.ownerid}_${br.businessid}`;
            if (!branchesByBiz.has(k)) branchesByBiz.set(k, []);
            branchesByBiz.get(k).push(br);
        }

        const tail = digits.slice(-10);
        const balances = [];

        await Promise.all(
            owners.map(async (ow) => {
                if (!ow?.dbName) return;
                try {
                    const { modules } = await getOwnerActiveModules(adminDb, ow.ownerid);
                    if (modules?.rewards !== true) return;

                    const ownerConn = await getDatabaseConnection(ow.dbName);
                    const { CustomerRewardAccountModel, RewardProgramModel } = getRewardModels(ownerConn);

                    const orClauses = [];
                    if (customer?.customerid != null && Number.isFinite(Number(customer.customerid))) {
                        orClauses.push({ customerid: Number(customer.customerid) });
                    }
                    if (digits) orClauses.push({ customerphone: digits });
                    if (tail.length >= 6) {
                        orClauses.push({ customerphone: { $regex: new RegExp(`${tail}$`) } });
                    }
                    if (orClauses.length === 0) return;

                    const [accounts, programs] = await Promise.all([
                        CustomerRewardAccountModel.find({
                            ownerid: Number(ow.ownerid),
                            $or: orClauses,
                        }).lean(),
                        RewardProgramModel.find({ ownerid: Number(ow.ownerid), status: true }).lean(),
                    ]);

                    if (!accounts.length) return;
                    const programByBiz = new Map(programs.map((p) => [Number(p.businessid), p]));

                    for (const acc of accounts) {
                        const key = `${ow.ownerid}_${acc.businessid}`;
                        const biz = bizByOwnerAndId.get(key) || {};
                        const rawProg = programByBiz.get(Number(acc.businessid)) || null;
                        const allBizBranches = branchesByBiz.get(key) || [];
                        const eligibleBranches = allBizBranches;
                        const requestedBranchId = req.query?.branchId != null ? Number(req.query.branchId) : null;
                        const br =
                            (Number.isFinite(requestedBranchId)
                                ? eligibleBranches.find((b) => Number(b.branchid) === requestedBranchId)
                                : null) ||
                            eligibleBranches[0] ||
                            {};
                        const hasMultipleCurrencies = hasMultipleBranchCurrencies(eligibleBranches);
                        const prog = resolveEffectiveRewardProgramRates(rawProg, br?.branchid ?? null);
                        const branchRates = rawProg
                            ? eligibleBranches.map((eb) => {
                                const ebProg = resolveEffectiveRewardProgramRates(rawProg, eb.branchid);
                                return {
                                    branchid: Number(eb.branchid),
                                    branchname: eb.branchname || "",
                                    isCustomized: Boolean(ebProg?.appliedBranchRateOverride?.enabled),
                                    pointsPerCurrencyUnit: ebProg.pointsPerCurrencyUnit,
                                    currencyUnitAmount: ebProg.currencyUnitAmount,
                                    pointsPerDiscountUnit: ebProg.pointsPerDiscountUnit,
                                    discountValuePerUnit: ebProg.discountValuePerUnit,
                                    currencyDetails: {
                                        currency: eb.currency || "USD",
                                        currencysymbol: eb.currencysymbol || "$",
                                        currencyposition: eb.currencyposition || "left",
                                        decimal: eb.decimal ?? 2,
                                        thousandseparator: eb.thousandseparator || ",",
                                        decimalseparator: eb.decimalseparator || ".",
                                    },
                                };
                            })
                            : [];
                        balances.push({
                            ownerid: Number(ow.ownerid),
                            businessid: Number(acc.businessid),
                            businessname: biz.businessname || `Restaurant #${acc.businessid}`,
                            businessLogo: biz.imageUrl || "",
                            accountId: acc.accountId,
                            availablePoints: Math.max(0, Math.round(Number(acc.availablePoints || 0))),
                            lifetimeEarned: Math.max(0, Math.round(Number(acc.lifetimeEarned || 0))),
                            lifetimeRedeemed: Math.max(0, Math.round(Number(acc.lifetimeRedeemed || 0))),
                            lastActivityAt: acc.lastActivityAt || acc.updatedAt || "",
                            program: prog
                                ? {
                                    pointsPerCurrencyUnit: prog.pointsPerCurrencyUnit,
                                    currencyUnitAmount: prog.currencyUnitAmount,
                                    pointsPerDiscountUnit: prog.pointsPerDiscountUnit,
                                    discountValuePerUnit: prog.discountValuePerUnit,
                                }
                                : null,
                            branchRates,
                            hasMultipleCurrencies,
                            currencyDetails: {
                                currency: br.currency || "USD",
                                currencysymbol: br.currencysymbol || "$",
                                currencyposition: br.currencyposition || "left",
                                decimal: br.decimal ?? 2,
                                thousandseparator: br.thousandseparator || ",",
                                decimalseparator: br.decimalseparator || ".",
                            },
                        });
                    }
                } catch {
                    // Isolate per-tenant lookup failures cleanly
                }
            })
        );

        balances.sort((a, b) => Number(b.availablePoints || 0) - Number(a.availablePoints || 0));
        return res.status(200).json({ balances });
    } catch (error) {
        console.error("Error in get_my_balances (customer rewards):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * GET /Customer/Rewards/GetBusinessProgram/:businessId/:branchId?
 */
const get_business_program = async (req, res) => {
    try {
        const { businessId, branchId = null } = req.params;
        const ctx = await resolveCustomerBusinessContext(req, {
            ownerIdParam: req.query?.ownerId ?? req.query?.ownerid ?? null,
            businessIdParam: businessId,
            branchIdParam: branchId || req.query?.branchId || null,
        });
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

        const { RewardProgramModel } = getRewardModels(ctx.ownerDbConnection);
        const rawProgram = await RewardProgramModel.findOne({
            ownerid: ctx.owner.ownerid,
            businessid: Number(ctx.business.businessid),
            status: true,
        }).lean();

        const scopeRes = await resolveRewardProgramForScope({
            ownerDbConnection: ctx.ownerDbConnection,
            ownerId: ctx.owner.ownerid,
            businessId: ctx.business.businessid,
            branchId: ctx.branchId,
        });

        const resolved = await resolveCustomerRecord(req);
        if (resolved.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolved.customer;
        let account = customer
            ? await findCustomerAccountInOwnerDb({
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
        const branches = rawProgram
            ? (ctx.activeBranches || []).map((br) => {
                    const brProg = resolveEffectiveRewardProgramRates(rawProgram, br.branchid);
                    return {
                        branchid: Number(br.branchid),
                        branchname: br.branchname || "",
                        isCustomized: Boolean(brProg?.appliedBranchRateOverride?.enabled),
                        pointsPerCurrencyUnit: brProg.pointsPerCurrencyUnit,
                        currencyUnitAmount: brProg.currencyUnitAmount,
                        minOrderAmountToEarn: brProg.minOrderAmountToEarn,
                        pointsPerDiscountUnit: brProg.pointsPerDiscountUnit,
                        discountValuePerUnit: brProg.discountValuePerUnit,
                        currencyDetails: {
                            currency: br.currency || "USD",
                            currencysymbol: br.currencysymbol || "$",
                            currencyposition: br.currencyposition || "left",
                            decimal: br.decimal ?? 2,
                            thousandseparator: br.thousandseparator || ",",
                            decimalseparator: br.decimalseparator || ".",
                        },
                    };
                })
            : [];
        const hasMultipleCurrencies = hasMultipleBranchCurrencies(ctx.activeBranches);

        return res.status(200).json({
            enabled: true,
            eligible: Boolean(scopeRes.eligible && program),
            reason: scopeRes.reason || "",
            selectedBranchId: ctx.branchId,
            hasMultipleCurrencies,
            branches,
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
        console.error("Error in get_business_program (customer rewards):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * GET /Customer/Rewards/GetBusinessLedger/:businessId
 */
const get_business_ledger = async (req, res) => {
    try {
        const { businessId } = req.params;
        const page = Math.max(1, Number(req.query?.page) || 1);
        const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 20));
        const type = req.query?.type || "all";

        const ctx = await resolveCustomerBusinessContext(req, {
            ownerIdParam: req.query?.ownerId ?? req.query?.ownerid ?? null,
            businessIdParam: businessId,
            branchIdParam: req.query?.branchId || null,
        });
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

        const resolved = await resolveCustomerRecord(req);
        if (resolved.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolved.customer;
        if (!customer) {
            return res.status(200).json({
                enabled: true,
                account: null,
                ledger: [],
                pagination: { totalRecords: 0, currentPage: 1, totalPages: 1, pageSize: limit },
                currencyDetails: ctx.currencyDetails,
            });
        }

        const account = await findCustomerAccountInOwnerDb({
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

        const [totalRecords, rows] = await Promise.all([
            RewardLedgerModel.countDocuments(filter),
            RewardLedgerModel.find(filter)
                .sort({ createdAt: -1, ledgerId: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
        ]);

        const ledger = rows.map((row) => ({
            ...row,
            createdAtFormatted: moment(row.createdAt).tz(ctx.timeZone).format(`${ctx.dateFormat} ${ctx.timeFormat}`),
            expiresAtFormatted: row.expiresAt
                ? moment(row.expiresAt).tz(ctx.timeZone).format(`${ctx.dateFormat} ${ctx.timeFormat}`)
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
        console.error("Error in get_business_ledger (customer rewards):", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * POST /Customer/Rewards/ValidateCheckoutReward
 */
const validate_customer_checkout_reward = async (req, res) => {
    try {
        const body = req.body || {};
        const ctx = await resolveCustomerBusinessContext(req, {
            ownerIdParam: body.ownerId ?? body.ownerid ?? req.query?.ownerId ?? req.query?.ownerid ?? null,
            businessIdParam: body.businessId ?? body.businessid ?? null,
            branchIdParam: body.branchId ?? body.branchid ?? null,
        });
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ valid: false, message: ctx.errorMessage });
        }

        const resolved = await resolveCustomerRecord(req);
        if (resolved.authError) {
            return res.status(401).json({ valid: false, message: "Unauthorized customer session." });
        }
        const customer = resolved.customer;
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
            channel: "user_app",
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
        console.error("Error in validate_customer_checkout_reward:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_my_balances,
    get_business_program,
    get_business_ledger,
    validate_customer_checkout_reward,
};
