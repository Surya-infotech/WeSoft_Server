"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { requireModule } = require("../middlewares/moduleMiddleware");
const { resolveGranularPermissionFlags } = require("../utils/hrmsPermissionHelper");
const {
    get_ai_setting,
    update_ai_setting,
    test_ai_connection,
} = require("../controllers/AdminPanel/System/Setting/aisetting-controller");
const {
    resolveAiRuntimeConfig,
    generateAiCompletion,
} = require("../utils/ai/aiProviderClient");
const { checkAiQuota } = require("../utils/ai/aiQuotaHelper");
const { encryptSecret } = require("../utils/cryptoSecretHelper");
const {
    selectRelevantToolsForPrompt,
    tool_get_sales_and_pnl_summary,
    tool_get_review_and_crm_pulse,
} = require("../utils/ai/aiTenantTools");
const { computeBranchInsightsAndPairings } = require("../utils/ai/aiForecastService");
const {
    getPosUpsellSuggestions,
    getKdsStationLoadAndPredictions,
} = require("../utils/ai/aiPosKdsService");
const {
    sanitizeSearchFilters,
    executeCustomerAiSearch,
    getCustomerAiRecommendations,
} = require("../utils/ai/aiCustomerService");
const { draft_purchase_from_insight } = require("../controllers/OwnerPanel/AI/ai-controller");

const createMockRes = () => ({
    statusCode: 200,
    body: null,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(payload) {
        this.body = payload;
        return this;
    },
});

