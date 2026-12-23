const mongoose = require("mongoose");
const Owner = require("../../../models/UserType/owner-model");
const BranchSchema = require("../../../models/Owner/Main/branch-model");
const IngredientSchema = require("../../../models/Owner/Inventory/ingredient-model");
const RecipeSchema = require("../../../models/Owner/Inventory/recipe-model");
const AiInsightSchema = require("../../../models/Owner/System/ai-insight-model");
const AiChatSessionSchema = require("../../../models/Owner/System/ai-chat-session-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
const { checkAiQuota, recordAiUsage } = require("../../../utils/ai/aiQuotaHelper");
const { generateAiCompletion } = require("../../../utils/ai/aiProviderClient");
const {
    selectRelevantToolsForPrompt,
    executeTenantTool,
    tool_get_review_and_crm_pulse,
} = require("../../../utils/ai/aiTenantTools");
const { runInsightsForOwner } = require("../../../utils/ai/aiForecastService");
const { getPosUpsellSuggestions, getKdsStationLoadAndPredictions } = require("../../../utils/ai/aiPosKdsService");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");
const { getNextSequence } = require("../../../utils/atomicCounterHelper");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const INSIGHT_REFRESH_COOLDOWN_MS = 30 * 1000;
const refreshCooldownMap = new Map();

const getModel = (db, name, schema, collectionName = null) => {
    if (db?.models?.[name]) return db.models[name];
    return collectionName ? db.model(name, schema, collectionName) : db.model(name, schema);
};

const findOwnerRecord = async (adminDb, rawOwnerId) => {
    const OwnerModel = adminDb.models?.Owner || Owner(adminDb);
    const candidate = String(rawOwnerId || "").trim();
    if (!candidate) return null;
    if (mongoose.Types.ObjectId.isValid(candidate)) {
        return OwnerModel.findById(candidate).select("_id ownerid dbName ownerfirstname ownerlastname").lean();
    }
    const num = Number(candidate);
    if (Number.isFinite(num) && num > 0) {
        return OwnerModel.findOne({ ownerid: num }).select("_id ownerid dbName ownerfirstname ownerlastname").lean();
    }
    return null;
};

const resolveActorMeta = (req) => {
    const isManager = req?.userType === "Manager" || Boolean(req?.user?.employeeid);
    return {
        userType: isManager ? "Manager" : "Owner",
        actorId: isManager ? String(req.user.employeeid) : String(req?.user?._id || req?.user?.ownerid || "owner"),
        numericActorId: isManager ? Number(req.user.employeeid) || null : Number(req?.user?.ownerid) || null,
    };
};

const resolveTenantDb = async (req, res, requiredPermission = null) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        res.status(500).json({ message: "Admin database connection unavailable." });
        return null;
    }

    const owner = await findOwnerRecord(adminDb, req.params.ownerId);
    if (!owner || !owner.dbName) {
        res.status(404).json({ message: "Owner not found" });
        return null;
    }

    const ownerDb = req.ownerDb || (await getDatabaseConnection(owner.dbName));

    if (requiredPermission) {
        const permError = await verifyManagerPermission(req, ownerDb, requiredPermission);
        if (permError) {
            res.status(permError.errorStatus).json({ message: permError.errorMessage });
            return null;
        }
    }

    return { adminDb, owner, ownerDb };
};

