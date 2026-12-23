"use strict";

const AiUsageLog = require("../../models/AdminPanel/System/ai-usage-log-model");
const { getNextSequence } = require("../atomicCounterHelper");
const { resolveAdminConnection, getOwnerPlanLimit } = require("../subscriptionModuleHelper");
const { resolveAiRuntimeConfig } = require("./aiProviderClient");

const getUtcPeriodKeys = (date = new Date()) => {
    const iso = date instanceof Date ? date.toISOString() : new Date(date).toISOString();
    return {
        billingMonth: iso.slice(0, 7), // YYYY-MM
        usageDate: iso.slice(0, 10),   // YYYY-MM-DD
    };
};

/**
 * Checks whether an Owner is within both their monthly AI query quota
 * (`planlimits` `page: "aiassistant"` or `AiSetting.defaultMonthlyQueryLimit`)
 * and daily token cap (`AiSetting.dailyTokenCapPerOwner`).
 */
const checkAiQuota = async ({ reqOrDb, ownerId }) => {
    const adminDb = await resolveAdminConnection(reqOrDb);
    if (!adminDb) {
        return { allowed: false, statusCode: 500, message: "Admin database connection unavailable." };
    }

    const numericOwnerId = Number(ownerId);
    if (!Number.isFinite(numericOwnerId) || numericOwnerId <= 0) {
        return { allowed: false, statusCode: 400, message: "Valid numeric ownerId is required." };
    }

    const config = await resolveAiRuntimeConfig(adminDb);
    if (!config.status) {
        return {
            allowed: false,
            statusCode: 503,
            message: "AI Intelligence is currently disabled by the platform administrator.",
        };
    }
    if (!config.apiKey) {
        return {
            allowed: false,
            statusCode: 503,
            message: "AI provider API key is not configured yet.",
        };
    }

    const AiUsageLogModel = AiUsageLog(adminDb);
    const { billingMonth, usageDate } = getUtcPeriodKeys();

    // 1. Monthly query quota: planlimits("aiassistant") overrides defaultMonthlyQueryLimit when configured
    const planLimitInfo = await getOwnerPlanLimit(adminDb, numericOwnerId, "aiassistant");
    const monthlyQueryLimit = planLimitInfo.limited
        ? Number(planLimitInfo.limit)
        : (config.defaultMonthlyQueryLimit > 0 ? Number(config.defaultMonthlyQueryLimit) : null);

    const usedQueriesThisMonth = await AiUsageLogModel.countDocuments({
        ownerid: numericOwnerId,
        billingMonth,
        status: "success",
    });

    if (monthlyQueryLimit !== null && usedQueriesThisMonth >= monthlyQueryLimit) {
        return {
            allowed: false,
            statusCode: 429,
            message: `Monthly AI query limit (${monthlyQueryLimit}) reached for this billing cycle.`,
            quota: {
                monthlyLimit: monthlyQueryLimit,
                usedThisMonth: usedQueriesThisMonth,
                remainingQueries: 0,
            },
        };
    }

    // 2. Daily token cap per owner
    const dailyTokenCap = config.dailyTokenCapPerOwner > 0 ? Number(config.dailyTokenCapPerOwner) : null;
    let usedTokensToday = 0;
    if (dailyTokenCap !== null) {
        const agg = await AiUsageLogModel.aggregate([
            {
                $match: {
                    ownerid: numericOwnerId,
                    usageDate,
                    status: "success",
                },
            },
            {
                $group: {
                    _id: null,
                    totalTokens: { $sum: "$totalTokens" },
                },
            },
        ]);
        usedTokensToday = Number(agg?.[0]?.totalTokens || 0);
        if (usedTokensToday >= dailyTokenCap) {
            return {
                allowed: false,
                statusCode: 429,
                message: `Daily AI token cap (${dailyTokenCap}) reached for today. Please try again tomorrow.`,
                quota: {
                    dailyTokenCap,
                    usedTokensToday,
                    remainingTokensToday: 0,
                },
            };
        }
    }

    return {
        allowed: true,
        config,
        quota: {
            monthlyLimit: monthlyQueryLimit,
            usedThisMonth: usedQueriesThisMonth,
            remainingQueries: monthlyQueryLimit !== null ? Math.max(0, monthlyQueryLimit - usedQueriesThisMonth) : null,
            dailyTokenCap,
            usedTokensToday,
            remainingTokensToday: dailyTokenCap !== null ? Math.max(0, dailyTokenCap - usedTokensToday) : null,
        },
    };
};

/**
 * Records an AI request's token consumption and latency into `adminDB` (`aiusagelogs`).
 */
const recordAiUsage = async ({
    reqOrDb,
    ownerId,
    branchId = null,
    actorType = "Owner",
    actorId = null,
    feature = "copilot_chat",
    provider = "",
    model = "",
    usage = {},
    latencyMs = 0,
    status = "success",
    errorMessage = "",
}) => {
    try {
        const adminDb = await resolveAdminConnection(reqOrDb);
        if (!adminDb) return null;

        const AiUsageLogModel = AiUsageLog(adminDb);
        const usageid = await getNextSequence(adminDb, "aiusage_id", {
            seedModel: AiUsageLogModel,
            seedField: "usageid",
        });
        const { billingMonth, usageDate } = getUtcPeriodKeys();

        return await AiUsageLogModel.create({
            usageid,
            ownerid: Number(ownerId) || 0,
            branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
            actorType,
            actorId: actorId != null && Number.isFinite(Number(actorId)) ? Number(actorId) : null,
            feature: String(feature || "copilot_chat").trim(),
            provider: String(provider || "").trim(),
            model: String(model || "").trim(),
            promptTokens: Number(usage?.promptTokens || 0),
            completionTokens: Number(usage?.completionTokens || 0),
            totalTokens: Number(usage?.totalTokens || 0),
            latencyMs: Number(latencyMs || 0),
            billingMonth,
            usageDate,
            status,
            errorMessage: String(errorMessage || "").slice(0, 500),
            createdAt: new Date().toISOString(),
        });
    } catch (err) {
        console.error("[AiQuotaHelper] Failed to record AI usage log:", err?.message || err);
        return null;
    }
};

module.exports = {
    getUtcPeriodKeys,
    checkAiQuota,
    recordAiUsage,
};
