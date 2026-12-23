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
const FiscalYearSchema = require("../../../models/Owner/System/Setting/fiscalyear-model");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const {
    resolveAdminConnection,
    isOwnerModuleEnabled,
} = require("../../../utils/subscriptionModuleHelper");
const {
    getActivePublicGateways,
    resolveGatewayCredentials,
    createGatewaySession,
    verifyAndCapturePayment,
} = require("../../../utils/paymentGatewayService");
const {
    ensurePaymentTransactionPartialIndex,
    buildStripeAndPaypalReturnUrls,
    generateTransactionRef,
    acquireTxnLock,
} = require("../Payment/payment-checkout-controller");
const { resolveTenantCurrencyMeta } = require("../../../utils/currencyMetaHelper");
const {
    roundMoney,
    getGiftCardModels,
    resolveEffectiveGiftCardLimits,
    buildBranchCurrencyLookup,
    resolveGiftCardCurrencyMeta,
    buildGiftCardQrDataUrl,
} = require("../../../utils/giftCardHelpers");
const {
    findGiftCardForRedemption,
    resolveGiftCardInactiveReason,
    finalizeGiftCardPurchaseTransaction,
} = require("../../../utils/giftCardValidator");
const {
    normalizePhoneDigits,
    getCashbackModels,
} = require("../../../utils/cashbackHelpers");
const { extractCustomerTokenFromRequest } = require("../../../utils/cookieConfig");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const resolveAuthenticatedCustomer = async (req) => {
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

const resolveCustomerBusinessTenantContext = async (req, { ownerIdParam = null, businessIdParam = null, branchIdParam = null } = {}) => {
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

    const [giftCardsEnabled, cashbackEnabled] = await Promise.all([
        isOwnerModuleEnabled(adminDb, owner.ownerid, "giftcards"),
        isOwnerModuleEnabled(adminDb, owner.ownerid, "cashback"),
    ]);

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);

    let branchDoc = null;
    if (adminBranch?.branchid != null) {
        branchDoc = await BranchModel.findOne({ branchid: Number(adminBranch.branchid), businessid: resolvedBusiness.businessid }).lean();
    } else if (branchIdParam && isValidObjectIdString(branchIdParam)) {
        branchDoc = await BranchModel.findOne({ _id: String(branchIdParam).trim(), businessid: resolvedBusiness.businessid }).lean();
    } else if (branchIdParam && Number.isFinite(Number(branchIdParam))) {
        branchDoc = await BranchModel.findOne({ branchid: Number(branchIdParam), businessid: resolvedBusiness.businessid }).lean();
    }
    if (!branchDoc) {
        branchDoc = await BranchModel.findOne({ ownerid: owner.ownerid, businessid: resolvedBusiness.businessid, status: true })
            .sort({ branchid: 1 })
            .lean();
    }

    const miscSetting = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";

    return {
        adminDb,
        owner,
        business: resolvedBusiness,
        ownerDbConnection,
        giftCardsEnabled,
        cashbackEnabled,
        branchDoc,
        branchId: branchDoc?.branchid != null ? Number(branchDoc.branchid) : null,
        timeZone,
        dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
        timeFormat: miscSetting?.timeFormat || "hh:mm A",
        currencyDetails: {
            currency: branchDoc?.currency || "USD",
            currencysymbol: branchDoc?.currencysymbol || "$",
            currencyposition: branchDoc?.currencyposition || "left",
            decimal: branchDoc?.decimal ?? 2,
            thousandseparator: branchDoc?.thousandseparator || ",",
            decimalseparator: branchDoc?.decimalseparator || ".",
        },
    };
};

const sanitizePublicGiftCard = (card) => {
    if (!card) return null;
    const plain = card.toObject ? card.toObject() : { ...card };
    const canRevealCode = Boolean(plain.encryptedCardCode);
    delete plain.cardCodeHash;
    delete plain.pinHash;
    delete plain.encryptedCardCode;
    return {
        ...plain,
        canRevealCode,
    };
};

const enrichPublicGiftCardsWithQr = async (cards = [], extraFieldsFn = null) =>
    Promise.all(
        (Array.isArray(cards) ? cards : []).map(async (c) => {
            const base = sanitizePublicGiftCard(c);
            const qrCodeDataUrl = await buildGiftCardQrDataUrl(base?.qrToken);
            const extra = typeof extraFieldsFn === "function" ? extraFieldsFn(c, base) : {};
            return {
                ...base,
                ...(qrCodeDataUrl ? { qrCodeDataUrl } : {}),
                ...extra,
            };
        })
    );