const parseBranchParam = (raw) => {
    if (raw === undefined || raw === null || raw === "" || String(raw).toLowerCase() === "all") {
        return 0;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

const buildStructuredCardsAndLinks = (toolResults = {}) => {
    const cards = [];
    const linkMap = new Map();
    const addLink = (label, path) => {
        if (label && path && !linkMap.has(path)) {
            linkMap.set(path, { label, path });
        }
    };

    const sales = toolResults.tool_get_sales_and_pnl_summary;
    if (sales) {
        cards.push(
            { label: "Net Revenue", value: `${sales.netRevenueAfterRefunds}`, hint: `${sales.activeOrdersCount} orders (${sales.periodDays}d)` },
            { label: "Avg Order Value", value: `${sales.averageOrderValue}`, hint: `Discounts: ${sales.discountPct}%` }
        );
        if (sales.recordedExpenses > 0) {
            cards.push({ label: "Est. Operating Net", value: `${sales.estimatedOperatingNet}`, hint: `Expenses: ${sales.recordedExpenses}` });
        }
        addLink("Profit & Loss Report", "/Report/ProfitAndLossReport");
        addLink("Revenue Report", "/Report/RevenueReport");
    }

    const inv = toolResults.tool_get_inventory_variance_and_wastage;
    if (inv) {
        cards.push({
            label: "Low Stock Alerts",
            value: `${inv.lowStockCount}`,
            hint: inv.lowStockItems?.[0] ? `Critical: ${inv.lowStockItems[0].ingredientname}` : "Stock levels healthy",
        });
        addLink("Low Stock Report", "/Report/LowStockReport");
        addLink("Wastage Report", "/Report/WastageReport");
        addLink("Create Purchase Order", "/Inventory/AddPurchase");
    }

    const menu = toolResults.tool_get_menu_engineering_matrix;
    if (menu) {
        cards.push({
            label: "Avg Dish Margin",
            value: `${menu.avgMarginPct}%`,
            hint: menu.topSellers?.[0] ? `Top: ${menu.topSellers[0].itemname}` : `${menu.activeMenuItemsCount} active items`,
        });
        addLink("Menu Engineering Report", "/Report/MenuEngineeringReport");
    }

    const ops = toolResults.tool_get_kitchen_and_table_ops;
    if (ops) {
        const firstStation = ops.kitchenStationAvgMins?.[0];
        if (firstStation) {
            cards.push({
                label: "Kitchen Prep Avg",
                value: `${firstStation.avgPrepMinutes}m`,
                hint: `${firstStation.station} (${firstStation.kotsMeasured} KOTs)`,
            });
        }
        addLink("Kitchen Speed Report", "/Report/KitchenSpeedReport");
        addLink("Day Close Report", "/Report/DayCloseReport");
    }

    const staff = toolResults.tool_get_staff_and_void_audit;
    if (staff) {
        addLink("Cancellation Report", "/Report/OrderCancellationReport");
        addLink("Staff Performance", "/Report/StaffPerformanceReport");
    }

    const crm = toolResults.tool_get_review_and_crm_pulse;
    if (crm) {
        cards.push({
            label: "Avg Guest Rating",
            value: `${crm.averageRating || 0}★`,
            hint: `${crm.repeatCustomers} repeat guests`,
        });
        addLink("Guest Reviews", "/Report/Review");
    }

    return {
        cards: cards.slice(0, 6),
        deepLinks: Array.from(linkMap.values()).slice(0, 5),
    };
};

const safeParseJson = (rawText) => {
    const cleaned = String(rawText || "")
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "");
    try {
        return JSON.parse(cleaned);
    } catch {
        return null;
    }
};

/**
 * Returns whether the Owner's AI module is active, provider health, and monthly/daily quota status.
 */
const get_owner_ai_status = async (req, res) => {
    try {
        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable." });
        }

        const owner = await findOwnerRecord(adminDb, req.params.ownerId);
        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }

        const quotaCheck = await checkAiQuota({
            reqOrDb: adminDb,
            ownerId: owner.ownerid,
        });

        return res.status(200).json({
            enabled: true,
            providerReady: quotaCheck.allowed,
            provider: quotaCheck.config?.provider || null,
            model: quotaCheck.config?.chatModel || null,
            quota: quotaCheck.quota || null,
            ...(quotaCheck.allowed ? {} : { message: quotaCheck.message }),
        });
    } catch (error) {
        console.error("Error retrieving owner AI status:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error retrieving AI status"));
    }
};

/**
 * POST /Owner/AI/Chat/:ownerId
 * Runs grounded Operations Copilot with read-only tenant tools and stores chat history.
 */