test("requireModule('aiassistant') enforces subscription gating cleanly", async () => {
    const guard = requireModule("aiassistant");

    let activeSubs = [
        {
            status: "active",
            modules: { inventory: true, aiassistant: false },
            addons: [],
        },
    ];

    const fakeAdminDb = {
        models: {
            Owner: {
                findOne: () => ({
                    select: () => ({
                        lean: async () => ({ ownerid: 42, dbName: "owner_42" }),
                    }),
                }),
            },
            SubscriptionHistory: {
                find: () => ({
                    sort: () => ({
                        lean: async () => activeSubs,
                    }),
                }),
            },
        },
        model(name) {
            return this.models[name];
        },
    };

    const resLocked = createMockRes();
    let nextCalled = false;
    await guard(
        { userType: "Owner", params: { ownerId: "42" }, db: fakeAdminDb },
        resLocked,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(resLocked.statusCode, 403);
    assert.equal(resLocked.body?.code, "MODULE_LOCKED");
    assert.equal(resLocked.body?.module, "aiassistant");

    activeSubs = [
        {
            status: "active",
            modules: { inventory: true },
            addons: [{ addontype: "module", modules: { aiassistant: true } }],
        },
    ];
    const resAllowed = createMockRes();
    nextCalled = false;
    await guard(
        { userType: "Owner", params: { ownerId: "42" }, db: fakeAdminDb },
        resAllowed,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);
});

test("aisetting-controller encrypts API keys at rest, preserves masked placeholders, and tests connection", async () => {
    const prevKey = process.env.JWT_KEY;
    const prevFetch = global.fetch;
    process.env.JWT_KEY = "unit-test-ai-secret-key";

    const storedSetting = {
        activeProvider: "gemini",
        gemini: { apiKey: "", chatModel: "gemini-2.5-flash", reasoningModel: "gemini-2.5-pro", status: false },
        openai: { apiKey: "", chatModel: "gpt-4o-mini", reasoningModel: "gpt-4o", status: false },
        defaultMonthlyQueryLimit: 500,
        dailyTokenCapPerOwner: 100000,
        maxTokensPerResponse: 1200,
        temperature: 0.2,
        enableNightlyForecastCron: true,
        cronHourUtc: 2,
        markModified() { },
        async save() {
            return this;
        },
        toObject() {
            return {
                activeProvider: this.activeProvider,
                gemini: { ...this.gemini },
                openai: { ...this.openai },
                defaultMonthlyQueryLimit: this.defaultMonthlyQueryLimit,
                dailyTokenCapPerOwner: this.dailyTokenCapPerOwner,
                maxTokensPerResponse: this.maxTokensPerResponse,
                temperature: this.temperature,
                enableNightlyForecastCron: this.enableNightlyForecastCron,
                cronHourUtc: this.cronHourUtc,
                updatedBy: this.updatedBy,
            };
        },
    };

    const fakeAdminDb = {
        models: {
            AiSetting: {
                findOne: () => ({
                    lean: async () => storedSetting.toObject(),
                    then: (cb) => Promise.resolve(storedSetting).then(cb),
                }),
            },
        },
        model(name) {
            return this.models[name] || { findOne: async () => null };
        },
    };
    fakeAdminDb.models.AiSetting.findOne = () => {
        const resObj = storedSetting;
        resObj.lean = async () => storedSetting.toObject();
        return resObj;
    };

    try {
        const updateRes = createMockRes();
        await update_ai_setting(
            {
                db: fakeAdminDb,
                user: { adminfirstname: "Super", adminlastname: "Admin" },
                body: {
                    activeProvider: "gemini",
                    gemini: {
                        apiKey: "AIzaSyTestSecret9988",
                        chatModel: "gemini-4-hydrogen",
                        reasoningModel: "gemini-4-hydrogen",
                        status: true,
                    },
                    dailyTokenCapPerOwner: 75000,
                },
            },
            updateRes
        );
        assert.equal(updateRes.statusCode, 200);
        assert.ok(storedSetting.gemini.apiKey.startsWith("enc:v1:"));
        assert.equal(updateRes.body?.gemini?.apiKey, "****9988");
        assert.equal(updateRes.body?.gemini?.chatModel, "gemini-4-hydrogen");
        assert.equal(updateRes.body?.dailyTokenCapPerOwner, 75000);

        const prevCipher = storedSetting.gemini.apiKey;
        const maskUpdateRes = createMockRes();
        await update_ai_setting(
            {
                db: fakeAdminDb,
                user: { adminfirstname: "Super", adminlastname: "Admin" },
                body: {
                    activeProvider: "gemini",
                    gemini: { apiKey: "****9988", chatModel: "gemini-4-hydrogen", status: true },
                },
            },
            maskUpdateRes
        );
        assert.equal(maskUpdateRes.statusCode, 200);
        assert.equal(storedSetting.gemini.apiKey, prevCipher);

        const getRes = createMockRes();
        await get_ai_setting({ db: fakeAdminDb }, getRes);
        assert.equal(getRes.statusCode, 200);
        assert.equal(getRes.body?.gemini?.hasApiKey, true);
        assert.equal(getRes.body?.gemini?.apiKey, "****9988");

        global.fetch = async (url, init) => {
            assert.equal(url.includes("AIzaSy"), false, "API key must stay out of URL query string");
            assert.equal(init.headers["x-goog-api-key"], "AIzaSyTestSecret9988");
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{ content: { parts: [{ text: "OK" }] } }],
                    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
                }),
            };
        };

        const testRes = createMockRes();
        await test_ai_connection(
            {
                db: fakeAdminDb,
                body: { provider: "gemini", apiKey: "****9988", chatModel: "gemini-4-hydrogen" },
            },
            testRes
        );
        assert.equal(testRes.statusCode, 200);
        assert.equal(testRes.body?.success, true);
        assert.equal(testRes.body?.model, "gemini-4-hydrogen");
        assert.equal(testRes.body?.reply, "OK");
    } finally {
        process.env.JWT_KEY = prevKey;
        global.fetch = prevFetch;
    }
});

test("resolveAiRuntimeConfig & generateAiCompletion reject disabled provider with 503", async () => {
    const prevKey = process.env.JWT_KEY;
    process.env.JWT_KEY = "unit-test-ai-secret-key";

    const fakeAdminDb = {
        models: {
            AiSetting: {
                findOne: () => ({
                    lean: async () => ({
                        activeProvider: "openai",
                        openai: { apiKey: encryptSecret("sk-test-1234"), chatModel: "gpt-4o-mini", status: false },
                    }),
                }),
            },
        },
        model(name) {
            return this.models[name];
        },
    };

    try {
        const cfg = await resolveAiRuntimeConfig(fakeAdminDb);
        assert.equal(cfg.provider, "openai");
        assert.equal(cfg.status, false);

        await assert.rejects(
            () => generateAiCompletion({ reqOrDb: fakeAdminDb, userPrompt: "Hello" }),
            (err) => err?.statusCode === 503
        );
    } finally {
        process.env.JWT_KEY = prevKey;
    }
});

