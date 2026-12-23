"use strict";

const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection, isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const {
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getRewardModels,
    getNextRewardSequence,
    hasMultipleBranchCurrencies,
    resolveRewardProgramForScope,
} = require("../../../utils/rewardHelpers");

const VALID_EARN_ROUNDING = ["floor", "round", "ceil"];
const VALID_EARN_BASIS = ["subtotal_after_discount", "subtotal", "grand_total"];
const VALID_EXPIRY_MODES = ["per_earn_batch", "inactivity"];

const buildIdOrNumericQuery = (rawId, numericField) => {
    const clean = String(rawId || "").trim();
    if (!clean) return null;
    if (/^[0-9a-fA-F]{24}$/.test(clean)) return { _id: clean };
    const n = Number(clean);
    if (Number.isFinite(n)) return { [numericField]: n };
    return null;
};

const resolveOwnerContext = async (req, ownerIdParam, requireRewardsModule = true) => {
    const adminDb = (await resolveAdminConnection(req)) || req.db;
    if (!adminDb) return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };

    const effectiveOwnerId = ownerIdParam ?? req.user?.ownerid;
    const ownerQuery = buildIdOrNumericQuery(effectiveOwnerId, "ownerid");
    if (!ownerQuery) return { errorStatus: 400, errorMessage: "Valid owner ID is required." };

    const owner = await Owner(adminDb).findOne(ownerQuery).lean();
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found." };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner." };

    if (requireRewardsModule) {
        const isEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "rewards");
        if (!isEnabled) {
            return {
                errorStatus: 403,
                errorMessage: "Loyalty rewards module is not enabled in your active subscription plan.",
                code: "MODULE_LOCKED",
            };
        }
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { adminDb, owner, ownerDbConnection };
};

const buildDefaultProgramPayload = (ownerId, businessDoc) => ({
    programId: null,
    ownerid: Number(ownerId),
    businessid: Number(businessDoc.businessid),
    businessname: businessDoc.businessname || "",
    status: false,
    pointsPerCurrencyUnit: 1,
    currencyUnitAmount: 1,
    earnRounding: "floor",
    earnBasis: "subtotal_after_discount",
    minOrderAmountToEarn: 0,
    signupBonusPoints: 0,
    firstOrderBonusPoints: 0,
    birthdayBonusPoints: 0,
    visitMilestoneEveryNOrders: 0,
    visitMilestoneBonusPoints: 0,
    pointsPerDiscountUnit: 100,
    discountValuePerUnit: 5,
    minPointsToRedeem: 0,
    maxPointsPerOrder: 0,
    maxDiscountPercentOfSubtotal: 50,
    allowStackWithCoupon: false,
    allowStackWithMembership: true,
    branchRateOverrides: [],
    expiryEnabled: false,
    expiryMode: "per_earn_batch",
    expiryDaysFromEarnOrActivity: 365,
});

/**
 * GET /Owner/Marketing/RewardProgram/:ownerId/:businessId
 */