const chat_with_copilot = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "use_ai_copilot");
        if (!resolved) return;
        const { adminDb, owner, ownerDb } = resolved;

        const message = String(req.body?.message || "").trim();
        if (!message) {
            return res.status(400).json({ message: "Please enter a question for SavoryOps AI Copilot." });
        }

        const branchId = parseBranchParam(req.body?.branchId ?? req.body?.selectedBranch);
        const fiscalYearId = Number(req.body?.fiscalYearId ?? req.body?.selectedFiscalYear) || null;
        const days = Math.min(180, Math.max(1, Number(req.body?.days) || 30));
        const language = String(req.body?.language || "English").trim() || "English";
        const actor = resolveActorMeta(req);

        const quotaCheck = await checkAiQuota({
            reqOrDb: adminDb,
            ownerId: owner.ownerid,
        });
        if (!quotaCheck.allowed) {
            await recordAiUsage({
                reqOrDb: adminDb,
                ownerId: owner.ownerid,
                branchId: branchId || null,
                actorType: actor.userType,
                actorId: actor.numericActorId,
                feature: "copilot_chat",
                status: quotaCheck.statusCode === 429 ? "quota_blocked" : "error",
                errorMessage: quotaCheck.message,
            });
            return res.status(quotaCheck.statusCode || 429).json({
                message: quotaCheck.message,
                quota: quotaCheck.quota || null,
            });
        }

        const AiChatSessionModel = getModel(ownerDb, "AiChatSession", AiChatSessionSchema);
        let session = null;
        if (req.body?.sessionId) {
            session = await AiChatSessionModel.findOne({
                ownerid: owner.ownerid,
                sessionid: Number(req.body.sessionId),
                userType: actor.userType,
                actorId: actor.actorId,
            });
        }

        const toolNames = selectRelevantToolsForPrompt(message);
        const toolResults = {};
        for (const toolName of toolNames) {
            toolResults[toolName] = await executeTenantTool(
                toolName,
                ownerDb,
                { ownerId: owner.ownerid, branchId, fiscalYearId, days },
                { days }
            );
        }

        const branchLabel = branchId > 0 ? `Branch #${branchId}` : "All Branches";
        const recentHistory = (session?.messages || [])
            .slice(-6)
            .map((m) => ({ role: m.role, content: m.content }));

        const systemPrompt = [
            "You are SavoryOps AI Operations Copilot for restaurant owners and managers.",
            `Respond concisely, practically, and clearly in ${language}.`,
            "Strict grounding rules:",
            "1. Use ONLY numbers and entities verified inside TENANT_TOOL_DATA JSON below.",
            "2. Never invent metrics, dish names, currencies, or customer PII. If a metric is 0 or absent, state that clearly.",
            "3. Highlight concrete next actions using bullet points and plain numbers.",
            `Active Context: Scope=${branchLabel}, Window=${days} days.`,
            `TENANT_TOOL_DATA:\n${JSON.stringify(toolResults)}`,
        ].join("\n\n");

        let aiResult;
        try {
            aiResult = await generateAiCompletion({
                reqOrDb: adminDb,
                systemPrompt,
                messages: [...recentHistory, { role: "user", content: message }],
                useReasoningModel: false,
            });
        } catch (llmError) {
            await recordAiUsage({
                reqOrDb: adminDb,
                ownerId: owner.ownerid,
                branchId: branchId || null,
                actorType: actor.userType,
                actorId: actor.numericActorId,
                feature: "copilot_chat",
                provider: quotaCheck.config?.provider,
                model: quotaCheck.config?.chatModel,
                status: "error",
                errorMessage: llmError?.message || "LLM generation failed",
            });
            throw llmError;
        }

        await recordAiUsage({
            reqOrDb: adminDb,
            ownerId: owner.ownerid,
            branchId: branchId || null,
            actorType: actor.userType,
            actorId: actor.numericActorId,
            feature: "copilot_chat",
            provider: aiResult.provider,
            model: aiResult.model,
            usage: aiResult.usage,
            latencyMs: aiResult.latencyMs,
            status: "success",
        });

        const { cards, deepLinks } = buildStructuredCardsAndLinks(toolResults);
        const nowIso = new Date().toISOString();
        const userEntry = { role: "user", content: message, toolsCalled: [], cards: null, deepLinks: [], createdAt: nowIso };
        const assistantEntry = {
            role: "assistant",
            content: aiResult.text || "I analyzed your store metrics.",
            toolsCalled: toolNames,
            cards,
            deepLinks,
            createdAt: nowIso,
        };

        if (!session) {
            const sessionid = await getNextSequence(ownerDb, "aichatsession_id", {
                seedModel: AiChatSessionModel,
                seedField: "sessionid",
            });
            session = await AiChatSessionModel.create({
                sessionid,
                ownerid: owner.ownerid,
                userType: actor.userType,
                actorId: actor.actorId,
                branchid: branchId,
                fiscalyearid: fiscalYearId,
                title: message.slice(0, 72),
                messages: [userEntry, assistantEntry],
                createdAt: nowIso,
                updatedAt: nowIso,
            });
        } else {
            session.messages.push(userEntry, assistantEntry);
            if (session.messages.length > 40) {
                session.messages = session.messages.slice(-40);
            }
            session.updatedAt = nowIso;
            await session.save();
        }

        const latestQuota = await checkAiQuota({ reqOrDb: adminDb, ownerId: owner.ownerid });

        return res.status(200).json({
            sessionId: session.sessionid,
            title: session.title,
            reply: assistantEntry.content,
            toolsCalled: toolNames,
            cards,
            deepLinks,
            usage: aiResult.usage,
            model: aiResult.model,
            quota: latestQuota.quota || null,
        });
    } catch (error) {
        console.error("AI Copilot chat error:", error);
        const status = Number(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
            ? error.statusCode
            : 500;
        return res.status(status).json(getPublicErrorPayload(error, error?.message || "Failed to generate AI response"));
    }
};