test("checkAiQuota enforces monthly query limit and daily token cap", async () => {
    const prevKey = process.env.JWT_KEY;
    process.env.JWT_KEY = "unit-test-ai-secret-key";

    let queryCount = 50;
    let tokenSum = 2000;

    const fakeAdminDb = {
        models: {
            AiSetting: {
                findOne: () => ({
                    lean: async () => ({
                        activeProvider: "gemini",
                        gemini: { apiKey: encryptSecret("AIzaSyQuotaTest123"), chatModel: "gemini-2.5-flash", status: true },
                        defaultMonthlyQueryLimit: 50,
                        dailyTokenCapPerOwner: 10000,
                    }),
                }),
            },
            SubscriptionHistory: {
                find: () => ({ sort: () => ({ lean: async () => [] }) }),
            },
            AiUsageLog: {
                countDocuments: async () => queryCount,
                aggregate: async () => [{ totalTokens: tokenSum }],
            },
        },
        model(name) {
            return this.models[name];
        },
    };

    try {
        const blockedMonthly = await checkAiQuota({ reqOrDb: fakeAdminDb, ownerId: 9 });
        assert.equal(blockedMonthly.allowed, false);
        assert.equal(blockedMonthly.statusCode, 429);

        queryCount = 10;
        tokenSum = 10500;
        const blockedTokens = await checkAiQuota({ reqOrDb: fakeAdminDb, ownerId: 9 });
        assert.equal(blockedTokens.allowed, false);
        assert.equal(blockedTokens.statusCode, 429);

        tokenSum = 4000;
        const allowed = await checkAiQuota({ reqOrDb: fakeAdminDb, ownerId: 9 });
        assert.equal(allowed.allowed, true);
        assert.equal(allowed.quota.remainingQueries, 40);
        assert.equal(allowed.quota.remainingTokensToday, 6000);
    } finally {
        process.env.JWT_KEY = prevKey;
    }
});

test("resolveGranularPermissionFlags maps Manager aiCopilot & aiInsights permissions", () => {
    const flags = resolveGranularPermissionFlags({
        aiCopilot: { view: true, add: true },
        aiInsights: { view: true, edit: false },
    });
    assert.equal(flags.view_ai_copilot, true);
    assert.equal(flags.use_ai_copilot, true);
    assert.equal(flags.view_ai_insights, true);
    assert.equal(flags.manage_ai_insights, false);
});

test("deprecated gemini-2.5 models auto-upgrade to gemini-3.5-flash-lite and omit unsupported temperature", async () => {
    const prevFetch = global.fetch;
    let capturedUrl = "";
    let capturedBody = null;

    global.fetch = async (url, init) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return {
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [{ content: { parts: [{ text: "OK" }] } }],
                usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1, totalTokenCount: 5 },
            }),
        };
    };

    try {
        const res = await generateAiCompletion({
            candidateConfig: {
                provider: "gemini",
                apiKey: "AIzaSyUpgradeTestKey",
                chatModel: "gemini-2.5-flash",
                status: true,
                temperature: 0.2,
            },
            userPrompt: "Ping",
            maxTokens: 32,
        });
        assert.equal(res.model, "gemini-3.5-flash-lite");
        assert.ok(capturedUrl.includes("/models/gemini-3.5-flash-lite:generateContent"));
        assert.equal("temperature" in capturedBody.generationConfig, false);
    } finally {
        global.fetch = prevFetch;
    }
});

test("aiTenantTools routes sales/CRM queries cleanly and strips customer PII", async () => {
    const selected = selectRelevantToolsForPrompt("What is my revenue and customer rating this week?");
    assert.ok(selected.includes("tool_get_sales_and_pnl_summary"));
    assert.ok(selected.includes("tool_get_review_and_crm_pulse"));

    const mockChain = (rows) => ({
        select: () => ({
            lean: async () => rows,
            sort: () => ({ limit: () => ({ lean: async () => rows }) }),
        }),
    });

    const fakeOwnerDb = {
        models: {
            Order: {
                find: () =>
                    mockChain([
                        {
                            orderno: 101,
                            ordertype: "Dine-in",
                            orderstatus: "Served",
                            paymentmethod: "Cash",
                            subtotalprice: 200,
                            discountAmount: 20,
                            totaltax: 18,
                            totalprice: 198,
                            refundAmount: 0,
                            createdAt: new Date().toISOString(),
                        },
                    ]),
                aggregate: async () => [{ _id: 1, orderCount: 3, totalSpent: 540 }],
            },
            IncomeExpenseTransaction: {
                find: () => mockChain([{ type: "expense", categoryname: "Utilities", amount: 50 }]),
            },
            Review: {
                find: () => mockChain([{ rating: 5, review: "Amazing food!", branchname: "Downtown" }]),
            },
            OwnerCustomer: {
                countDocuments: async () => 12,
            },
        },
    };

    const sales = await tool_get_sales_and_pnl_summary(fakeOwnerDb, { ownerId: 1, branchId: 1, days: 30 });
    assert.equal(sales.activeOrdersCount, 1);
    assert.equal(sales.netRevenueAfterRefunds, 198);
    assert.equal(sales.estimatedOperatingNet, 148);

    const crm = await tool_get_review_and_crm_pulse(fakeOwnerDb, { ownerId: 1, branchId: 1, days: 30 });
    assert.equal(crm.repeatCustomers, 1);
    assert.equal(crm.averageRating, 5);
    assert.equal(JSON.stringify(crm).includes("phone"), false);
    assert.equal(JSON.stringify(crm).includes("email"), false);
});

