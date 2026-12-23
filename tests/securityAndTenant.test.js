"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    requireAdmin,
    requireTenantOwnership,
    requireSelfUserParam,
} = require("../middlewares/tenantMiddleware");
const {
    mongoSanitizeMiddleware,
    getPublicErrorPayload,
} = require("../middlewares/securityMiddleware");
const {
    extractModulesFromHistoryDoc,
} = require("../utils/subscriptionModuleHelper");
const { requireModule } = require("../middlewares/moduleMiddleware");
const {
    ADMIN_COOKIE_NAME,
    OWNER_COOKIE_NAME,
    CUSTOMER_COOKIE_NAME,
    getAuthCookieOptions,
    getAuthClearCookieOptions,
    getAdminClearCookieOptions,
} = require("../utils/cookieConfig");
const adminController = require("../controllers/UserType/admin-controller");
const {
    requireSelfEmployeeParam,
    requireEmployeeOrTenantSession,
} = require("../middlewares/employeeSessionMiddleware");
const {
    requireCustomerSession,
    requireSelfCustomerParam,
} = require("../middlewares/customerSessionMiddleware");
const { issueOneTimeAuthCode } = require("../utils/authHandoffHelper");
const {
    isStrictObjectId,
    requirePublicKioskScope,
} = require("../middlewares/publicKioskMiddleware");

const createMockRes = () => {
    const res = {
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
    };
    return res;
};

test("requireAdmin allows Admin and rejects Owner/Manager/Employee/Customer with 403", () => {
    let called = false;
    const resAdmin = createMockRes();
    requireAdmin({ userType: "Admin" }, resAdmin, () => {
        called = true;
    });
    assert.equal(called, true);

    for (const role of ["Owner", "Manager", "Employee", "Customer", ""]) {
        let nextCalled = false;
        const res = createMockRes();
        requireAdmin({ userType: role }, res, () => {
            nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 403);
    }
});

test("requireTenantOwnership enforces Owner & Manager tenant isolation", async () => {
    // Admin bypasses tenant check
    let nextCalled = false;
    await requireTenantOwnership(
        { userType: "Admin", params: { ownerId: "999" } },
        createMockRes(),
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);

    // Owner matching numeric ownerid passes
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Owner", user: { _id: "650000000000000000000001", ownerid: 12 }, params: { ownerId: "12" } },
        createMockRes(),
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);

    // Owner accessing another numeric ownerid is blocked (403)
    const crossTenantRes = createMockRes();
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Owner", user: { _id: "650000000000000000000001", ownerid: 12 }, params: { ownerId: "99" } },
        crossTenantRes,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(crossTenantRes.statusCode, 403);

    // Manager matching numeric ownerid passes without hitting DB
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Manager", user: { _id: "650000000000000000000002", ownerid: 42 }, params: { ownerId: "42" } },
        createMockRes(),
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);

    // Manager matching req.managerOwnerId passes even when strict Mongoose user doc lacks schema ownerid
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Manager", managerOwnerId: 42, user: { _id: "650000000000000000000002" }, params: { ownerId: "42" } },
        createMockRes(),
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);

    // Manager accessing another tenant fails with 403
    const managerCrossRes = createMockRes();
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Manager", user: { _id: "650000000000000000000002", ownerid: 42 }, body: { ownerid: 100 } },
        managerCrossRes,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(managerCrossRes.statusCode, 403);

    // Employee token cannot access Owner routes
    const empRes = createMockRes();
    nextCalled = false;
    await requireTenantOwnership(
        { userType: "Employee", user: { _id: "abc" }, params: { ownerId: "1" } },
        empRes,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(empRes.statusCode, 403);
});

test("requireSelfUserParam enforces self-only access for Manager/Employee params", () => {
    const guard = requireSelfUserParam("employeeId", ["Manager", "Employee"]);

    let allowed = false;
    guard({ userType: "Manager", user: { _id: "emp123" }, params: { employeeId: "emp123" } }, createMockRes(), () => {
        allowed = true;
    });
    assert.equal(allowed, true);

    const otherRes = createMockRes();
    allowed = false;
    guard({ userType: "Manager", user: { _id: "emp123" }, params: { employeeId: "emp999" } }, otherRes, () => {
        allowed = true;
    });
    assert.equal(allowed, false);
    assert.equal(otherRes.statusCode, 403);
});

