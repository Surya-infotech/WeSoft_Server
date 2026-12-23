const express = require("express");
const aiRouterOwner = express.Router();
const aiController = require("../../controllers/OwnerPanel/AI/ai-controller");
const authmiddleware = require("../../src/auth");
const roleMiddleware = require("../../middlewares/roleMiddleware");
const { requireTenantOwnership } = require("../../middlewares/tenantMiddleware");
const { requireModule } = require("../../middlewares/moduleMiddleware");
const { strictAiLimiter } = require("../../middlewares/securityMiddleware");

const requireAiModule = requireModule("aiassistant");
const ownerAiGuard = [roleMiddleware, authmiddleware.authmiddleware, requireTenantOwnership, requireAiModule];

aiRouterOwner.get("/Status/:ownerId", ...ownerAiGuard, aiController.get_owner_ai_status);

// Copilot chat & history
aiRouterOwner.post("/Chat/:ownerId", ...ownerAiGuard, strictAiLimiter, aiController.chat_with_copilot);
aiRouterOwner.get("/Sessions/:ownerId", ...ownerAiGuard, aiController.list_chat_sessions);
aiRouterOwner.get("/Session/:ownerId/:sessionId", ...ownerAiGuard, aiController.get_chat_session);
aiRouterOwner.delete("/Session/:ownerId/:sessionId", ...ownerAiGuard, aiController.delete_chat_session);

// Insights, demand forecast, anomalies & PO draft prefill
aiRouterOwner.get("/Insights/:ownerId/:selectedBranch", ...ownerAiGuard, aiController.get_owner_insights);
aiRouterOwner.post("/RefreshInsights/:ownerId/:selectedBranch", ...ownerAiGuard, strictAiLimiter, aiController.refresh_owner_insights);
aiRouterOwner.put("/UpdateInsightStatus/:ownerId/:insightId", ...ownerAiGuard, aiController.update_insight_status);
aiRouterOwner.post("/DraftPurchaseOrderFromInsight/:ownerId/:insightId", ...ownerAiGuard, aiController.draft_purchase_from_insight);

// Generative copywriting helpers (Menu & Marketing)
aiRouterOwner.post("/GenerateMenuContent/:ownerId", ...ownerAiGuard, strictAiLimiter, aiController.generate_menu_content);
aiRouterOwner.post("/GenerateCampaignCopy/:ownerId", ...ownerAiGuard, strictAiLimiter, aiController.generate_campaign_copy);

// Zero-latency POS Upsells
aiRouterOwner.get("/PosUpsells/:ownerId/:branchId", ...ownerAiGuard, aiController.get_pos_upsells);

module.exports = aiRouterOwner;
