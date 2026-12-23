"use strict";

const AiSetting = require("../../models/AdminPanel/System/Setting/ai-setting-model");
const { decryptSecret } = require("../cryptoSecretHelper");
const { resolveAdminConnection } = require("../subscriptionModuleHelper");

const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_GEMINI_REASONING_MODEL = "gemini-4-hydrogen";

const LEGACY_GEMINI_MODEL_ALIASES = {
    "gemini-2.0-flash": DEFAULT_GEMINI_CHAT_MODEL,
    "gemini-2.0-flash-lite": DEFAULT_GEMINI_CHAT_MODEL,
    "gemini-2.5-flash": DEFAULT_GEMINI_CHAT_MODEL,
    "gemini-2.5-flash-lite": DEFAULT_GEMINI_CHAT_MODEL,
    "gemini-2.5-pro": DEFAULT_GEMINI_REASONING_MODEL,
};

const normalizeGeminiModelId = (rawModel, fallback = DEFAULT_GEMINI_CHAT_MODEL) => {
    const stripped = String(rawModel || "")
        .trim()
        .replace(/^models\//i, "");
    if (!stripped) return fallback;
    return LEGACY_GEMINI_MODEL_ALIASES[stripped.toLowerCase()] || stripped;
};

const geminiRejectsTemperature = (cleanModel) =>
    /^gemini-(?:3\.[5-9]|[4-9])/i.test(String(cleanModel || ""));

const normalizeProvider = (raw) => {
    const val = String(raw || "gemini").trim().toLowerCase();
    return val === "openai" ? "openai" : "gemini";
};

/**
 * Resolves the active platform LLM runtime configuration from `adminDB` (`aisettings`),
 * decrypting stored API keys and falling back cleanly to environment variables if unset in DB.
 */
const resolveAiRuntimeConfig = async (reqOrDb, { providerOverride = null, candidateConfig = null } = {}) => {
    if (candidateConfig && typeof candidateConfig === "object") {
        const provider = normalizeProvider(providerOverride || candidateConfig.provider || candidateConfig.activeProvider);
        const rawKey = String(candidateConfig.apiKey || "").trim();
        const rawChatModel = candidateConfig.chatModel || candidateConfig.model || "";
        const chatModel =
            provider === "openai"
                ? String(rawChatModel || "gpt-4o-mini").trim()
                : normalizeGeminiModelId(rawChatModel, DEFAULT_GEMINI_CHAT_MODEL);
        const rawReasoningModel = candidateConfig.reasoningModel || chatModel;
        const reasoningModel =
            provider === "openai"
                ? String(rawReasoningModel).trim()
                : normalizeGeminiModelId(rawReasoningModel, chatModel);
        return {
            provider,
            apiKey: rawKey,
            chatModel,
            reasoningModel,
            status: candidateConfig.status !== false,
            defaultMonthlyQueryLimit: Number(candidateConfig.defaultMonthlyQueryLimit ?? 500),
            dailyTokenCapPerOwner: Number(candidateConfig.dailyTokenCapPerOwner ?? 100000),
            maxTokensPerResponse: Number(candidateConfig.maxTokensPerResponse ?? 1200),
            temperature: Number(candidateConfig.temperature ?? 0.2),
            enableNightlyForecastCron: candidateConfig.enableNightlyForecastCron !== false,
            cronHourUtc: Number(candidateConfig.cronHourUtc ?? 2),
        };
    }

    const adminDb = await resolveAdminConnection(reqOrDb);
    const doc = adminDb ? await AiSetting(adminDb).findOne().lean() : null;

    const provider = normalizeProvider(providerOverride || doc?.activeProvider);
    const block = doc?.[provider] || {};

    let decryptedKey = "";
    if (block.apiKey) {
        decryptedKey = decryptSecret(block.apiKey);
    }
    if (!decryptedKey) {
        decryptedKey =
            provider === "openai"
                ? String(process.env.OPENAI_API_KEY || "").trim()
                : String(process.env.GEMINI_API_KEY || "").trim();
    }

    const hasDbBlock = Boolean(doc && doc[provider]);
    const isEnabled = hasDbBlock ? Boolean(block.status) : Boolean(decryptedKey);

    return {
        provider,
        apiKey: decryptedKey,
        chatModel:
            provider === "openai"
                ? String(block.chatModel || "gpt-4o-mini").trim()
                : normalizeGeminiModelId(block.chatModel, DEFAULT_GEMINI_CHAT_MODEL),
        reasoningModel:
            provider === "openai"
                ? String(block.reasoningModel || "gpt-4o").trim()
                : normalizeGeminiModelId(block.reasoningModel, DEFAULT_GEMINI_REASONING_MODEL),
        status: isEnabled,
        defaultMonthlyQueryLimit: Math.max(0, Number(doc?.defaultMonthlyQueryLimit ?? 500)),
        dailyTokenCapPerOwner: Math.max(0, Number(doc?.dailyTokenCapPerOwner ?? 100000)),
        maxTokensPerResponse: Math.max(64, Number(doc?.maxTokensPerResponse ?? 1200)),
        temperature: Math.min(2, Math.max(0, Number(doc?.temperature ?? 0.2))),
        enableNightlyForecastCron: doc?.enableNightlyForecastCron !== false,
        cronHourUtc: Math.min(23, Math.max(0, Number(doc?.cronHourUtc ?? 2))),
    };
};

const callGemini = async ({
    apiKey,
    model,
    systemPrompt = "",
    messages = [],
    temperature = 0.2,
    maxTokens = 1200,
    jsonSchema = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
}) => {
    const cleanModel = normalizeGeminiModelId(model, DEFAULT_GEMINI_CHAT_MODEL);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

    const contents = messages.map((msg) => ({
        role: msg.role === "assistant" || msg.role === "model" ? "model" : "user",
        parts: [{ text: String(msg.content || "") }],
    }));

    const buildPayload = (includeTemperature) => ({
        contents,
        generationConfig: {
            ...(includeTemperature && temperature != null ? { temperature } : {}),
            maxOutputTokens: maxTokens,
            ...(jsonSchema ? { responseMimeType: "application/json", responseSchema: jsonSchema } : {}),
        },
        ...(systemPrompt
            ? { systemInstruction: { parts: [{ text: String(systemPrompt) }] } }
            : {}),
    });

    const sendRequest = async (includeTemperature) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const startedAt = Date.now();
        try {
            const res = await fetch(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey,
                },
                body: JSON.stringify(buildPayload(includeTemperature)),
                signal: controller.signal,
            });
            const data = await res.json().catch(() => ({}));
            return { res, data, latencyMs: Date.now() - startedAt };
        } finally {
            clearTimeout(timer);
        }
    };

    const allowTemperature = !geminiRejectsTemperature(cleanModel);
    let { res, data, latencyMs } = await sendRequest(allowTemperature);

    if (!res.ok && res.status === 400 && allowTemperature && /temperature|sampling/i.test(data?.error?.message || "")) {
        ({ res, data, latencyMs } = await sendRequest(false));
    }

    if (!res.ok) {
        const errMsg = data?.error?.message || `Gemini API returned HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.statusCode = res.status;
        err.latencyMs = latencyMs;
        throw err;
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p?.text || "").join("").trim();
    const usageMeta = data?.usageMetadata || {};
    const promptTokens = Number(usageMeta.promptTokenCount || 0);
    const completionTokens = Number(usageMeta.candidatesTokenCount || 0);
    const totalTokens = Number(usageMeta.totalTokenCount || promptTokens + completionTokens);

    return {
        provider: "gemini",
        model: cleanModel,
        text,
        usage: { promptTokens, completionTokens, totalTokens },
        latencyMs,
        raw: data,
    };
};

const callOpenAi = async ({
    apiKey,
    model,
    systemPrompt = "",
    messages = [],
    temperature = 0.2,
    maxTokens = 1200,
    jsonSchema = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
}) => {
    const cleanModel = String(model || "gpt-4o-mini").trim();
    const endpoint = "https://api.openai.com/v1/chat/completions";

    const fullMessages = [];
    if (systemPrompt) {
        fullMessages.push({ role: "system", content: String(systemPrompt) });
    }
    for (const msg of messages) {
        fullMessages.push({
            role: msg.role === "model" ? "assistant" : (msg.role || "user"),
            content: String(msg.content || ""),
        });
    }

    const payload = {
        model: cleanModel,
        messages: fullMessages,
        temperature,
        max_tokens: maxTokens,
        ...(jsonSchema
            ? {
                response_format: {
                    type: "json_schema",
                    json_schema: {
                        name: "savoryops_structured_output",
                        strict: false,
                        schema: jsonSchema,
                    },
                },
            }
            : {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
        const res = await fetch(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        const latencyMs = Date.now() - startedAt;

        if (!res.ok) {
            const errMsg = data?.error?.message || `OpenAI API returned HTTP ${res.status}`;
            const err = new Error(errMsg);
            err.statusCode = res.status;
            err.latencyMs = latencyMs;
            throw err;
        }

        const text = String(data?.choices?.[0]?.message?.content || "").trim();
        const usageMeta = data?.usage || {};
        const promptTokens = Number(usageMeta.prompt_tokens || 0);
        const completionTokens = Number(usageMeta.completion_tokens || 0);
        const totalTokens = Number(usageMeta.total_tokens || promptTokens + completionTokens);

        return {
            provider: "openai",
            model: cleanModel,
            text,
            usage: { promptTokens, completionTokens, totalTokens },
            latencyMs,
            raw: data,
        };
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Executes a normalized LLM completion against the configured active provider (`gemini` or `openai`).
 */
const generateAiCompletion = async ({
    reqOrDb = null,
    providerOverride = null,
    candidateConfig = null,
    systemPrompt = "",
    userPrompt = "",
    messages = null,
    useReasoningModel = false,
    modelOverride = null,
    temperature = null,
    maxTokens = null,
    jsonSchema = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
}) => {
    const config = await resolveAiRuntimeConfig(reqOrDb, { providerOverride, candidateConfig });

    if (!config.status && !candidateConfig) {
        const err = new Error("AI Assistant is currently disabled in Super Admin settings.");
        err.statusCode = 503;
        throw err;
    }
    if (!config.apiKey) {
        const err = new Error(`API key is not configured for AI provider (${config.provider}).`);
        err.statusCode = 503;
        throw err;
    }

    const chosenModel = String(
        modelOverride || (useReasoningModel ? config.reasoningModel : config.chatModel)
    ).trim();
    const resolvedTemp = temperature != null ? Number(temperature) : config.temperature;
    const resolvedMaxTokens = maxTokens != null ? Number(maxTokens) : config.maxTokensPerResponse;
    const resolvedMessages =
        Array.isArray(messages) && messages.length > 0
            ? messages
            : [{ role: "user", content: String(userPrompt || "Hello") }];

    if (config.provider === "openai") {
        return callOpenAi({
            apiKey: config.apiKey,
            model: chosenModel,
            systemPrompt,
            messages: resolvedMessages,
            temperature: resolvedTemp,
            maxTokens: resolvedMaxTokens,
            jsonSchema,
            timeoutMs,
        });
    }

    return callGemini({
        apiKey: config.apiKey,
        model: chosenModel,
        systemPrompt,
        messages: resolvedMessages,
        temperature: resolvedTemp,
        maxTokens: resolvedMaxTokens,
        jsonSchema,
        timeoutMs,
    });
};

module.exports = {
    DEFAULT_GEMINI_CHAT_MODEL,
    DEFAULT_GEMINI_REASONING_MODEL,
    normalizeGeminiModelId,
    resolveAiRuntimeConfig,
    generateAiCompletion,
};