/**
 * GET /Owner/AI/Sessions/:ownerId
 */
const list_chat_sessions = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "view_ai_copilot");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;
        const actor = resolveActorMeta(req);

        const AiChatSessionModel = getModel(ownerDb, "AiChatSession", AiChatSessionSchema);
        const sessions = await AiChatSessionModel.find({
            ownerid: owner.ownerid,
            userType: actor.userType,
            actorId: actor.actorId,
        })
            .select("sessionid title branchid updatedAt createdAt")
            .sort({ updatedAt: -1 })
            .limit(25)
            .lean();

        return res.status(200).json({ sessions });
    } catch (error) {
        console.error("Error listing AI chat sessions:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error listing AI chat sessions"));
    }
};

/**
 * GET /Owner/AI/Session/:ownerId/:sessionId
 */
const get_chat_session = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "view_ai_copilot");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;
        const actor = resolveActorMeta(req);

        const AiChatSessionModel = getModel(ownerDb, "AiChatSession", AiChatSessionSchema);
        const session = await AiChatSessionModel.findOne({
            ownerid: owner.ownerid,
            sessionid: Number(req.params.sessionId),
            userType: actor.userType,
            actorId: actor.actorId,
        }).lean();

        if (!session) {
            return res.status(404).json({ message: "Chat session not found" });
        }

        return res.status(200).json({ session });
    } catch (error) {
        console.error("Error fetching AI chat session:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching AI chat session"));
    }
};

/**
 * DELETE /Owner/AI/Session/:ownerId/:sessionId
 */
const delete_chat_session = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "use_ai_copilot");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;
        const actor = resolveActorMeta(req);

        const AiChatSessionModel = getModel(ownerDb, "AiChatSession", AiChatSessionSchema);
        const deleted = await AiChatSessionModel.findOneAndDelete({
            ownerid: owner.ownerid,
            sessionid: Number(req.params.sessionId),
            userType: actor.userType,
            actorId: actor.actorId,
        }).lean();

        if (!deleted) {
            return res.status(404).json({ message: "Chat session not found" });
        }

        return res.status(200).json({ deleted: true, sessionId: deleted.sessionid });
    } catch (error) {
        console.error("Error deleting AI chat session:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error deleting AI chat session"));
    }
};

const SEVERITY_WEIGHT = { critical: 0, warning: 1, opportunity: 2, info: 3 };

/**
 * GET /Owner/AI/Insights/:ownerId/:selectedBranch
 */