test("mongoSanitizeMiddleware strips $, dotted, and prototype keys recursively", () => {
    const req = {
        body: {
            email: "user@example.com",
            $ne: "",
            nested: {
                ok: 1,
                "user.role": "admin",
                $gt: 0,
            },
            items: [{ name: "Pizza", "$where": "1==1" }],
        },
        params: { id: "10", "$set": "bad" },
        query: { search: "tea", "a.b": "inject" },
    };

    let called = false;
    mongoSanitizeMiddleware(req, createMockRes(), () => {
        called = true;
    });

    assert.equal(called, true);
    assert.equal(req.body.email, "user@example.com");
    assert.equal("$ne" in req.body, false);
    assert.equal("user.role" in req.body.nested, false);
    assert.equal("$gt" in req.body.nested, false);
    assert.equal(req.body.nested.ok, 1);
    assert.equal("$where" in req.body.items[0], false);
    assert.equal("$set" in req.params, false);
    assert.equal("a.b" in req.query, false);
});

test("getPublicErrorPayload hides internal details when NODE_ENV=production", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevIsProd = process.env.IS_PRODUCTION;
    try {
        process.env.NODE_ENV = "production";
        process.env.IS_PRODUCTION = "true";
        const prodPayload = getPublicErrorPayload(new Error("ECONNREFUSED 10.0.0.5:27017"), "Operation failed");
        assert.deepEqual(prodPayload, { message: "Operation failed" });

        process.env.NODE_ENV = "development";
        process.env.IS_PRODUCTION = "false";
        const devPayload = getPublicErrorPayload(new Error("Debug trace"), "Operation failed");
        assert.deepEqual(devPayload, { message: "Operation failed", error: "Debug trace" });
    } finally {
        process.env.NODE_ENV = prevNodeEnv;
        process.env.IS_PRODUCTION = prevIsProd;
    }
});

test("extractModulesFromHistoryDoc merges plan, top-level, and addon flags and strips deprecated pos key", () => {
    const modules = extractModulesFromHistoryDoc({
        modules: { pos: false, inventory: false },
        plan: { modules: { pos: true, finance: true, giftcoupon: false } },
        addons: [{ modules: { inventory: true, rewards: true } }],
    });

    assert.equal(modules.pos, undefined);
    assert.equal(modules.finance, true);
    assert.equal(modules.inventory, true);
    assert.equal(modules.rewards, true);
});

test("requireModule blocks locked modules with HTTP 403 MODULE_LOCKED and allows enabled ones", async () => {
    const createMockAdminDb = (modulesObj) => ({
        models: {
            SubscriptionHistory: {
                find() {
                    return {
                        sort() {
                            return {
                                lean: async () => [
                                    {
                                        ownerid: 7,
                                        status: "Active",
                                        modules: modulesObj,
                                    },
                                ],
                            };
                        },
                    };
                },
            },
            Plan: {},
            Addon: {},
        },
        model(name) {
            return this.models[name];
        },
    });

    const guardFinance = requireModule("finance");
    const lockedRes = createMockRes();
    let passedLocked = false;
    await guardFinance(
        {
            userType: "Owner",
            user: { ownerid: 7 },
            params: { ownerId: "7" },
            db: createMockAdminDb({ finance: false }),
        },
        lockedRes,
        () => {
            passedLocked = true;
        }
    );
    assert.equal(passedLocked, false);
    assert.equal(lockedRes.statusCode, 403);
    assert.equal(lockedRes.body?.code, "MODULE_LOCKED");

    const okRes = createMockRes();
    let passedOk = false;
    await guardFinance(
        {
            userType: "Owner",
            user: { ownerid: 7 },
            params: { ownerId: "7" },
            db: createMockAdminDb({ finance: true }),
        },
        okRes,
        () => {
            passedOk = true;
        }
    );
    assert.equal(passedOk, true);

    // Employee routes without :ownerId param resolve ownerid via active JobHistory
    const createMockEmpDb = (ownerid) => ({
        models: {
            JobHistory: {
                findOne(query) {
                    const matched = query?.availabilitystatus === "Active";
                    return {
                        sort() {
                            return {
                                lean: async () => (matched ? { ownerid } : null),
                            };
                        },
                    };
                },
            },
        },
    });
    const guardInventory = requireModule("inventory");
    const empRes = createMockRes();
    let passedEmp = false;
    await guardInventory(
        {
            userRole: "employee",
            userType: "Employee",
            user: { employeeid: 42 },
            params: {},
            db: createMockEmpDb(7),
            app: { locals: { mainDB: createMockAdminDb({ inventory: true }) } },
        },
        empRes,
        () => {
            passedEmp = true;
        }
    );
    assert.equal(passedEmp, true);
});