test("aiForecastService computes BOM reorder suggestions, anomalies, and POS item pairings", async () => {
    const recentIso = new Date(Date.now() - 2 * 86400000).toISOString();
    let pairingBulkOps = [];

    const mockSelectLean = (rows) => ({
        select: () => ({ lean: async () => rows }),
    });

    const fakeOwnerDb = {
        models: {
            Order: {
                find: () =>
                    mockSelectLean([
                        {
                            orderno: 1,
                            orderstatus: "Served",
                            refundAmount: 0,
                            createdAt: recentIso,
                            kotDetails: [
                                {
                                    kotStatus: "Served",
                                    kotGeneratedAt: recentIso,
                                    kotItems: [
                                        { itemid: 10, itemname: "Burger", qty: 10, price: 12, itemStatus: "Served" },
                                        { itemid: 20, itemname: "Fries", qty: 8, price: 5, itemStatus: "Served" },
                                    ],
                                },
                            ],
                        },
                    ]),
            },
            Item: {
                find: () =>
                    mockSelectLean([
                        { itemid: 10, itemname: "Burger", preparationtime: 12, branches: [{ branchid: 1, price: 12 }] },
                        { itemid: 20, itemname: "Fries", preparationtime: 8, branches: [{ branchid: 1, price: 5 }] },
                    ]),
            },
            Recipe: {
                find: () =>
                    mockSelectLean([
                        {
                            itemid: 10,
                            itemname: "Burger",
                            ingredients: [{ ingredientid: 100, ingredientname: "Beef Patty", quantity: 2 }],
                        },
                    ]),
            },
            Ingredient: {
                find: () =>
                    mockSelectLean([
                        {
                            ingredientid: 100,
                            ingredientname: "Beef Patty",
                            baseunit: "pcs",
                            branchstocks: [
                                { branchid: 1, currentstock: 3, lowstockthreshold: 5, costperbaseunit: 2.5 },
                            ],
                        },
                    ]),
            },
            StockAdjustment: { find: () => mockSelectLean([]) },
            PosRegisterShift: {
                find: () =>
                    mockSelectLean([
                        { posstationname: "POS-1", discrepancy: -25, closedByEmployeeName: "Alex" },
                        { posstationname: "POS-1", discrepancy: -18, closedByEmployeeName: "Alex" },
                    ]),
            },
            AiItemPairing: {
                bulkWrite: async (ops) => {
                    pairingBulkOps = ops;
                    return { ok: 1 };
                },
            },
        },
    };

    const result = await computeBranchInsightsAndPairings(fakeOwnerDb, {
        ownerId: 1,
        branch: { branchid: 1, branchname: "Main" },
    });

    const reorder = result.insights.find((i) => i.insightType === "REORDER_SUGGESTION");
    const anomaly = result.insights.find((i) => i.insightType === "ANOMALY_ALERT");
    assert.ok(reorder, "Should emit BOM-backed REORDER_SUGGESTION");
    assert.equal(reorder.actionPayload.suggestedItems[0].ingredientid, 100);
    assert.ok(anomaly, "Should flag repeated negative register discrepancies");
    assert.ok(pairingBulkOps.length >= 2, "Should persist Burger <-> Fries pairings");
});