const get_owner_insights = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "view_ai_insights");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const branchId = parseBranchParam(req.params.selectedBranch);
        const fiscalYearId = Number(req.query?.fiscalYearId) || null;
        const statusFilter = String(req.query?.status || "active").trim();
        const typeFilter = String(req.query?.insightType || "").trim();

        const AiInsightModel = getModel(ownerDb, "AiInsight", AiInsightSchema);

        const query = { ownerid: owner.ownerid };
        if (branchId > 0) query.branchid = branchId;
        if (statusFilter && statusFilter !== "all") query.status = statusFilter;
        if (typeFilter && typeFilter !== "all") query.insightType = typeFilter;

        let insights = await AiInsightModel.find(query).lean();

        // Auto-seed initial deterministic insights on first visit if none exist at all for scope
        if (insights.length === 0 && (statusFilter === "active" || statusFilter === "all") && !typeFilter) {
            const existingTotal = await AiInsightModel.countDocuments({
                ownerid: owner.ownerid,
                ...(branchId > 0 ? { branchid: branchId } : {}),
            });
            if (existingTotal === 0) {
                await runInsightsForOwner(ownerDb, { ownerId: owner.ownerid, branchId, fiscalYearId });
                insights = await AiInsightModel.find(query).lean();
            }
        }

        insights.sort((a, b) => {
            const sevDiff = (SEVERITY_WEIGHT[a.severity] ?? 9) - (SEVERITY_WEIGHT[b.severity] ?? 9);
            if (sevDiff !== 0) return sevDiff;
            return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
        });

        const counts = insights.reduce(
            (acc, row) => {
                acc.total += 1;
                acc[row.insightType] = (acc[row.insightType] || 0) + 1;
                if (row.severity === "critical") acc.critical += 1;
                return acc;
            },
            { total: 0, critical: 0 }
        );

        return res.status(200).json({
            branchId,
            counts,
            insights,
        });
    } catch (error) {
        console.error("Error fetching AI insights:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching AI insights"));
    }
};

/**
 * POST /Owner/AI/RefreshInsights/:ownerId/:selectedBranch
 */
const refresh_owner_insights = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "manage_ai_insights");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const branchId = parseBranchParam(req.params.selectedBranch);
        const fiscalYearId = Number(req.body?.fiscalYearId ?? req.query?.fiscalYearId) || null;
        const cooldownKey = `${owner.ownerid}:${branchId}`;
        const lastRun = refreshCooldownMap.get(cooldownKey) || 0;
        const elapsed = Date.now() - lastRun;

        if (elapsed < INSIGHT_REFRESH_COOLDOWN_MS && req.body?.skipCooldown !== true) {
            const waitSec = Math.ceil((INSIGHT_REFRESH_COOLDOWN_MS - elapsed) / 1000);
            return res.status(429).json({
                message: `Insights were refreshed moments ago. Please wait ${waitSec}s before refreshing again.`,
            });
        }

        refreshCooldownMap.set(cooldownKey, Date.now());
        const result = await runInsightsForOwner(ownerDb, {
            ownerId: owner.ownerid,
            branchId,
            fiscalYearId,
        });

        return res.status(200).json({
            refreshed: true,
            ...result,
        });
    } catch (error) {
        console.error("Error refreshing AI insights:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error refreshing AI insights"));
    }
};

/**
 * PUT /Owner/AI/UpdateInsightStatus/:ownerId/:insightId
 */
const update_insight_status = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "manage_ai_insights");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const nextStatus = String(req.body?.status || "").trim().toLowerCase();
        if (!["active", "acknowledged", "applied", "dismissed"].includes(nextStatus)) {
            return res.status(400).json({ message: "Invalid status. Use active, acknowledged, applied, or dismissed." });
        }

        const AiInsightModel = getModel(ownerDb, "AiInsight", AiInsightSchema);
        const updated = await AiInsightModel.findOneAndUpdate(
            { ownerid: owner.ownerid, insightid: Number(req.params.insightId) },
            { $set: { status: nextStatus, updatedAt: new Date().toISOString() } },
            { new: true }
        ).lean();

        if (!updated) {
            return res.status(404).json({ message: "AI insight not found" });
        }

        return res.status(200).json({ insight: updated });
    } catch (error) {
        console.error("Error updating AI insight status:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating AI insight status"));
    }
};

/**
 * POST /Owner/AI/DraftPurchaseOrderFromInsight/:ownerId/:insightId
 * Returns an AddPurchase-compatible prefill payload built from live ingredient data & forecast quantities.
 */