test("cookieConfig defines role-scoped HttpOnly cookies with environment-aware Secure flags", () => {
    assert.equal(ADMIN_COOKIE_NAME, "admin_token");
    assert.equal(OWNER_COOKIE_NAME, "owner_token");
    assert.equal(CUSTOMER_COOKIE_NAME, "customer_token");

    const prevNodeEnv = process.env.NODE_ENV;
    const prevIsProd = process.env.IS_PRODUCTION;
    try {
        process.env.NODE_ENV = "production";
        process.env.IS_PRODUCTION = "true";
        const prodOpts = getAuthCookieOptions();
        assert.equal(prodOpts.httpOnly, true);
        assert.equal(prodOpts.secure, true);
        assert.equal(prodOpts.sameSite, "none");

        process.env.NODE_ENV = "development";
        process.env.IS_PRODUCTION = "false";
        const devClear = getAuthClearCookieOptions();
        assert.equal(devClear.httpOnly, true);
        assert.equal(devClear.secure, false);
        assert.equal(devClear.sameSite, "lax");
        assert.equal("maxAge" in devClear, false);

        const adminClear = getAdminClearCookieOptions();
        assert.equal(adminClear.httpOnly, true);
        assert.equal("maxAge" in adminClear, false);
    } finally {
        process.env.NODE_ENV = prevNodeEnv;
        process.env.IS_PRODUCTION = prevIsProd;
    }
});

test("requireSelfEmployeeParam allows own _id/numeric employeeid and blocks cross-employee access with 403", () => {
    const guard = requireSelfEmployeeParam("employeeId");

    let called = false;
    guard(
        { authenticatedEmployeeId: "650000000000000000000101", authenticatedEmployeeNumericId: 17, params: { employeeId: "650000000000000000000101" } },
        createMockRes(),
        () => { called = true; }
    );
    assert.equal(called, true);

    called = false;
    guard(
        { authenticatedEmployeeId: "650000000000000000000101", authenticatedEmployeeNumericId: 17, params: { employeeId: "17" } },
        createMockRes(),
        () => { called = true; }
    );
    assert.equal(called, true);

    const res403 = createMockRes();
    called = false;
    guard(
        { authenticatedEmployeeId: "650000000000000000000101", authenticatedEmployeeNumericId: 17, params: { employeeId: "650000000000000000000999" } },
        res403,
        () => { called = true; }
    );
    assert.equal(called, false);
    assert.equal(res403.statusCode, 403);

    const res401 = createMockRes();
    guard({ params: { employeeId: "17" } }, res401, () => { called = true; });
    assert.equal(res401.statusCode, 401);
});

test("requireSelfCustomerParam allows own _id/numeric customerid and blocks cross-customer access with 403", () => {
    const guard = requireSelfCustomerParam("customerId");

    let called = false;
    guard(
        { authenticatedCustomerId: "650000000000000000000202", authenticatedCustomerNumericId: 88, params: { customerId: "650000000000000000000202" } },
        createMockRes(),
        () => { called = true; }
    );
    assert.equal(called, true);

    called = false;
    guard(
        { authenticatedCustomerId: "650000000000000000000202", authenticatedCustomerNumericId: 88, params: { customerId: "88" } },
        createMockRes(),
        () => { called = true; }
    );
    assert.equal(called, true);

    const res403 = createMockRes();
    called = false;
    guard(
        { authenticatedCustomerId: "650000000000000000000202", authenticatedCustomerNumericId: 88, params: { customerId: "99" } },
        res403,
        () => { called = true; }
    );
    assert.equal(called, false);
    assert.equal(res403.statusCode, 403);
});

test("requireCustomerSession and requireEmployeeOrTenantSession reject missing/invalid tokens with 401", async () => {
    const custRes = createMockRes();
    let called = false;
    await requireCustomerSession({ headers: {}, cookies: {} }, custRes, () => {
        called = true;
    });
    assert.equal(called, false);
    assert.equal(custRes.statusCode, 401);

    const empTenantRes = createMockRes();
    called = false;
    await requireEmployeeOrTenantSession({ headers: {}, cookies: {} }, empTenantRes, () => {
        called = true;
    });
    assert.equal(called, false);
    assert.equal(empTenantRes.statusCode, 401);
});

