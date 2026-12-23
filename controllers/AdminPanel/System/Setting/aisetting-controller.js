const AiSetting = require("../../../../models/AdminPanel/System/Setting/ai-setting-model");
const AiUsageLog = require("../../../../models/AdminPanel/System/ai-usage-log-model");
const Owner = require("../../../../models/UserType/owner-model");
const { logAuditEvent } = require("../../../../utils/auditLogger");
const {
    encryptSecret,
    decryptSecret,
    maskSecret,
    isMaskedSecret,
} = require("../../../../utils/cryptoSecretHelper");
const {
    DEFAULT_GEMINI_CHAT_MODEL,
    DEFAULT_GEMINI_REASONING_MODEL,
    normalizeGeminiModelId,
    generateAiCompletion,
} = require("../../../../utils/ai/aiProviderClient");
const { getUtcPeriodKeys } = require("../../../../utils/ai/aiQuotaHelper");
const { getPublicErrorPayload } = require("../../../../middlewares/securityMiddleware");

const resolveUpdatedSecret = (existingStored, incomingVal) => {
    if (incomingVal === undefined) return existingStored || "";
    const trimmed = String(incomingVal).trim();
    if (!trimmed) return "";
    if (isMaskedSecret(trimmed)) return existingStored || "";
    return encryptSecret(trimmed);
};

const resolveCandidateSecret = (existingStored, incomingVal) => {
    if (incomingVal === undefined || incomingVal === null) {
        return decryptSecret(existingStored || "");
    }
    const trimmed = String(incomingVal).trim();
    if (!trimmed || isMaskedSecret(trimmed)) {
        return decryptSecret(existingStored || "");
    }
    return trimmed;
};

const sanitizeAiSettingResponse = (doc) => {
    const plain = doc?.toObject ? doc.toObject() : { ...(doc || {}) };
    const gemini = plain.gemini || {};
    const openai = plain.openai || {};

    const geminiMasked = maskSecret(gemini.apiKey || "");
    const openaiMasked = maskSecret(openai.apiKey || "");

    return {
        _id: plain._id,
        activeProvider: plain.activeProvider || "gemini",
        gemini: {
            apiKey: geminiMasked,
            chatModel: normalizeGeminiModelId(gemini.chatModel, DEFAULT_GEMINI_CHAT_MODEL),
            reasoningModel: normalizeGeminiModelId(gemini.reasoningModel, DEFAULT_GEMINI_REASONING_MODEL),
            status: Boolean(gemini.status),
            hasApiKey: Boolean(geminiMasked),
        },
        openai: {
            apiKey: openaiMasked,
            chatModel: openai.chatModel || "gpt-4o-mini",
            reasoningModel: openai.reasoningModel || "gpt-4o",
            status: Boolean(openai.status),
            hasApiKey: Boolean(openaiMasked),
        },
        defaultMonthlyQueryLimit: plain.defaultMonthlyQueryLimit ?? 500,
        dailyTokenCapPerOwner: plain.dailyTokenCapPerOwner ?? 100000,
        maxTokensPerResponse: plain.maxTokensPerResponse ?? 1200,
        temperature: plain.temperature ?? 0.2,
        enableNightlyForecastCron: plain.enableNightlyForecastCron ?? true,
        cronHourUtc: plain.cronHourUtc ?? 2,
        updatedBy: plain.updatedBy || "",
        createdAt: plain.createdAt || null,
        updatedAt: plain.updatedAt || null,
    };
};

const get_ai_setting = async (req, res) => {
    try {
        const AiSettingModel = AiSetting(req.db);
        let setting = await AiSettingModel.findOne();
        if (!setting) {
            setting = new AiSettingModel();
            await setting.save();
        } else if (setting.gemini) {
            const migratedChat = normalizeGeminiModelId(setting.gemini.chatModel, DEFAULT_GEMINI_CHAT_MODEL);
            const migratedReasoning = normalizeGeminiModelId(
                setting.gemini.reasoningModel,
                DEFAULT_GEMINI_REASONING_MODEL
            );
            if (
                migratedChat !== setting.gemini.chatModel ||
                migratedReasoning !== setting.gemini.reasoningModel
            ) {
                setting.gemini.chatModel = migratedChat;
                setting.gemini.reasoningModel = migratedReasoning;
                setting.markModified?.("gemini");
                await setting.save();
            }
        }
        return res.status(200).json(sanitizeAiSettingResponse(setting));
    } catch (error) {
        console.error("Error retrieving AI settings:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error retrieving AI settings"));
    }
};