const draft_purchase_from_insight = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "view_ai_insights");
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const AiInsightModel = getModel(ownerDb, "AiInsight", AiInsightSchema);
        const IngredientModel = getModel(ownerDb, "Ingredient", IngredientSchema);
        const BranchModel = getModel(ownerDb, "Branch", BranchSchema, "branches");

        const insight = await AiInsightModel.findOne({
            ownerid: owner.ownerid,
            insightid: Number(req.params.insightId),
        }).lean();

        if (!insight) {
            return res.status(404).json({ message: "AI insight not found" });
        }
        if (insight.insightType !== "REORDER_SUGGESTION") {
            return res.status(400).json({ message: "Only REORDER_SUGGESTION insights can generate a Purchase Order draft." });
        }

        const suggestedItems = Array.isArray(insight.actionPayload?.suggestedItems)
            ? insight.actionPayload.suggestedItems
            : [];
        const ingIds = suggestedItems.map((s) => Number(s.ingredientid)).filter(Boolean);

        const [branchDoc, ingredientDocs] = await Promise.all([
            BranchModel.findOne({ ownerid: owner.ownerid, branchid: Number(insight.branchid) })
                .select("branchid branchname decimal")
                .lean(),
            IngredientModel.find({ ownerid: owner.ownerid, ingredientid: { $in: ingIds }, status: true })
                .select("ingredientid ingredientname baseunit branchstocks conversions")
                .lean(),
        ]);

        const ingMap = new Map(ingredientDocs.map((d) => [Number(d.ingredientid), d]));
        const decimals = branchDoc?.decimal != null ? Number(branchDoc.decimal) : 2;
        const factor = Math.pow(10, decimals);

        const poItems = suggestedItems
            .map((row) => {
                const ing = ingMap.get(Number(row.ingredientid));
                if (!ing) return null;
                const brStock = (ing.branchstocks || []).find((b) => Number(b.branchid) === Number(insight.branchid));
                const qty = Math.max(1, Number(row.recommendedOrderQty) || 1);
                const unitCost = Number(brStock?.costperbaseunit ?? row.estimatedUnitCost ?? 0);
                return {
                    ingredientid: Number(ing.ingredientid),
                    ingredientname: ing.ingredientname,
                    purchaseunit: ing.baseunit || row.baseunit || "",
                    conversionfactor: 1,
                    purchaseqty: qty,
                    baseunitqty: qty,
                    unitcost: unitCost,
                    totalcost: Math.round(qty * unitCost * factor) / factor,
                };
            })
            .filter(Boolean);

        return res.status(200).json({
            insightId: insight.insightid,
            prefillPurchase: {
                branchid: Number(insight.branchid),
                branchname: branchDoc?.branchname || insight.branchname || "",
                notes: `AI Forecast Reorder Draft (#${insight.insightid}) — ${insight.validForDate}`,
                items: poItems,
            },
        });
    } catch (error) {
        console.error("Error drafting PO from AI insight:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error creating purchase order draft"));
    }
};

/**
 * POST /Owner/AI/GenerateMenuContent/:ownerId
 * Generates appetizing menu descriptions, dietary highlights, and tags for AddItem / EditItem.
 */