/**
 * Shared handler: GET /GetGiftCardConfig/:businessId/:branchId
 */
const handleGetGiftCardConfig = async (req, res, contextResolver) => {
    try {
        const businessId = req.params.businessId ?? req.query.businessId ?? null;
        const branchId = req.params.branchId ?? req.query.branchId ?? null;

        const ctx = await contextResolver(req, { businessIdParam: businessId, branchIdParam: branchId });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { ownerDbConnection, business, giftCardsEnabled, cashbackEnabled, branchId: resolvedBranchId, currencyDetails } = ctx;
        const { GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);
        const { CashbackRuleModel } = getCashbackModels(ownerDbConnection);
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

        const [setting, gatewayDoc, rules] = await Promise.all([
            giftCardsEnabled ? GiftCardSettingModel.findOne({ businessid: business.businessid }).lean() : Promise.resolve(null),
            GatewayModel.findOne({ ownerid: Number(ctx.owner.ownerid), businessid: business.businessid }).lean(),
            cashbackEnabled
                ? CashbackRuleModel.find({ businessid: business.businessid, status: true })
                    .sort({ priority: -1, ruleId: 1 })
                    .select("ruleId title level branchids rewardType rewardValue maxCashbackPerOrder minOrderAmount currencyConfigs cashbackExpiryDays")
                    .lean()
                : Promise.resolve([]),
        ]);

        const paymentGateways = getActivePublicGateways(gatewayDoc, currencyDetails.currency);
        const { resolveEffectiveCashbackRule } = require("../../../utils/cashbackHelpers");
        const publicRules = (rules || [])
            .filter((r) =>
                r.level !== "branch" ||
                resolvedBranchId == null ||
                !Array.isArray(r.branchids) ||
                r.branchids.map(Number).includes(resolvedBranchId)
            )
            .map((r) => resolveEffectiveCashbackRule(r, currencyDetails.currency));

        const effectiveLimits = setting
            ? resolveEffectiveGiftCardLimits(setting, currencyDetails.currency)
            : null;

        return res.status(200).json({
            businessId: business.businessid,
            businessName: business.businessname || "",
            branchId: resolvedBranchId,
            giftCardsEnabled: Boolean(giftCardsEnabled && setting?.status !== false),
            giftCardsModuleSubscribed: Boolean(giftCardsEnabled),
            cashbackEnabled: Boolean(cashbackEnabled),
            config: setting
                ? {
                    settingId: setting.settingId,
                    status: Boolean(setting.status),
                    presetAmounts: effectiveLimits.presetAmounts,
                    allowCustomAmount: setting.allowCustomAmount !== false,
                    minCustomAmount: effectiveLimits.minCustomAmount,
                    maxCustomAmount: effectiveLimits.maxCustomAmount,
                    expiryDays: Number(setting.expiryDays || 0),
                }
                : null,
            activeCashbackRules: publicRules,
            paymentGateways,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in handleGetGiftCardConfig:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Shared handler: POST /CreateGiftCardPaymentSession
 */
const handleCreateGiftCardPaymentSession = async (req, res, contextResolver, defaultChannel = "user_app") => {
    try {
        const body = req.body || {};
        const businessIdParam = body.businessId ?? body.businessid ?? req.params.businessId;
        const branchIdParam = body.branchId ?? body.branchid ?? req.params.branchId;
        const provider = String(body.provider || body.gateway || "").trim().toLowerCase();

        if (!["razorpay", "stripe", "paypal"].includes(provider)) {
            return res.status(400).json({ message: "Valid payment gateway provider (razorpay, stripe, paypal) is required." });
        }

        const ctx = await contextResolver(req, { businessIdParam, branchIdParam });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.giftCardsEnabled) {
            return res.status(403).json({ message: "Gift Cards module is not active for this restaurant." });
        }

        const resolvedCust = await resolveAuthenticatedCustomer(req);
        if (resolvedCust.authError) {
            return res.status(401).json({ message: "Unauthorized customer session." });
        }
        const customer = resolvedCust.customer;

        const { owner, business, ownerDbConnection, branchId, currencyDetails } = ctx;
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
        const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const FiscalYearModel = ownerDbConnection.models.FiscalYear || ownerDbConnection.model("FiscalYear", FiscalYearSchema);
        const { GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);

        const [gatewayDoc, setting, activeFy, latestFy] = await Promise.all([
            GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: business.businessid }).lean(),
            GiftCardSettingModel.findOne({ businessid: business.businessid }).lean(),
            FiscalYearModel.findOne({ ownerid: Number(owner.ownerid), status: { $regex: /^active$/i } }).select("fiscalyearid").lean(),
            FiscalYearModel.findOne({ ownerid: Number(owner.ownerid) }).sort({ fiscalyearid: -1 }).select("fiscalyearid").lean(),
        ]);

        if (setting && setting.status === false) {
            return res.status(400).json({ message: "Gift Cards are currently disabled for this business." });
        }

        const creds = resolveGatewayCredentials(gatewayDoc, provider);
        if (!creds || !creds.status) {
            return res.status(400).json({ message: `${provider} payment gateway is not enabled for this business.` });
        }

        const fiscalyearid = activeFy?.fiscalyearid ?? latestFy?.fiscalyearid;
        if (!Number.isFinite(Number(fiscalyearid))) {
            return res.status(400).json({ message: "No fiscal year configured for payment checkout." });
        }

        const purpose = "gift_card_purchase";
        const amount = roundMoney(body.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({ message: "Amount must be greater than zero." });
        }

        const effectiveLimits = resolveEffectiveGiftCardLimits(setting, currencyDetails.currency);
        const presets = Array.isArray(effectiveLimits?.presetAmounts) ? effectiveLimits.presetAmounts.map(Number) : [];
        const isPresetMatch = presets.some((p) => Math.abs(p - amount) < 0.01);
        if (!isPresetMatch && setting) {
            if (setting.allowCustomAmount === false) {
                return res.status(400).json({ message: "Please select one of the preset gift card amounts." });
            }
            if (amount < Number(effectiveLimits.minCustomAmount || 1) || amount > Number(effectiveLimits.maxCustomAmount || 100000)) {
                return res.status(400).json({
                    message: `Gift card amount must be between ${effectiveLimits.minCustomAmount} and ${effectiveLimits.maxCustomAmount}.`,
                });
            }
        }
        const pendingPayload = {
            amount,
            currency: String(currencyDetails.currency || "USD").toUpperCase(),
            purchaserCustomerId: customer?.customerid ?? null,
            purchaserName: customer ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim() : String(body.purchaserName || "").trim(),
            purchaserEmail: customer?.email || String(body.purchaserEmail || "").trim(),
            purchaserPhone: customer?.phone || String(body.purchaserPhone || "").trim(),
            expiryDays: setting?.expiryDays ?? 0,
        };
        const targetEntityId = "";

        const currencyCode = String(currencyDetails.currency || "USD").toUpperCase();
        const transactionRef = generateTransactionRef();
        const channel = ["website", "user_app"].includes(String(body.channel || "").toLowerCase())
            ? String(body.channel).toLowerCase()
            : defaultChannel;

        const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
            req,
            provider,
            channel,
            rawSuccessUrl: body.successUrl || body.returnUrl,
            rawCancelUrl: body.cancelUrl,
            transactionRef,
        });

        const customerName = customer
            ? `${customer.customerfirstname || ""} ${customer.customerlastname || ""}`.trim()
            : String(body.purchaserName || "Guest").trim();
        const customerEmail = customer?.email || String(body.purchaserEmail || "").trim();
        const customerPhone = customer?.phone || String(body.purchaserPhone || "").trim();

        const session = await createGatewaySession({
            gatewayDoc,
            provider,
            amount,
            currency: currencyCode,
            purpose,
            description: `${business.businessname || "SavoryOps"} - Gift Card`,
            customer: { name: customerName, email: customerEmail, phone: customerPhone },
            receiptRef: transactionRef,
            successUrl,
            cancelUrl,
            metadata: {
                ownerId: String(owner.ownerid),
                businessId: String(business.businessid),
                branchId: branchId != null ? String(branchId) : "",
                transactionRef,
                purpose,
            },
        });

        const txnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId,
            businessId: business.businessid,
            currency: session.currency || currencyCode,
            source: currencyDetails,
        });

        const idempotencyKey = body.idempotencyKey ? String(body.idempotencyKey).trim() : undefined;
        const nowIso = new Date().toISOString();
        await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
        await PaymentTransactionModel.create({
            transactionRef,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            purpose,
            ownerid: Number(owner.ownerid),
            businessid: Number(business.businessid),
            branchid: branchId != null ? Number(branchId) : null,
            fiscalyearid: Number(fiscalyearid),
            customerid: customer?.customerid ?? null,
            customername: customerName,
            customerphone: customerPhone,
            channel,
            provider,
            mode: session.mode || creds.mode || "sandbox",
            providerOrderId: session.providerOrderId || "",
            providerSessionId: session.providerSessionId || "",
            ...txnCurrencyMeta,
            amount,
            status: "created",
            pendingPayload,
            targetEntityId,
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        let hostedCheckoutUrl = "";
        if (provider === "razorpay" && branchId != null) {
            const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
            const host = req.get("host") || "";
            if (host) {
                hostedCheckoutUrl = `${proto}://${host}/Customer/Order/RazorpayHostedCheckout/${encodeURIComponent(String(branchId))}/${encodeURIComponent(transactionRef)}?ownerId=${encodeURIComponent(String(owner.ownerid))}`;
            }
        }

        return res.status(200).json({
            transactionRef,
            purpose,
            provider,
            mode: session.mode || creds.mode || "sandbox",
            amount,
            currency: session.currency || currencyCode,
            session: {
                ...session,
                ...(hostedCheckoutUrl ? { hostedCheckoutUrl } : {}),
            },
        });
    } catch (error) {
        console.error("Error creating gift card payment session:", error);
        return res.status(400).json({ message: error.message || "Failed to initialize gift card payment session." });
    }
};

