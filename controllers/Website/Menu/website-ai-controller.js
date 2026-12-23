"use strict";

const {
    resolvePublicTenantContext,
    executeCustomerAiSearch,
    getCustomerAiRecommendations,
} = require("../../../utils/ai/aiCustomerService");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const sendTenantError = (res, ctx) =>
    res.status(ctx.errorStatus || 400).json({
        success: false,
        ...(ctx.errorCode ? { code: ctx.errorCode } : {}),
        message: ctx.errorMessage || "Unable to process AI request.",
    });

const handleAiSearch = (requireSubdomain) => async (req, res) => {
    try {
        const ctx = await resolvePublicTenantContext(req, {
            branchParam: req.params.branchId,
            ownerParam: req.params.ownerId || null,
            requireSubdomain,
        });
        if (ctx.errorStatus) return sendTenantError(res, ctx);

        const query = String(req.body?.query ?? req.query?.q ?? "").trim();
        if (!query) {
            return res.status(400).json({ success: false, message: "Search query is required." });
        }

        const language = String(req.body?.language || "English").trim() || "English";
        const result = await executeCustomerAiSearch({
            adminDb: ctx.adminDb,
            ownerDb: ctx.ownerDb,
            ownerId: ctx.owner.ownerid,
            branchIdNum: ctx.branchIdNum,
            query,
            language,
        });

        return res.status(200).json({
            success: true,
            branchId: ctx.branchIdNum,
            ...result,
        });
    } catch (error) {
        console.error("Customer AI search error:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error performing AI menu search"));
    }
};

const handleAiRecommendations = (requireSubdomain) => async (req, res) => {
    try {
        const ctx = await resolvePublicTenantContext(req, {
            branchParam: req.params.branchId,
            ownerParam: req.params.ownerId || null,
            requireSubdomain,
        });
        if (ctx.errorStatus) return sendTenantError(res, ctx);

        const result = await getCustomerAiRecommendations(ctx.ownerDb, {
            ownerId: ctx.owner.ownerid,
            branchIdNum: ctx.branchIdNum,
            cartItemIds: req.query?.itemIds || "",
            limit: req.query?.limit || 6,
        });

        return res.status(200).json({
            success: true,
            branchId: ctx.branchIdNum,
            ...result,
        });
    } catch (error) {
        console.error("Customer AI recommendations error:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching recommendations"));
    }
};

module.exports = {
    ai_search_website: handleAiSearch(true),
    ai_recommendations_website: handleAiRecommendations(true),
    ai_search_customer: handleAiSearch(false),
    ai_recommendations_customer: handleAiRecommendations(false),
};