const get_reward_program = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({
                message: ctx.errorMessage,
                ...(ctx.code ? { code: ctx.code } : {}),
            });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, "view_rewards");
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);

        const businessQuery = buildIdOrNumericQuery(businessId, "businessid");
        if (!businessQuery) return res.status(400).json({ message: "Invalid business ID." });

        const businessDoc = await BusinessModel.findOne(businessQuery).lean();
        if (!businessDoc) return res.status(404).json({ message: "Business not found." });

        const { RewardProgramModel } = getRewardModels(ownerDbConnection);
        const [program, branches] = await Promise.all([
            RewardProgramModel.findOne({ ownerid: owner.ownerid, businessid: Number(businessDoc.businessid) }).lean(),
            BranchModel.find({ ownerid: owner.ownerid, businessid: Number(businessDoc.businessid), status: true })
                .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .sort({ branchid: 1 })
                .lean(),
        ]);

        const primaryBranch = branches[0] || {};
        const hasMultipleCurrencies = hasMultipleBranchCurrencies(branches);
        return res.status(200).json({
            configured: Boolean(program),
            program: program || buildDefaultProgramPayload(owner.ownerid, businessDoc),
            business: {
                businessid: businessDoc.businessid,
                businessname: businessDoc.businessname || "",
            },
            branches,
            hasMultipleCurrencies,
            currencyDetails: {
                currency: primaryBranch.currency || "",
                currencysymbol: primaryBranch.currencysymbol || "$",
                currencyposition: primaryBranch.currencyposition || "left",
                decimal: primaryBranch.decimal ?? 2,
                thousandseparator: primaryBranch.thousandseparator || ",",
                decimalseparator: primaryBranch.decimalseparator || ".",
            },
        });
    } catch (error) {
        console.error("Error in get_reward_program:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * PUT /Owner/Marketing/RewardProgram/:ownerId/:businessId
 */
const save_reward_program = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({
                message: ctx.errorMessage,
                ...(ctx.code ? { code: ctx.code } : {}),
            });
        }

        const { owner, ownerDbConnection } = ctx;
        const permErr = await verifyManagerPermission(req, ownerDbConnection, ["edit_rewards", "add_rewards"]);
        if (permErr) return res.status(permErr.errorStatus).json({ message: permErr.errorMessage });

        const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", Business);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);

        const businessQuery = buildIdOrNumericQuery(businessId, "businessid");
        if (!businessQuery) return res.status(400).json({ message: "Invalid business ID." });
        const businessDoc = await BusinessModel.findOne(businessQuery).lean();
        if (!businessDoc) return res.status(404).json({ message: "Business not found." });

        const activeBranches = await BranchModel.find({
            ownerid: owner.ownerid,
            businessid: Number(businessDoc.businessid),
            status: true,
        })
            .select("branchid currency")
            .lean();
        const hasMultipleCurrencies = hasMultipleBranchCurrencies(activeBranches);

        const body = req.body || {};

        const earnRounding = VALID_EARN_ROUNDING.includes(body.earnRounding) ? body.earnRounding : "floor";
        const earnBasis = VALID_EARN_BASIS.includes(body.earnBasis) ? body.earnBasis : "subtotal_after_discount";
        const expiryMode = VALID_EXPIRY_MODES.includes(body.expiryMode) ? body.expiryMode : "per_earn_batch";

        const pointsPerCurrencyUnit = Math.max(0, Number(body.pointsPerCurrencyUnit ?? 1));
        const currencyUnitAmount = Math.max(0.01, Number(body.currencyUnitAmount ?? 1));
        const pointsPerDiscountUnit = Math.max(1, Math.round(Number(body.pointsPerDiscountUnit ?? 100)));
        const discountValuePerUnit = Math.max(0, Number(body.discountValuePerUnit ?? 5));
        const maxDiscountPercentOfSubtotal = Math.min(100, Math.max(0, Number(body.maxDiscountPercentOfSubtotal ?? 50)));
        const expiryDaysFromEarnOrActivity = Math.max(1, Math.round(Number(body.expiryDaysFromEarnOrActivity ?? 365)));

        const rawBranchOverrides = Array.isArray(body.branchRateOverrides) ? body.branchRateOverrides : [];
        const branchRateOverrides = [];
        const seenOverrideBranches = new Set();
        for (const entry of rawBranchOverrides) {
            if (!entry || entry.branchid == null) continue;
            const bid = Number(entry.branchid);
            if (!Number.isFinite(bid) || seenOverrideBranches.has(bid)) continue;
            seenOverrideBranches.add(bid);

            const toNullableNum = (val, minVal, roundInt = false) => {
                if (val === "" || val === null || val === undefined) return null;
                const num = Number(val);
                if (!Number.isFinite(num)) return null;
                const clamped = Math.max(minVal, num);
                return roundInt ? Math.round(clamped) : clamped;
            };

            branchRateOverrides.push({
                branchid: bid,
                enabled: hasMultipleCurrencies ? true : entry.enabled !== false,
                pointsPerCurrencyUnit: toNullableNum(entry.pointsPerCurrencyUnit, 0),
                currencyUnitAmount: toNullableNum(entry.currencyUnitAmount, 0.01),
                minOrderAmountToEarn: toNullableNum(entry.minOrderAmountToEarn, 0),
                pointsPerDiscountUnit: toNullableNum(entry.pointsPerDiscountUnit, 1, true),
                discountValuePerUnit: toNullableNum(entry.discountValuePerUnit, 0),
            });
        }

        if (hasMultipleCurrencies) {
            for (const ab of activeBranches) {
                const abId = Number(ab.branchid);
                if (!Number.isFinite(abId) || seenOverrideBranches.has(abId)) continue;
                seenOverrideBranches.add(abId);
                branchRateOverrides.push({
                    branchid: abId,
                    enabled: true,
                    pointsPerCurrencyUnit,
                    currencyUnitAmount,
                    minOrderAmountToEarn: Math.max(0, Number(body.minOrderAmountToEarn || 0)),
                    pointsPerDiscountUnit,
                    discountValuePerUnit,
                });
            }
        }

        const { RewardProgramModel } = getRewardModels(ownerDbConnection);
        const nowIso = new Date().toISOString();
        const existing = await RewardProgramModel.findOne({
            ownerid: owner.ownerid,
            businessid: Number(businessDoc.businessid),
        });

        const programFields = {
            ownerid: owner.ownerid,
            businessid: Number(businessDoc.businessid),
            businessname: businessDoc.businessname || "",
            status: body.status !== undefined ? Boolean(body.status) : true,
            pointsPerCurrencyUnit,
            currencyUnitAmount,
            earnRounding,
            earnBasis,
            minOrderAmountToEarn: Math.max(0, Number(body.minOrderAmountToEarn || 0)),
            signupBonusPoints: Math.max(0, Math.round(Number(body.signupBonusPoints || 0))),
            firstOrderBonusPoints: Math.max(0, Math.round(Number(body.firstOrderBonusPoints || 0))),
            birthdayBonusPoints: Math.max(0, Math.round(Number(body.birthdayBonusPoints || 0))),
            visitMilestoneEveryNOrders: Math.max(0, Math.round(Number(body.visitMilestoneEveryNOrders || 0))),
            visitMilestoneBonusPoints: Math.max(0, Math.round(Number(body.visitMilestoneBonusPoints || 0))),
            pointsPerDiscountUnit,
            discountValuePerUnit,
            minPointsToRedeem: Math.max(0, Math.round(Number(body.minPointsToRedeem || 0))),
            maxPointsPerOrder: Math.max(0, Math.round(Number(body.maxPointsPerOrder || 0))),
            maxDiscountPercentOfSubtotal,
            allowStackWithCoupon: Boolean(body.allowStackWithCoupon),
            allowStackWithMembership: body.allowStackWithMembership !== undefined ? Boolean(body.allowStackWithMembership) : true,
            branchRateOverrides,
            expiryEnabled: Boolean(body.expiryEnabled),
            expiryMode,
            expiryDaysFromEarnOrActivity,
            updatedAt: nowIso,
        };

        let saved;
        if (existing) {
            existing.set(programFields);
            saved = await existing.save();
        } else {
            const programId = await getNextRewardSequence(RewardProgramModel, "programId");
            saved = await RewardProgramModel.create({
                programId,
                ...programFields,
                createdAt: nowIso,
            });
        }

        return res.status(200).json({
            message: "Loyalty rewards program saved successfully.",
            program: saved.toObject(),
        });
    } catch (error) {
        console.error("Error in save_reward_program:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * GET /Owner/Home/LookupCustomerRewards/:ownerId/:branchId?phone=...
 * (+ PublicPos & Employee POS variants)
 */
const lookup_customer_rewards_pos = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId ?? req.params.ownerid ?? req.query?.ownerId;
        const branchIdParam = req.params.branchId ?? req.params.branchid ?? req.query?.branchId;
        const rawPhone = String(req.query?.phone || "").trim();
        const customerIdParam = req.query?.customerId ?? req.query?.customerid ?? null;
        const defaultChannel = String(req.originalUrl || "").startsWith("/Employee") ? "employee_app" : "pos";
        const channel = req.query?.channel || defaultChannel;
        const orderType = req.query?.ordertype || req.query?.orderType || "";

        const baseCtx = await resolveOwnerContext(req, ownerIdParam, false);
        if (baseCtx.errorStatus) {
            return res.status(baseCtx.errorStatus).json({ message: baseCtx.errorMessage });
        }

        const { adminDb, owner, ownerDbConnection } = baseCtx;
        const isEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "rewards");
        if (!isEnabled) {
            return res.status(200).json({
                enabled: false,
                eligible: false,
                availablePoints: 0,
                account: null,
                program: null,
            });
        }

        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const branchQuery = buildIdOrNumericQuery(branchIdParam ?? req.user?.branchid, "branchid");
        if (!branchQuery) return res.status(400).json({ message: "Valid branch ID is required." });
        const branchData = await BranchModel.findOne(branchQuery).lean();
        if (!branchData) return res.status(404).json({ message: "Branch not found." });

        const scopeRes = await resolveRewardProgramForScope({
            ownerDbConnection,
            ownerId: owner.ownerid,
            businessId: branchData.businessid,
            branchId: branchData.branchid,
            channel,
            orderType,
        });

        if (!scopeRes.eligible || !scopeRes.program) {
            return res.status(200).json({
                enabled: true,
                eligible: false,
                reason: scopeRes.reason || "program_not_configured",
                availablePoints: 0,
                account: null,
                program: null,
            });
        }

        const program = scopeRes.program;
        const { CustomerRewardAccountModel } = getRewardModels(ownerDbConnection);
        const digits = normalizePhoneDigits(rawPhone);
        let account = null;

        if (digits.length >= 6) {
            account = await CustomerRewardAccountModel.findOne({
                businessid: Number(branchData.businessid),
                customerphone: digits,
            }).lean();
            if (!account) {
                const phoneQ = buildPhoneLookupQuery(rawPhone, "customerphone");
                if (phoneQ) {
                    account = await CustomerRewardAccountModel.findOne({
                        businessid: Number(branchData.businessid),
                        ...phoneQ,
                    }).lean();
                }
            }
        } else if (customerIdParam != null && Number.isFinite(Number(customerIdParam))) {
            account = await CustomerRewardAccountModel.findOne({
                businessid: Number(branchData.businessid),
                customerid: Number(customerIdParam),
            }).lean();
        }

        const availablePoints = Math.max(0, Math.round(Number(account?.availablePoints || 0)));

        return res.status(200).json({
            enabled: true,
            eligible: true,
            availablePoints,
            account: account || null,
            program: {
                programId: program.programId,
                pointsPerCurrencyUnit: program.pointsPerCurrencyUnit,
                currencyUnitAmount: program.currencyUnitAmount,
                earnBasis: program.earnBasis,
                earnRounding: program.earnRounding,
                minOrderAmountToEarn: program.minOrderAmountToEarn,
                pointsPerDiscountUnit: program.pointsPerDiscountUnit,
                discountValuePerUnit: program.discountValuePerUnit,
                minPointsToRedeem: program.minPointsToRedeem,
                maxPointsPerOrder: program.maxPointsPerOrder,
                maxDiscountPercentOfSubtotal: program.maxDiscountPercentOfSubtotal,
                allowStackWithCoupon: Boolean(program.allowStackWithCoupon),
                allowStackWithMembership: Boolean(program.allowStackWithMembership),
            },
            currencyDetails: {
                currency: branchData.currency || "",
                currencysymbol: branchData.currencysymbol || "$",
                currencyposition: branchData.currencyposition || "left",
                decimal: branchData.decimal ?? 2,
                thousandseparator: branchData.thousandseparator || ",",
                decimalseparator: branchData.decimalseparator || ".",
            },
        });
    } catch (error) {
        console.error("Error in lookup_customer_rewards_pos:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_reward_program,
    save_reward_program,
    lookup_customer_rewards_pos,
};