const update_ai_setting = async (req, res) => {
    try {
        const {
            activeProvider,
            provider,
            gemini,
            openai,
            apiKey,
            chatModel,
            model,
            reasoningModel,
            status,
            defaultMonthlyQueryLimit,
            dailyTokenCapPerOwner,
            maxTokensPerResponse,
            temperature,
            enableNightlyForecastCron,
            cronHourUtc,
        } = req.body || {};

        const AiSettingModel = AiSetting(req.db);
        let setting = await AiSettingModel.findOne();
        if (!setting) {
            setting = new AiSettingModel();
        }

        if (activeProvider !== undefined || provider !== undefined) {
            const nextProvider = String(activeProvider ?? provider).trim().toLowerCase();
            if (!["gemini", "openai"].includes(nextProvider)) {
                return res.status(400).json({ message: "Unsupported AI provider. Choose gemini or openai." });
            }
            setting.activeProvider = nextProvider;
        }

        const targetProvider = setting.activeProvider || "gemini";

        if (gemini || targetProvider === "gemini") {
            const incomingGeminiKey = gemini?.apiKey !== undefined
                ? gemini.apiKey
                : (targetProvider === "gemini" ? apiKey : undefined);
            const incomingChatModel = gemini?.chatModel ?? (targetProvider === "gemini" ? (chatModel ?? model) : undefined);
            const incomingReasoningModel = gemini?.reasoningModel ?? (targetProvider === "gemini" ? reasoningModel : undefined);
            const incomingStatus = gemini?.status !== undefined
                ? Boolean(gemini.status)
                : (status !== undefined && targetProvider === "gemini" ? Boolean(status) : Boolean(setting.gemini?.status));

            setting.gemini = {
                apiKey: resolveUpdatedSecret(setting.gemini?.apiKey, incomingGeminiKey),
                chatModel: normalizeGeminiModelId(
                    incomingChatModel ?? setting.gemini?.chatModel,
                    DEFAULT_GEMINI_CHAT_MODEL
                ),
                reasoningModel: normalizeGeminiModelId(
                    incomingReasoningModel ?? setting.gemini?.reasoningModel,
                    DEFAULT_GEMINI_REASONING_MODEL
                ),
                status: incomingStatus,
            };
        }

        if (openai || targetProvider === "openai") {
            const incomingOpenAiKey = openai?.apiKey !== undefined
                ? openai.apiKey
                : (targetProvider === "openai" ? apiKey : undefined);
            const incomingChatModel = openai?.chatModel ?? (targetProvider === "openai" ? (chatModel ?? model) : undefined);
            const incomingReasoningModel = openai?.reasoningModel ?? (targetProvider === "openai" ? reasoningModel : undefined);
            const incomingStatus = openai?.status !== undefined
                ? Boolean(openai.status)
                : (status !== undefined && targetProvider === "openai" ? Boolean(status) : Boolean(setting.openai?.status));

            setting.openai = {
                apiKey: resolveUpdatedSecret(setting.openai?.apiKey, incomingOpenAiKey),
                chatModel: String(incomingChatModel ?? setting.openai?.chatModel ?? "gpt-4o-mini").trim() || "gpt-4o-mini",
                reasoningModel: String(incomingReasoningModel ?? setting.openai?.reasoningModel ?? "gpt-4o").trim() || "gpt-4o",
                status: incomingStatus,
            };
        }

        if (defaultMonthlyQueryLimit !== undefined) {
            const val = Number(defaultMonthlyQueryLimit);
            if (!Number.isFinite(val) || val < 0) {
                return res.status(400).json({ message: "defaultMonthlyQueryLimit must be a non-negative number." });
            }
            setting.defaultMonthlyQueryLimit = Math.floor(val);
        }

        if (dailyTokenCapPerOwner !== undefined) {
            const val = Number(dailyTokenCapPerOwner);
            if (!Number.isFinite(val) || val < 0) {
                return res.status(400).json({ message: "dailyTokenCapPerOwner must be a non-negative number." });
            }
            setting.dailyTokenCapPerOwner = Math.floor(val);
        }

        if (maxTokensPerResponse !== undefined) {
            const val = Number(maxTokensPerResponse);
            if (!Number.isFinite(val) || val < 64) {
                return res.status(400).json({ message: "maxTokensPerResponse must be at least 64." });
            }
            setting.maxTokensPerResponse = Math.floor(val);
        }

        if (temperature !== undefined) {
            const val = Number(temperature);
            if (!Number.isFinite(val) || val < 0 || val > 2) {
                return res.status(400).json({ message: "temperature must be between 0 and 2." });
            }
            setting.temperature = val;
        }

        if (enableNightlyForecastCron !== undefined) {
            setting.enableNightlyForecastCron = Boolean(enableNightlyForecastCron);
        }

        if (cronHourUtc !== undefined) {
            const hr = Number(cronHourUtc);
            if (!Number.isFinite(hr) || hr < 0 || hr > 23) {
                return res.status(400).json({ message: "cronHourUtc must be between 0 and 23." });
            }
            setting.cronHourUtc = Math.floor(hr);
        }

        const adminName = `${req.user?.adminfirstname || ""} ${req.user?.adminlastname || ""}`.trim() || req.user?.email || "Super Admin";
        setting.updatedBy = adminName;
        setting.updatedAt = new Date().toISOString();
        setting.markModified("gemini");
        setting.markModified("openai");
        await setting.save();

        await logAuditEvent(req, {
            action: "AI Settings Updated",
            category: "Settings",
            description: `Updated AI settings (active provider: ${setting.activeProvider})`,
            targetResource: {
                resourceType: "AiSetting",
                resourceName: setting.activeProvider,
            },
            changes: {
                after: sanitizeAiSettingResponse(setting),
            },
        });

        return res.status(200).json(sanitizeAiSettingResponse(setting));
    } catch (error) {
        console.error("Error updating AI settings:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating AI settings"));
    }
};