const generate_menu_content = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "use_ai_copilot");
        if (!resolved) return;
        const { adminDb, owner, ownerDb } = resolved;

        const itemName = String(req.body?.itemName || "").trim();
        if (!itemName) {
            return res.status(400).json({ message: "Item name is required to generate description." });
        }

        const itemType = String(req.body?.itemType || "Veg").trim();
        const categoryName = String(req.body?.categoryName || "").trim();
        const menuName = String(req.body?.menuName || "").trim();
        const preparationTime = String(req.body?.preparationTime || "").trim();
        const language = String(req.body?.language || "English").trim() || "English";
        const itemId = Number(req.body?.itemId) || null;
        const actor = resolveActorMeta(req);

        const quotaCheck = await checkAiQuota({ reqOrDb: adminDb, ownerId: owner.ownerid });
        if (!quotaCheck.allowed) {
            return res.status(quotaCheck.statusCode || 429).json({
                message: quotaCheck.message,
                quota: quotaCheck.quota || null,
            });
        }

        let recipeIngredients = [];
        if (itemId) {
            const RecipeModel = getModel(ownerDb, "Recipe", RecipeSchema);
            const recipe = await RecipeModel.findOne({ ownerid: owner.ownerid, itemid: itemId, status: true })
                .select("ingredients.ingredientname")
                .lean();
            if (recipe?.ingredients?.length) {
                recipeIngredients = recipe.ingredients.map((i) => i.ingredientname).filter(Boolean).slice(0, 8);
            }
        }

        const systemPrompt = [
            `You are a restaurant menu copywriter. Write in ${language}.`,
            "Return ONLY valid JSON with fields: {\"description\": string, \"shortTagline\": string, \"suggestedTags\": string[]}.",
            "Keep `description` appetizing, clear, and between 20 and 45 words suitable for digital menus and QR ordering.",
            "Do not invent secret allergens or false claims not implied by the item info.",
        ].join("\n");

        const userPrompt = [
            `Dish Name: ${itemName}`,
            `Dietary Type: ${itemType}`,
            categoryName ? `Category: ${categoryName}` : "",
            menuName ? `Menu: ${menuName}` : "",
            preparationTime ? `Prep Time: ${preparationTime} mins` : "",
            recipeIngredients.length ? `Key Ingredients: ${recipeIngredients.join(", ")}` : "",
        ]
            .filter(Boolean)
            .join("\n");

        const aiResult = await generateAiCompletion({
            reqOrDb: adminDb,
            systemPrompt,
            userPrompt,
            maxTokens: 350,
            useReasoningModel: false,
        });

        await recordAiUsage({
            reqOrDb: adminDb,
            ownerId: owner.ownerid,
            actorType: actor.userType,
            actorId: actor.numericActorId,
            feature: "menu_copy",
            provider: aiResult.provider,
            model: aiResult.model,
            usage: aiResult.usage,
            latencyMs: aiResult.latencyMs,
            status: "success",
        });

        const parsed = safeParseJson(aiResult.text);
        const description = String(parsed?.description || aiResult.text || "").trim();
        const shortTagline = String(parsed?.shortTagline || "").trim();
        const suggestedTags = Array.isArray(parsed?.suggestedTags) ? parsed.suggestedTags.slice(0, 5) : [];

        return res.status(200).json({
            description,
            shortTagline,
            suggestedTags,
            usage: aiResult.usage,
            model: aiResult.model,
        });
    } catch (error) {
        console.error("AI generate menu content error:", error);
        const status = Number(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
            ? error.statusCode
            : 500;
        return res.status(status).json(getPublicErrorPayload(error, error?.message || "Failed to generate menu description"));
    }
};

/**
 * POST /Owner/AI/GenerateCampaignCopy/:ownerId
 * Generates ready-to-send marketing copy + coupon ideas grounded in anonymized CRM stats.
 */