test("draft_purchase_from_insight builds AddPurchase prefill payload", async () => {
    const fakeAdminDb = {
        models: {
            Owner: {
                findOne: () => ({
                    select: () => ({ lean: async () => ({ _id: "o1", ownerid: 5, dbName: "owner_5" }) }),
                }),
            },
        },
    };
    const fakeOwnerDb = {
        models: {
            AiInsight: {
                findOne: () => ({
                    lean: async () => ({
                        insightid: 7,
                        ownerid: 5,
                        branchid: 2,
                        branchname: "Harbour",
                        insightType: "REORDER_SUGGESTION",
                        validForDate: "2026-12-21",
                        actionPayload: {
                            suggestedItems: [{ ingredientid: 88, recommendedOrderQty: 25, baseunit: "kg", estimatedUnitCost: 4 }],
                        },
                    }),
                }),
            },
            Branch: {
                findOne: () => ({ select: () => ({ lean: async () => ({ branchid: 2, branchname: "Harbour", decimal: 2 }) }) }),
            },
            Ingredient: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                ingredientid: 88,
                                ingredientname: "Tomatoes",
                                baseunit: "kg",
                                branchstocks: [{ branchid: 2, costperbaseunit: 4.5 }],
                            },
                        ],
                    }),
                }),
            },
        },
    };

    const res = createMockRes();
    await draft_purchase_from_insight(
        {
            db: fakeAdminDb,
            ownerDb: fakeOwnerDb,
            userType: "Owner",
            params: { ownerId: "5", insightId: "7" },
        },
        res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.prefillPurchase?.branchid, 2);
    assert.equal(res.body?.prefillPurchase?.items?.[0]?.ingredientname, "Tomatoes");
    assert.equal(res.body?.prefillPurchase?.items?.[0]?.purchaseqty, 25);
    assert.equal(res.body?.prefillPurchase?.items?.[0]?.totalcost, 112.5);
});

test("aiPosKdsService returns live active POS upsell suggestions excluding cart items & weighted items", async () => {
    const fakeOwnerDb = {
        models: {
            AiItemPairing: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                sourceItemId: 10,
                                sourceItemName: "Burger",
                                recommendations: [
                                    { itemid: 20, itemname: "Fries", confidence: 0.8, lift: 1.5, coOccurrenceCount: 24 },
                                    { itemid: 10, itemname: "Burger", confidence: 0.9, lift: 1.2, coOccurrenceCount: 30 },
                                    { itemid: 30, itemname: "Cola", confidence: 0.5, lift: 1.1, coOccurrenceCount: 15 },
                                ],
                            },
                        ],
                    }),
                }),
            },
            Item: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                itemid: 20,
                                itemname: "Fries",
                                itemtype: "Veg",
                                pricingMode: "fixed",
                                preparationtime: 8,
                                branches: [{ branchid: 1, price: 6.5, currencysymbol: "$" }],
                                addons: [],
                            },
                            {
                                itemid: 30,
                                itemname: "Cola",
                                itemtype: "Veg",
                                pricingMode: "fixed",
                                preparationtime: 2,
                                branches: [{ branchid: 1, price: 3.0, currencysymbol: "$" }],
                                addons: [],
                            },
                        ],
                    }),
                }),
            },
        },
    };

    const res = await getPosUpsellSuggestions(fakeOwnerDb, {
        ownerId: 1,
        branchId: 1,
        cartItemIds: [10],
        limit: 4,
    });
    assert.equal(res.suggestions.length, 2);
    assert.equal(res.suggestions[0].itemid, 20);
    assert.equal(res.suggestions[0].price, 6.5);
    assert.equal(res.suggestions.some((s) => s.itemid === 10), false);
});