test("issueOneTimeAuthCode stores SHA-256 hash instead of raw code and preserves Manager/Owner metadata", () => {
    const ownerDoc = {
        ownerfirstname: "Alice",
        ownerlastname: "Smith",
        impersonationCodes: [
            { codeHash: "old_expired", token: "x", expiresAt: Date.now() - 5000, used: false },
            { codeHash: "old_used", token: "y", expiresAt: Date.now() + 60000, used: true },
        ],
    };

    const rawCode = issueOneTimeAuthCode({
        ownerDoc,
        token: "jwt.manager.sample",
        userType: "Manager",
        employeeId: "650000000000000000000333",
        isImpersonated: false,
    });

    assert.equal(rawCode.length, 48);
    assert.equal(ownerDoc.impersonationCodes.length, 1);
    const saved = ownerDoc.impersonationCodes[0];
    assert.notEqual(saved.codeHash, rawCode);
    assert.equal(saved.userType, "Manager");
    assert.equal(saved.employeeId, "650000000000000000000333");
    assert.equal(saved.isImpersonated, false);
    assert.equal(saved.used, false);
});

test("requirePublicKioskScope blocks numeric enumeration and enforces active tenant/station", async () => {
    assert.equal(isStrictObjectId("1"), false);
    assert.equal(isStrictObjectId("not-an-id"), false);
    assert.equal(isStrictObjectId("650000000000000000000001"), true);

    const middleware = requirePublicKioskScope();
    const numericReq = {
        params: { ownerId: "1", branchId: "1" },
        headers: {},
        cookies: {},
        header: () => "",
        app: { locals: { mainDB: { models: {}, model: () => ({}) } } },
    };
    const numericRes = createMockRes();
    let nextCalled = false;
    await middleware(numericReq, numericRes, () => {
        nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(numericRes.statusCode, 403);

    const branchOnlyMiddleware = requirePublicKioskScope({ allowBranchOnlyGatewayLookup: true });
    const branchNumericRes = createMockRes();
    nextCalled = false;
    await branchOnlyMiddleware(
        {
            params: { branchId: "2" },
            headers: {},
            cookies: {},
            header: () => "",
            app: { locals: { mainDB: { models: {}, model: () => ({}) } } },
        },
        branchNumericRes,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(branchNumericRes.statusCode, 403);
});

test("verifyAndCapturePayment captures authorized Razorpay payments and rejects failed captures", async () => {
    const crypto = require("crypto");
    const razorpayPath = require.resolve("razorpay");
    const originalRazorpayExport = require.cache[razorpayPath]?.exports;
    const servicePath = require.resolve("../utils/paymentGatewayService");
    const originalServiceModule = require.cache[servicePath];

    let captureCalled = false;
    let fakeCaptureStatus = "captured";

    require.cache[razorpayPath] = {
        id: razorpayPath,
        filename: razorpayPath,
        loaded: true,
        exports: function MockRazorpay() {
            this.payments = {
                fetch: async () => ({
                    id: "pay_auth_123",
                    order_id: "order_rzp_123",
                    status: "authorized",
                    amount: 5000,
                    currency: "INR",
                }),
                capture: async (id, amount, currency) => {
                    captureCalled = true;
                    assert.equal(id, "pay_auth_123");
                    assert.equal(amount, 5000);
                    assert.equal(currency, "INR");
                    return { id, status: fakeCaptureStatus, amount, currency };
                },
            };
        },
    };
    delete require.cache[servicePath];

    try {
        const { verifyAndCapturePayment } = require("../utils/paymentGatewayService");
        const sig = crypto
            .createHmac("sha256", "rzp_test_secret")
            .update("order_rzp_123|pay_auth_123")
            .digest("hex");

        const result = await verifyAndCapturePayment({
            gatewayDoc: {
                razorpay: {
                    status: true,
                    mode: "sandbox",
                    razorpay_key_id: "rzp_test_id",
                    razorpay_key_secret: "rzp_test_secret",
                },
            },
            provider: "razorpay",
            expectedAmount: 50,
            expectedCurrency: "INR",
            verificationPayload: {
                razorpay_order_id: "order_rzp_123",
                razorpay_payment_id: "pay_auth_123",
                razorpay_signature: sig,
            },
        });
        assert.equal(captureCalled, true);
        assert.equal(result.verified, true);
        assert.equal(result.status, "paid");

        fakeCaptureStatus = "failed";
        await assert.rejects(
            () =>
                verifyAndCapturePayment({
                    gatewayDoc: {
                        razorpay: {
                            status: true,
                            mode: "sandbox",
                            razorpay_key_id: "rzp_test_id",
                            razorpay_key_secret: "rzp_test_secret",
                        },
                    },
                    provider: "razorpay",
                    expectedAmount: 50,
                    expectedCurrency: "INR",
                    verificationPayload: {
                        razorpay_order_id: "order_rzp_123",
                        razorpay_payment_id: "pay_auth_123",
                        razorpay_signature: sig,
                    },
                }),
            /capture failed/i
        );
    } finally {
        if (originalRazorpayExport) {
            require.cache[razorpayPath].exports = originalRazorpayExport;
        } else {
            delete require.cache[razorpayPath];
        }
        if (originalServiceModule) {
            require.cache[servicePath] = originalServiceModule;
        } else {
            delete require.cache[servicePath];
        }
    }
});

test("add_subscription_history blocks unpaid paid-plan bypass and ignores non-Admin free-plan overrides", async () => {
    const { add_subscription_history } = require("../controllers/AdminPanel/Subscription/subscriptionhistory-controller");
    const mockModels = {
        SubscriptionHistory: { findOne: async () => null, find: async () => [] },
        Plan: {
            findOne: async () => ({
                _id: "650000000000000000000002",
                planid: 2,
                planname: "Pro",
                plantype: "paid",
                planaccess: "unlimited",
                duration: "month",
                durationvalue: 1,
                price: 100,
                isdiscount: false,
                discount: 0,
                tax: 0,
                modules: { reporting: true },
                planlimits: [],
            }),
        },
        Owner: {
            findOne: async () => ({
                _id: "650000000000000000000001",
                ownerid: 5,
                ownerfirstname: "Test",
                ownerlastname: "Owner",
            }),
        },
        MiscSetting: {
            findOne: async () => ({ timeZone: "UTC", currencyid: 1 }),
        },
        Currency: {
            findOne: async () => ({ currencyid: 1, currency: "USD" }),
        },
        FiscalYearSetting: {
            findOne: async () => ({ fiscalyearid: 1, status: "Active" }),
        },
    };
    const fakeDb = {
        models: mockModels,
        model: (name) => mockModels[name] || { findOne: async () => null, find: async () => [] },
    };

    const resBypass = createMockRes();
    await add_subscription_history(
        {
            userType: "Owner",
            params: { ownerId: "650000000000000000000001" },
            body: { planId: "650000000000000000000002", modules: { finance: true } },
            db: fakeDb,
        },
        resBypass
    );
    assert.equal(resBypass.statusCode, 403, `Unexpected body: ${JSON.stringify(resBypass.body)}`);
    assert.match(resBypass.body?.message || "", /verified payment gateway/i);
});

test("requireEmployeeTenantOwnership blocks cross-tenant employee access and allows matching tenant", async () => {
    const { requireEmployeeTenantOwnership } = require("../middlewares/employeeSessionMiddleware");

    let nextCalled = false;
    await requireEmployeeTenantOwnership(
        {
            authenticatedEmployeeId: "650000000000000000000401",
            authenticatedEmployeeNumericId: 10,
            authenticatedEmployeeOwnerId: 5,
            params: { ownerId: "5" },
        },
        createMockRes(),
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, true);

    const crossTenantRes = createMockRes();
    nextCalled = false;
    await requireEmployeeTenantOwnership(
        {
            userRole: "employee",
            db: {
                models: {
                    JobHistory: {
                        findOne: () => ({
                            select: () => ({ lean: async () => null }),
                        }),
                    },
                },
            },
            authenticatedEmployeeId: "650000000000000000000401",
            authenticatedEmployeeNumericId: 10,
            authenticatedEmployeeOwnerId: 5,
            params: { ownerId: "99" },
        },
        crossTenantRes,
        () => {
            nextCalled = true;
        }
    );
    assert.equal(nextCalled, false);
    assert.equal(crossTenantRes.statusCode, 403);
});

test("resolveAuthoritativeOrderPricing rejects negative/zero qty, inactive items, and cross-branch addons", async () => {
    const { resolveAuthoritativeOrderPricing } = require("../utils/catalogPriceResolver");

    const catalogItems = [
        { itemid: 1, itemname: "Burger", status: true, branches: [{ branchid: 1, price: 10 }] },
        { itemid: 2, itemname: "Archived", status: false, branches: [{ branchid: 1, price: 15 }] },
    ];
    const addonsList = [
        { addonid: 7, addonname: "Cheese", status: true, branches: [{ branchid: 2, price: 3 }] },
    ];

    const negQtyRes = await resolveAuthoritativeOrderPricing({
        ownerDbConnection: { models: {} },
        branchId: 1,
        processedItems: [{ itemid: 1, itemname: "Burger", qty: -2, addons: [] }],
        catalogItems,
        dealsList: [],
        addonsList,
    });
    assert.equal(negQtyRes.errorStatus, 400);

    const inactiveRes = await resolveAuthoritativeOrderPricing({
        ownerDbConnection: { models: {} },
        branchId: 1,
        processedItems: [{ itemid: 2, itemname: "Archived", qty: 1, addons: [] }],
        catalogItems,
        dealsList: [],
        addonsList,
    });
    assert.equal(inactiveRes.errorStatus, 400);

    const crossBranchAddonRes = await resolveAuthoritativeOrderPricing({
        ownerDbConnection: { models: {} },
        branchId: 1,
        processedItems: [{ itemid: 1, itemname: "Burger", qty: 1, addons: [{ addonid: 7, addonname: "Cheese", addonqty: 1 }] }],
        catalogItems,
        dealsList: [],
        addonsList,
    });
    assert.equal(crossBranchAddonRes.errorStatus, 400);
});

test("stockadjustment add_adjustment rejects NaN, non-positive qty, and negative resulting balance", async () => {
    const dbManagerPath = require.resolve("../src/dbManager");
    const controllerPath = require.resolve("../controllers/OwnerPanel/Inventory/stockadjustment-controller");
    const origDbManagerModule = require.cache[dbManagerPath];
    const origControllerModule = require.cache[controllerPath];

    require.cache[dbManagerPath] = {
        id: dbManagerPath,
        filename: dbManagerPath,
        loaded: true,
        exports: {
            getDatabaseConnection: async () => ({
                model: (name) => {
                    if (name === "FiscalYear") return { findOne: async () => ({ fiscalyearid: 1 }) };
                    if (name === "InventoryItem") {
                        return {
                            findOne: async () => ({
                                ingredientid: 10,
                                ingredientname: "Flour",
                                baseunit: "kg",
                                branchstocks: [{ branchid: 1, currentstock: 3 }],
                            }),
                        };
                    }
                    return { findOne: async () => null };
                },
            }),
        },
    };
    delete require.cache[controllerPath];

    const fakeDb = {
        models: {},
        model: (name) => {
            if (name === "Owner") {
                return { findOne: async () => ({ _id: "650000000000000000000001", ownerid: 5, dbName: "owner_5" }) };
            }
            return { findOne: async () => null };
        },
    };

    try {
        const { add_adjustment } = require("../controllers/OwnerPanel/Inventory/stockadjustment-controller");

        const resNan = createMockRes();
        await add_adjustment(
            {
                db: fakeDb,
                params: { ownerId: "650000000000000000000001" },
                body: { branchid: 1, ingredientid: 10, adjustmenttype: "WASTAGE", quantity: "abc", reason: "Spoiled" },
            },
            resNan
        );
        assert.equal(resNan.statusCode, 400);
        assert.match(resNan.body?.message || "", /positive number/i);

        const resNegative = createMockRes();
        await add_adjustment(
            {
                db: fakeDb,
                params: { ownerId: "650000000000000000000001" },
                body: { branchid: 1, ingredientid: 10, adjustmenttype: "WASTAGE", quantity: 5, reason: "Spoiled" },
            },
            resNegative
        );
        assert.equal(resNegative.statusCode, 400);
        assert.match(resNegative.body?.message || "", /insufficient stock/i);
    } finally {
        if (origDbManagerModule) {
            require.cache[dbManagerPath] = origDbManagerModule;
        } else {
            delete require.cache[dbManagerPath];
        }
        if (origControllerModule) {
            require.cache[controllerPath] = origControllerModule;
        } else {
            delete require.cache[controllerPath];
        }
    }
});

test("Admin payment gateway controller encrypts stored secrets and masks returned secrets", async () => {
    const prevKey = process.env.JWT_KEY;
    process.env.JWT_KEY = "unit-test-secret-key-for-aes-gcm";
    const {
        get_payment_gateway_setting,
        update_payment_gateway_setting,
    } = require("../controllers/AdminPanel/System/Setting/paymentgateway-controller");

    const savedState = {
        razorpay: { razorpay_key_id: "rzp_live_1", razorpay_key_secret: "", razorpay_mode: "sandbox", status: true },
        paypal: { paypal_client_id: "", paypal_secret_key: "", paypal_mode: "sandbox", status: true },
        stripe: { stripe_publishable_key: "", stripe_secret_key: "", stripe_mode: "sandbox", status: true },
        markModified() { },
        async save() {
            return this;
        },
        toObject() {
            return {
                razorpay: { ...this.razorpay },
                paypal: { ...this.paypal },
                stripe: { ...this.stripe },
            };
        },
    };
    const fakeAdminDb = {
        models: {},
        model: () => ({
            findOne: async () => savedState,
        }),
    };

    try {
        const updateRes = createMockRes();
        await update_payment_gateway_setting(
            {
                db: fakeAdminDb,
                user: { adminfirstname: "Super", adminlastname: "Admin" },
                body: {
                    gateway: "razorpay",
                    razorpay_key_id: "rzp_live_1",
                    razorpay_key_secret: "plain_secret_9876",
                    razorpay_mode: "live",
                    status: true,
                },
            },
            updateRes
        );
        assert.equal(updateRes.statusCode, 200);
        assert.ok(savedState.razorpay.razorpay_key_secret.startsWith("enc:v1:"));
        assert.equal(updateRes.body?.razorpay?.razorpay_key_secret, "****9876");

        const getRes = createMockRes();
        await get_payment_gateway_setting({ db: fakeAdminDb }, getRes);
        assert.equal(getRes.statusCode, 200);
        assert.equal(getRes.body?.razorpay?.razorpay_key_secret, "****9876");
        assert.equal(getRes.body?.razorpay?.hasKeySecret, true);
    } finally {
        process.env.JWT_KEY = prevKey;
    }
});

test("admin logout clears cookie without maxAge and removeFcmToken pulls atomically without save()", async () => {
    const clearedCookies = [];
    const updateOneCalls = [];
    let saveCalled = false;

    const fakeAdminModel = {
        async updateOne(filter, update) {
            updateOneCalls.push({ filter, update });
            return { acknowledged: true, modifiedCount: 1 };
        },
        async updateMany() {
            throw new Error("updateMany should not be called when adminId is resolved");
        },
        async findById() {
            return {
                tokens: [],
                fcmTokens: [],
                save: async () => {
                    saveCalled = true;
                },
            };
        },
    };
    fakeAdminModel.findById = () => ({
        select: async () => ({ tokens: [], fcmTokens: [] }),
    });

    const fakeDb = {
        models: { Admin: fakeAdminModel },
        model: () => fakeAdminModel,
    };

    const logoutRes = {
        ...createMockRes(),
        clearCookie(name, options) {
            clearedCookies.push({ name, options });
        },
    };

    await adminController.logout_admin(
        {
            db: fakeDb,
            header: () => "",
            cookies: { [ADMIN_COOKIE_NAME]: "eyJhbGciOiJIUzI1NiJ9.eyJhZG1pbklkIjoiNmE0OWYwMDZkOGVjODkxNWViMmVhMDZmIn0.sig" },
            body: {},
        },
        logoutRes
    );

    assert.equal(logoutRes.statusCode, 200);
    assert.equal(clearedCookies.length, 1);
    assert.equal(clearedCookies[0].name, ADMIN_COOKIE_NAME);
    assert.equal("maxAge" in clearedCookies[0].options, false);

    const fcmRes = createMockRes();
    await adminController.removeFcmToken(
        {
            db: fakeDb,
            user: { _id: "6a49f006d8ec8915eb2ea06f" },
            body: { fcmToken: "  fcm-token-123  " },
        },
        fcmRes
    );

    assert.equal(fcmRes.statusCode, 200);
    assert.equal(fcmRes.body?.success, true);
    assert.equal(saveCalled, false);
    const fcmPullCall = updateOneCalls.find(
        (call) => call.update?.$pull?.fcmTokens?.token === "fcm-token-123"
    );
    assert.ok(fcmPullCall, "Expected atomic updateOne $pull for fcmTokens");
    assert.deepEqual(fcmPullCall.filter, { _id: "6a49f006d8ec8915eb2ea06f" });
});