const test_ai_connection = async (req, res) => {
    try {
        const AiSettingModel = AiSetting(req.db);
        const saved = await AiSettingModel.findOne().lean();

        const provider = String(req.body?.provider || req.body?.activeProvider || saved?.activeProvider || "gemini")
            .trim()
            .toLowerCase();
        if (!["gemini", "openai"].includes(provider)) {
            return res.status(400).json({ message: "Unsupported AI provider." });
        }

        const savedBlock = saved?.[provider] || {};
        const apiKey = resolveCandidateSecret(savedBlock.apiKey, req.body?.apiKey);
        if (!apiKey) {
            return res.status(400).json({ message: `Please provide a valid ${provider} API key first.` });
        }

        const rawModel = req.body?.chatModel || req.body?.model || savedBlock.chatModel || "";
        const chatModel =
            provider === "openai"
                ? String(rawModel || "gpt-4o-mini").trim()
                : normalizeGeminiModelId(rawModel, DEFAULT_GEMINI_CHAT_MODEL);

        const result = await generateAiCompletion({
            candidateConfig: {
                provider,
                apiKey,
                chatModel,
                reasoningModel: chatModel,
                status: true,
                temperature: 0,
                maxTokensPerResponse: 64,
            },
            systemPrompt: "Respond with the single word: OK",
            userPrompt: "Health check ping. Reply with OK.",
            maxTokens: 32,
            temperature: 0,
        });

        return res.status(200).json({
            success: true,
            provider: result.provider,
            model: result.model,
            latencyMs: result.latencyMs,
            reply: result.text || "OK",
            usage: result.usage,
        });
    } catch (error) {
        console.error("AI connection test failed:", error?.message || error);
        const status = Number(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500
            ? 400
            : 502;
        return res.status(status).json({
            success: false,
            message: error?.message || "Failed to connect to AI provider.",
        });
    }
};

const get_ai_usage_summary = async (req, res) => {
    try {
        const AiUsageLogModel = AiUsageLog(req.db);
        const OwnerModel = Owner(req.db);
        const { billingMonth: defaultMonth } = getUtcPeriodKeys();
        const billingMonth = String(req.query?.billingMonth || defaultMonth).trim();

        const grouped = await AiUsageLogModel.aggregate([
            { $match: { billingMonth } },
            {
                $group: {
                    _id: "$ownerid",
                    totalQueries: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
                    blockedQueries: { $sum: { $cond: [{ $eq: ["$status", "quota_blocked"] }, 1, 0] } },
                    failedQueries: { $sum: { $cond: [{ $eq: ["$status", "error"] }, 1, 0] } },
                    totalTokens: { $sum: "$totalTokens" },
                    avgLatencyMs: { $avg: "$latencyMs" },
                    lastUsedAt: { $max: "$createdAt" },
                },
            },
            { $sort: { totalTokens: -1 } },
        ]);

        const ownerIds = grouped.map((g) => g._id).filter((id) => Number.isFinite(Number(id)));
        const owners = ownerIds.length > 0
            ? await OwnerModel.find({ ownerid: { $in: ownerIds } })
                .select("ownerid ownerfirstname ownerlastname email")
                .lean()
            : [];
        const ownerMap = new Map(
            owners.map((o) => [
                Number(o.ownerid),
                {
                    ownerName: `${o.ownerfirstname || ""} ${o.ownerlastname || ""}`.trim() || o.email || `Owner #${o.ownerid}`,
                    email: o.email || "",
                },
            ])
        );

        const tenants = grouped.map((row) => {
            const ownerInfo = ownerMap.get(Number(row._id)) || {
                ownerName: `Owner #${row._id}`,
                email: "",
            };
            return {
                ownerid: row._id,
                ownerName: ownerInfo.ownerName,
                email: ownerInfo.email,
                totalQueries: row.totalQueries || 0,
                blockedQueries: row.blockedQueries || 0,
                failedQueries: row.failedQueries || 0,
                totalTokens: row.totalTokens || 0,
                avgLatencyMs: Math.round(row.avgLatencyMs || 0),
                lastUsedAt: row.lastUsedAt || null,
            };
        });

        const summary = tenants.reduce(
            (acc, item) => {
                acc.totalQueries += item.totalQueries;
                acc.totalTokens += item.totalTokens;
                acc.blockedQueries += item.blockedQueries;
                acc.failedQueries += item.failedQueries;
                return acc;
            },
            { totalQueries: 0, totalTokens: 0, blockedQueries: 0, failedQueries: 0 }
        );

        return res.status(200).json({
            billingMonth,
            summary,
            tenants,
        });
    } catch (error) {
        console.error("Error fetching AI usage summary:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error fetching AI usage summary"));
    }
};

module.exports = {
    get_ai_setting,
    update_ai_setting,
    test_ai_connection,
    get_ai_usage_summary,
};