test("aiPosKdsService computes KDS station load & least-busy recommended Chef", async () => {
    const recentKotIso = new Date(Date.now() - 12 * 60000).toISOString();
    const fakeOwnerDb = {
        models: {
            Order: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                _id: "ord1",
                                orderno: 501,
                                createdAt: recentKotIso,
                                kotDetails: [
                                    {
                                        kotNo: 1,
                                        kotStatus: "Running",
                                        kotStationId: 7,
                                        kotStationName: "Grill",
                                        kotGeneratedAt: recentKotIso,
                                        kotItems: [
                                            { itemid: 10, qty: 2, itemStatus: "Running", assignedToEmployeeId: 101 },
                                            { itemid: 11, qty: 1, itemStatus: "Running", assignedToEmployeeId: 101 },
                                        ],
                                    },
                                ],
                            },
                        ],
                    }),
                }),
            },
            KotStation: {
                find: () => ({
                    select: () => ({
                        lean: async () => [{ stationid: 7, stationname: "Grill", stationcode: "GRL", color: "#ef4444" }],
                    }),
                }),
            },
            AiItemPairing: {
                find: () => ({
                    select: () => ({
                        lean: async () => [{ sourceItemId: 10, prepTimeStats: { avgPrepMinutes: 14, p90PrepMinutes: 20 } }],
                    }),
                }),
            },
            Employee: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            { employeeid: 101, employeefirstname: "Busy", employeelastname: "Chef" },
                            { employeeid: 102, employeefirstname: "Free", employeelastname: "Chef" },
                        ],
                    }),
                }),
            },
        },
    };

    const load = await getKdsStationLoadAndPredictions(fakeOwnerDb, { ownerId: 1, branchId: 1 });
    assert.equal(load.stations[0].activeKotCount, 1);
    assert.equal(load.kotPredictions["ord1_1"].estimatedPrepMinutes, 20);
    assert.equal(load.recommendedChefId, 102);
    assert.equal(load.chefsWorkload[0].activeAssignedItems, 0);
});

test("aiCustomerService sanitizeSearchFilters blocks Mongo operators & executes live branch-filtered search", async () => {
    const sanitized = sanitizeSearchFilters({
        dietaryType: "Veg",
        maxPrice: 200,
        keywords: ["$where", "paneer.tikka", "garlic"],
        $ne: "hacked",
    });
    assert.equal(sanitized.dietaryType, "Veg");
    assert.equal(sanitized.maxPrice, 200);
    assert.equal(sanitized.keywords.some((k) => k.includes("$") || k.includes(".")), false);

    const fakeAdminDb = {
        models: {
            AiSetting: { findOne: () => ({ lean: async () => null }) },
        },
        model(name) {
            return this.models[name];
        },
    };
    const fakeOwnerDb = {
        models: {
            ItemCategory: {
                find: () => ({ select: () => ({ lean: async () => [{ itemcategoryid: 1, itemcategoryname: "Starters" }] }) }),
            },
            Item: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                itemid: 101,
                                itemname: "Paneer Tikka",
                                itemcategoryname: "Starters",
                                itemtype: "Veg",
                                preparationtime: 15,
                                branches: [{ branchid: 5, price: 180 }],
                                addons: [],
                            },
                            {
                                itemid: 102,
                                itemname: "Steak Platter",
                                itemcategoryname: "Mains",
                                itemtype: "Non-Veg",
                                preparationtime: 25,
                                branches: [{ branchid: 5, price: 450 }],
                                addons: [],
                            },
                        ],
                    }),
                }),
            },
            Addon: {
                find: () => ({ select: () => ({ lean: async () => [] }) }),
            },
        },
    };

    const searchRes = await executeCustomerAiSearch({
        adminDb: fakeAdminDb,
        ownerDb: fakeOwnerDb,
        ownerId: 1,
        branchIdNum: 5,
        query: "veg paneer under 200",
    });
    assert.equal(searchRes.items.length, 1);
    assert.equal(searchRes.items[0].itemid, 101);
});

test("aiCustomerService recommendations exclude cart items & never expose internal margins/recipes", async () => {
    const fakeOwnerDb = {
        models: {
            AiItemPairing: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                sourceItemId: 101,
                                sourceItemName: "Paneer Tikka",
                                recommendations: [{ itemid: 105, itemname: "Masala Chaas", confidence: 0.75, lift: 1.4 }],
                            },
                        ],
                    }),
                }),
            },
            Item: {
                find: () => ({
                    select: () => ({
                        lean: async () => [
                            {
                                itemid: 105,
                                itemname: "Masala Chaas",
                                itemtype: "Veg",
                                pricingMode: "fixed",
                                branches: [{ branchid: 5, price: 60 }],
                                addons: [],
                            },
                        ],
                    }),
                }),
            },
            Addon: {
                find: () => ({ select: () => ({ lean: async () => [] }) }),
            },
        },
    };

    const recRes = await getCustomerAiRecommendations(fakeOwnerDb, {
        ownerId: 1,
        branchIdNum: 5,
        cartItemIds: [101],
    });
    assert.equal(recRes.recommendations.length, 1);
    assert.equal(recRes.recommendations[0].itemid, 105);
    assert.equal("recipeCost" in recRes.recommendations[0], false);
    assert.equal("marginPct" in recRes.recommendations[0], false);
});