const generate_campaign_copy = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, "use_ai_copilot");
        if (!resolved) return;
        const { adminDb, owner, ownerDb } = resolved;

        const goal = String(req.body?.goal || "weekend_boost").trim();
        const offerSummary = String(req.body?.offerSummary || "").trim();
        const language = String(req.body?.language || "English").trim() || "English";
        const branchId = parseBranchParam(req.body?.branchId);
        const actor = resolveActorMeta(req);

        const quotaCheck = await checkAiQuota({ reqOrDb: adminDb, ownerId: owner.ownerid });
        if (!quotaCheck.allowed) {
            return res.status(quotaCheck.statusCode || 429).json({
                message: quotaCheck.message,
                quota: quotaCheck.quota || null,
            });
        }

        const crmPulse = await tool_get_review_and_crm_pulse(ownerDb, { ownerId: owner.ownerid, branchId });

        const systemPrompt = [
            `You are a restaurant growth marketer. Write concise, high-converting copy in ${language}.`,
            "Return ONLY valid JSON with keys:",
            '{"campaignTitle": string, "suggestedCouponCode": string, "whatsappMessage": string, "pushTitle": string, "pushBody": string, "emailSubject": string, "emailBody": string}',
        ].join("\n");

        const userPrompt = [
            `Campaign Goal: ${goal}`,
            offerSummary ? `Offer Details: ${offerSummary}` : "Suggest a compelling dine-in or online ordering offer.",
            `Anonymized Store Pulse: ${crmPulse.activeOrderingCustomers} active guests, ${crmPulse.repeatCustomers} repeat guests, ${crmPulse.vipCustomers5PlusOrders} VIP guests, avg rating ${crmPulse.averageRating || "N/A"}.`,
        ].join("\n");

        const aiResult = await generateAiCompletion({
            reqOrDb: adminDb,
            systemPrompt,
            userPrompt,
            maxTokens: 600,
            useReasoningModel: false,
        });

        await recordAiUsage({
            reqOrDb: adminDb,
            ownerId: owner.ownerid,
            branchId: branchId || null,
            actorType: actor.userType,
            actorId: actor.numericActorId,
            feature: "campaign_copy",
            provider: aiResult.provider,
            model: aiResult.model,
            usage: aiResult.usage,
            latencyMs: aiResult.latencyMs,
            status: "success",
        });

        const parsed = safeParseJson(aiResult.text) || {};
        return res.status(200).json({
            campaignTitle: parsed.campaignTitle || "Weekend Special Offer",
            suggestedCouponCode: parsed.suggestedCouponCode || "SAVE15",
            whatsappMessage: parsed.whatsappMessage || aiResult.text || "",
            pushTitle: parsed.pushTitle || parsed.campaignTitle || "Special Offer Today",
            pushBody: parsed.pushBody || offerSummary || "Order your favorites today and save!",
            emailSubject: parsed.emailSubject || parsed.campaignTitle || "A special treat awaits you",
            emailBody: parsed.emailBody || parsed.whatsappMessage || aiResult.text || "",
            usage: aiResult.usage,
            model: aiResult.model,
        });
    } catch (error) {
        console.error("AI generate campaign copy error:", error);
        const status = Number(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
            ? error.statusCode
            : 500;
        return res.status(status).json(getPublicErrorPayload(error, error?.message || "Failed to generate campaign copy"));
    }
};

/**
 * GET /Owner/AI/PosUpsells/:ownerId/:branchId
 * GET /Employee/Home/AiUpsells/:ownerId/:branchId
 * Zero-latency companion item pairings for POS, Waiter, and Cashier carts.
 */
const get_pos_upsells = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, null);
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const branchId = Number(req.params.branchId);
        if (!Number.isFinite(branchId) || branchId <= 0) {
            return res.status(400).json({ message: "Valid branchId is required." });
        }

        const result = await getPosUpsellSuggestions(ownerDb, {
            ownerId: owner.ownerid,
            branchId,
            cartItemIds: req.query?.itemIds || "",
            limit: req.query?.limit || 6,
        });

        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching POS AI upsells:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching AI upsell suggestions"));
    }
};

/**
 * GET /Employee/Kitchen/HeadChef/AiKdsLoad/:ownerId/:branchId
 * Zero-latency KDS station queue wait predictions & least-busy Chef workload breakdown.
 */
const get_kds_station_load = async (req, res) => {
    try {
        const resolved = await resolveTenantDb(req, res, null);
        if (!resolved) return;
        const { owner, ownerDb } = resolved;

        const branchId = Number(req.params.branchId);
        if (!Number.isFinite(branchId) || branchId <= 0) {
            return res.status(400).json({ message: "Valid branchId is required." });
        }

        const result = await getKdsStationLoadAndPredictions(ownerDb, {
            ownerId: owner.ownerid,
            branchId,
        });

        return res.status(200).json(result);
    } catch (error) {
        console.error("Error fetching KDS AI station load:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching KDS station predictions"));
    }
};

module.exports = {
    get_owner_ai_status,
    chat_with_copilot,
    list_chat_sessions,
    get_chat_session,
    delete_chat_session,
    get_owner_insights,
    refresh_owner_insights,
    update_insight_status,
    draft_purchase_from_insight,
    generate_menu_content,
    generate_campaign_copy,
    get_pos_upsells,
    get_kds_station_load,
};