/**
 * Shared handler: POST /VerifyGiftCardPayment
 */
const handleVerifyGiftCardPayment = async (req, res, contextResolver) => {
    const body = req.body || {};
    const transactionRef = String(body.transactionRef || body.txn || "").trim();
    if (!transactionRef) {
        return res.status(400).json({ message: "transactionRef is required." });
    }

    const releaseLock = await acquireTxnLock(transactionRef);
    try {
        const businessIdParam = body.businessId ?? body.businessid ?? req.params.businessId;
        const branchIdParam = body.branchId ?? body.branchid ?? req.params.branchId;
        const ctx = await contextResolver(req, { businessIdParam, branchIdParam });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ownerDbConnection, business } = ctx;
        const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

        const [txn, gatewayDoc] = await Promise.all([
            PaymentTransactionModel.findOne({ transactionRef, businessid: business.businessid }),
            GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: business.businessid }).lean(),
        ]);

        if (!txn) return res.status(404).json({ message: "Payment transaction not found." });
        if (txn.purpose !== "gift_card_purchase") {
            return res.status(400).json({ message: "Transaction is not a gift card payment." });
        }

        const verificationResult = txn.status === "paid"
            ? { providerPaymentId: txn.providerPaymentId, providerOrderId: txn.providerOrderId, providerSessionId: txn.providerSessionId }
            : await verifyAndCapturePayment({
                gatewayDoc,
                provider: txn.provider,
                verificationPayload: body.verificationPayload || body,
                expectedAmount: Number(txn.amount),
                expectedCurrency: String(txn.currency || "USD"),
                txn,
            });

        const finalized = await finalizeGiftCardPurchaseTransaction({ owner, ownerDbConnection, txn, verificationResult });

        if (finalized.errorStatus) {
            return res.status(finalized.errorStatus).json({ message: finalized.errorMessage });
        }

        const qrCodeDataUrl = await buildGiftCardQrDataUrl(finalized.giftCard?.qrToken);
        const { branchDoc, currencyDetails } = ctx;
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", BranchSchema);
        const bizBranches = await BranchModel.find({ businessid: ctx.business.businessid })
            .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
            .lean();
        const cardMeta = resolveGiftCardCurrencyMeta(
            finalized.giftCard,
            buildBranchCurrencyLookup(bizBranches),
            currencyDetails
        );

        return res.status(200).json({
            success: true,
            alreadyProcessed: Boolean(finalized.alreadyProcessed),
            giftCard: {
                ...sanitizePublicGiftCard(finalized.giftCard),
                ...cardMeta,
                issuedBranchName: cardMeta.issuedBranchName || branchDoc?.branchname || "",
                ...(qrCodeDataUrl ? { qrCodeDataUrl } : {}),
            },
            ...(finalized.plainCode ? { plainCode: finalized.plainCode } : {}),
            transactionRef: txn.transactionRef,
            status: txn.status,
        });
    } catch (error) {
        console.error("Error verifying gift card payment:", error);
        return res.status(400).json({ message: error.message || "Gift card payment verification failed." });
    } finally {
        releaseLock();
    }
};

/**
 * Shared handler: POST /CheckGiftCardBalance
 */
const handleCheckGiftCardBalance = async (req, res, contextResolver) => {
    try {
        const body = req.body || {};
        const ctx = await contextResolver(req, {
            businessIdParam: body.businessId ?? body.businessid ?? req.query.businessId,
            branchIdParam: body.branchId ?? body.branchid ?? req.query.branchId,
        });
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        if (!ctx.giftCardsEnabled) {
            return res.status(403).json({ message: "Gift Cards module is not enabled for this business." });
        }

        const { ownerDbConnection, business, currencyDetails } = ctx;
        const { GiftCardModel, GiftCardSettingModel } = getGiftCardModels(ownerDbConnection);
        const [setting, card] = await Promise.all([
            GiftCardSettingModel.findOne({ businessid: business.businessid }).lean(),
            findGiftCardForRedemption(GiftCardModel, business.businessid, {
                giftCardId: body.giftCardId,
                code: body.code || body.giftCardCode,
                qrToken: body.qrToken,
            }),
        ]);

        if (setting && setting.status === false) {
            return res.status(400).json({ message: "Gift Cards are currently disabled for this business." });
        }
        if (!card) return res.status(404).json({ message: "Gift card not found." });

        const activeCurr = String(currencyDetails?.currency || "").trim().toUpperCase();
        const cardCurr = String(card.currency || "").trim().toUpperCase();
        const enforceCurrencyMatch = body.validateCurrency === true || body.validateCurrency === "true";
        if (enforceCurrencyMatch) {
            const inactiveReason = resolveGiftCardInactiveReason(card);
            if (inactiveReason) {
                return res.status(400).json({
                    valid: false,
                    status: inactiveReason.status,
                    message: inactiveReason.message,
                });
            }
        }
        if (enforceCurrencyMatch && activeCurr && cardCurr && activeCurr !== cardCurr) {
            return res.status(400).json({
                valid: false,
                message: `Gift card currency (${cardCurr}) does not match order currency (${activeCurr}).`,
            });
        }

        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", BranchSchema);
        const bizBranches = await BranchModel.find({ businessid: business.businessid })
            .select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
            .lean();
        const cardMeta = resolveGiftCardCurrencyMeta(
            card,
            buildBranchCurrencyLookup(bizBranches),
            currencyDetails
        );

        const sanitized = sanitizePublicGiftCard(card);
        const qrCodeDataUrl = await buildGiftCardQrDataUrl(sanitized?.qrToken);
        return res.status(200).json({
            valid: card.status === "active" && roundMoney(card.currentBalance) > 0,
            giftCard: {
                ...sanitized,
                ...cardMeta,
                ...(qrCodeDataUrl ? { qrCodeDataUrl } : {}),
            },
            currencyDetails: cardMeta.currencyDetails,
        });
    } catch (error) {
        console.error("Error in handleCheckGiftCardBalance:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_gift_card_config = (req, res) =>
    handleGetGiftCardConfig(req, res, resolveCustomerBusinessTenantContext);

const create_gift_card_payment_session = (req, res) =>
    handleCreateGiftCardPaymentSession(req, res, resolveCustomerBusinessTenantContext, "user_app");

const verify_gift_card_payment = (req, res) =>
    handleVerifyGiftCardPayment(req, res, resolveCustomerBusinessTenantContext);

const check_gift_card_balance = (req, res) =>
    handleCheckGiftCardBalance(req, res, resolveCustomerBusinessTenantContext);

/**
 * GET /Customer/GiftCards/MyGiftCards (and /:customerId)
 * Returns only Gift Cards belonging to or claimed by the authenticated customer.
 */
const get_my_gift_cards = async (req, res) => {
    try {
        const adminDb = (await resolveAdminConnection(req)) || req.db;
        if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });

        const resolved = await resolveAuthenticatedCustomer(req);
        if (resolved.authError) return res.status(401).json({ message: "Unauthorized customer session." });
        const customer = resolved.customer;
        if (!customer) return res.status(401).json({ message: "Customer authentication is required." });

        const digits = normalizePhoneDigits(customer.phone || "");
        const filterBusinessId = req.query?.businessId ? Number(req.query.businessId) : null;
        const rawFilterOwnerId = req.query?.ownerId ?? req.query?.ownerid ?? null;
        const filterOwnerId = rawFilterOwnerId != null && String(rawFilterOwnerId).trim() !== "" && Number.isFinite(Number(rawFilterOwnerId))
            ? Number(rawFilterOwnerId)
            : null;

        const SubHistModel = adminDb.models?.SubscriptionHistory || SubscriptionHistory(adminDb);
        const activeSubOwnerIds = await SubHistModel.distinct("ownerid", {
            status: { $regex: /^active$/i },
        });
        const numericOwnerIds = activeSubOwnerIds
            .map(Number)
            .filter(Number.isFinite)
            .filter((oid) => filterOwnerId == null || oid === filterOwnerId);
        if (numericOwnerIds.length === 0) {
            return res.status(200).json({ giftCards: [] });
        }

        const [owners, businesses, branches] = await Promise.all([
            Owner(adminDb).find({ ownerid: { $in: numericOwnerIds } }).select("ownerid dbName").lean(),
            Business_Admin(adminDb)
                .find({
                    ownerid: { $in: numericOwnerIds },
                    status: true,
                    ...(Number.isFinite(filterBusinessId) ? { businessid: filterBusinessId } : {}),
                })
                .select("ownerid businessid businessname imageUrl")
                .lean(),
            Branch_Admin(adminDb)
                .find({ ownerid: { $in: numericOwnerIds }, status: true })
                .select("ownerid businessid branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator")
                .lean(),
        ]);

        const businessesByOwner = new Map();
        for (const b of businesses) {
            const list = businessesByOwner.get(Number(b.ownerid)) || [];
            list.push(b);
            businessesByOwner.set(Number(b.ownerid), list);
        }
        const branchLookup = buildBranchCurrencyLookup(branches);
        const { byBiz: branchByBiz } = branchLookup;

        const giftCards = [];
        await Promise.all(
            owners.map(async (own) => {
                if (!own.dbName) return;
                const ownerBizList = businessesByOwner.get(Number(own.ownerid)) || [];
                if (ownerBizList.length === 0) return;

                const giftCardsSubEnabled = await isOwnerModuleEnabled(adminDb, own.ownerid, "giftcards");
                if (!giftCardsSubEnabled) return;

                const conn = await getDatabaseConnection(own.dbName);
                const { GiftCardModel } = getGiftCardModels(conn);

                for (const biz of ownerBizList) {
                    const brMeta = branchByBiz.get(Number(biz.businessid)) || {};
                    const currencyDetails = {
                        currency: brMeta.currency || "USD",
                        currencysymbol: brMeta.currencysymbol || "$",
                        decimal: brMeta.decimal ?? 2,
                    };

                    const gcClauses = [{ claimedByCustomerId: Number(customer.customerid) }, { purchaserCustomerId: Number(customer.customerid) }];
                    if (customer.email) gcClauses.push({ purchaserEmail: customer.email });
                    if (digits.length >= 6) {
                        const tail = digits.slice(-10);
                        gcClauses.push({ purchaserPhone: { $regex: `${tail}$` } });
                    }
                    const cards = await GiftCardModel.find({
                        businessid: Number(biz.businessid),
                        status: { $ne: "pending_payment" },
                        $or: gcClauses,
                    })
                        .select("-cardCodeHash -pinHash")
                        .sort({ createdAt: -1 })
                        .lean();

                    const enriched = await enrichPublicGiftCardsWithQr(cards, (c) => ({
                        ...resolveGiftCardCurrencyMeta(c, branchLookup, currencyDetails),
                        businessname: biz.businessname || "",
                        businessImageUrl: biz.imageUrl || "",
                    }));
                    giftCards.push(...enriched);
                }
            })
        );

        return res.status(200).json({ giftCards });
    } catch (error) {
        console.error("Error in get_my_gift_cards:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    resolveAuthenticatedCustomer,
    resolveCustomerBusinessTenantContext,
    handleGetGiftCardConfig,
    handleCreateGiftCardPaymentSession,
    handleVerifyGiftCardPayment,
    handleCheckGiftCardBalance,
    enrichPublicGiftCardsWithQr,
    get_gift_card_config,
    create_gift_card_payment_session,
    verify_gift_card_payment,
    check_gift_card_balance,
    get_my_gift_cards,
};
