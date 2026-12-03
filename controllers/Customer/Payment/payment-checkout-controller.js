const crypto = require("crypto");
const QRCode = require("qrcode");
const Owner = require("../../../models/UserType/owner-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BusinessSchema = require("../../../models/Owner/Main/business-model");
const OrderSchema = require("../../../models/Owner/Home/Order-model");
const CustomerOrderSchema = require("../../../models/Customer/Order/order-model");
const OwnerPaymentGatewaySchema = require("../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../models/Owner/Finance/payment-transaction-model");
const FiscalYearSchema = require("../../../models/Owner/System/Setting/fiscalyear-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
const { finalizeMembershipTransaction } = require("../../../utils/membershipHelpers");
const {
    getActivePublicGateways,
    resolveGatewayCredentials,
    createGatewaySession,
    verifyAndCapturePayment,
    verifyWebhookSignature,
    issueGatewayRefund,
} = require("../../../utils/paymentGatewayService");
const {
    prepareCustomerOrderContext,
    createCustomerOrderFromPrepared,
} = require("../Order/order-controller");

const activeTxnLocks = new Map();
const repairedTxnIndexDbs = new Set();

const ensurePaymentTransactionPartialIndex = async (PaymentTransactionModel) => {
    const dbKey = PaymentTransactionModel?.db?.name || "";
    if (!dbKey || repairedTxnIndexDbs.has(dbKey)) return;
    try {
        const col = PaymentTransactionModel.collection;
        const indexes = await col.indexes();
        const legacy = indexes.find((idx) => idx.name === "businessid_1_idempotencyKey_1" && !idx.partialFilterExpression);
        if (legacy) {
            await col.dropIndex("businessid_1_idempotencyKey_1").catch(() => { });
            await col.createIndex(
                { businessid: 1, idempotencyKey: 1 },
                { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
            );
        }
        repairedTxnIndexDbs.add(dbKey);
    } catch (err) {
        console.warn("[PaymentTransaction] Index check skipped:", err.message);
    }
};

const acquireTxnLock = (key) => {
    if (!key) return Promise.resolve(() => { });
    const previous = activeTxnLocks.get(key) || Promise.resolve();
    let releaseCurrent;
    const current = new Promise((resolve) => {
        releaseCurrent = resolve;
    });
    const chained = previous.then(() => current);
    activeTxnLocks.set(key, chained);

    return previous.then(() => () => {
        releaseCurrent();
        if (activeTxnLocks.get(key) === chained) {
            activeTxnLocks.delete(key);
        }
    });
};

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const resolveBranchGatewayContext = async (req, branchParam, ownerIdParam = null, businessIdParam = null) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }

    let owner = null;
    let branchAdmin = null;
    let fallbackBranchLookupId = null;

    if (branchParam) {
        const branchQuery = isValidObjectIdString(branchParam)
            ? { _id: String(branchParam).trim() }
            : (Number.isFinite(Number(branchParam)) ? { branchid: Number(branchParam) } : null);
        if (!branchQuery) {
            return { errorStatus: 400, errorMessage: "Valid branchid is required." };
        }
        branchAdmin = await Branch_Admin(adminDb).findOne(branchQuery).lean();
        if (branchAdmin) {
            owner = await Owner(adminDb).findOne({ ownerid: branchAdmin.ownerid }).lean();
        } else if (ownerIdParam) {
            // Public POS passes the tenant DB's Branch _id alongside ownerId
            const ownerQuery = isValidObjectIdString(ownerIdParam)
                ? { _id: String(ownerIdParam).trim() }
                : (Number.isFinite(Number(ownerIdParam)) ? { ownerid: Number(ownerIdParam) } : null);
            if (ownerQuery) {
                owner = await Owner(adminDb).findOne(ownerQuery).lean();
                fallbackBranchLookupId = branchQuery;
            }
        }
        if (!branchAdmin && !owner) {
            return { errorStatus: 404, errorMessage: "Branch not found." };
        }
    } else if (ownerIdParam) {
        const ownerQuery = isValidObjectIdString(ownerIdParam)
            ? { _id: String(ownerIdParam).trim() }
            : (Number.isFinite(Number(ownerIdParam)) ? { ownerid: Number(ownerIdParam) } : null);
        if (!ownerQuery) {
            return { errorStatus: 400, errorMessage: "Valid ownerId is required." };
        }
        owner = await Owner(adminDb).findOne(ownerQuery).lean();
    } else {
        return { errorStatus: 400, errorMessage: "branchId or ownerId is required." };
    }

    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner database not found." };
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
    const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", BusinessSchema);
    const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
    const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);

    let branchData = null;
    if (branchAdmin) {
        branchData = await BranchModel.findOne({ branchid: branchAdmin.branchid }).lean();
        if (!branchData) {
            return { errorStatus: 404, errorMessage: "Branch not found in owner database." };
        }
    } else if (fallbackBranchLookupId) {
        branchData = await BranchModel.findOne(fallbackBranchLookupId).lean();
        if (!branchData) {
            return { errorStatus: 404, errorMessage: "Branch not found in owner database." };
        }
    }

    const effectiveBusinessId = businessIdParam != null && Number.isFinite(Number(businessIdParam))
        ? Number(businessIdParam)
        : (branchData ? Number(branchData.businessid) : null);

    if (effectiveBusinessId === null) {
        return { errorStatus: 400, errorMessage: "Valid businessid is required." };
    }

    const [business, gatewayDoc] = await Promise.all([
        BusinessModel.findOne({ businessid: effectiveBusinessId }).lean(),
        GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: effectiveBusinessId }).lean(),
    ]);

    return {
        adminDb,
        owner,
        ownerDbConnection,
        branchData,
        business,
        businessId: effectiveBusinessId,
        gatewayDoc,
        PaymentTransactionModel,
    };
};

const generateTransactionRef = () =>
    `TXN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

const appendQueryParam = (baseUrl, key, value) => {
    if (!baseUrl) return "";
    const sep = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${sep}${key}=${value}`;
};

const getRequestBaseUrl = (req) => {
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const host = req.get("host") || "";
    return host ? `${proto}://${host}` : "";
};

const buildStripeAndPaypalReturnUrls = ({ req, provider, channel, rawSuccessUrl, rawCancelUrl, transactionRef }) => {
    const origin = req.headers.origin || (req.headers.referer ? req.headers.referer.split("?")[0].replace(/\/[^/]*$/, "") : "");
    const appBase = channel === "user_app" ? getRequestBaseUrl(req) : "";
    const defaultSuccess = channel === "user_app"
        ? (appBase ? `${appBase}/Customer/Order/AppPaymentCallback` : "")
        : (origin ? `${origin}/checkout` : "");
    const defaultCancel = defaultSuccess;

    let successUrl = String(rawSuccessUrl || defaultSuccess).trim();
    let cancelUrl = String(rawCancelUrl || defaultCancel).trim();

    if (successUrl) {
        if (!successUrl.includes("txn=")) {
            successUrl = appendQueryParam(successUrl, "txn", encodeURIComponent(transactionRef));
        }
        if (provider === "stripe" && !successUrl.includes("{CHECKOUT_SESSION_ID}")) {
            successUrl = appendQueryParam(successUrl, "session_id", "{CHECKOUT_SESSION_ID}");
        }
        if (!successUrl.includes("payment_status=")) {
            successUrl = appendQueryParam(successUrl, "payment_status", "success");
        }
    }

    if (cancelUrl) {
        if (!cancelUrl.includes("txn=")) {
            cancelUrl = appendQueryParam(cancelUrl, "txn", encodeURIComponent(transactionRef));
        }
        if (!cancelUrl.includes("payment_status=")) {
            cancelUrl = appendQueryParam(cancelUrl, "payment_status", "cancel");
        }
    }

    return { successUrl, cancelUrl };
};

/**
 * Returns public online gateway capabilities (no secret keys) for Website & Customer App.
 */
const get_active_payment_gateways = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId || req.params.ownerid || req.query.ownerId || req.query.ownerid || null;
        const branchIdParam = req.params.branchId || req.params.branchid || req.query.branchId || req.query.branchid;
        const businessIdParam = req.params.businessId || req.params.businessid || req.query.businessId || req.query.businessid || null;

        const ctx = await resolveBranchGatewayContext(req, branchIdParam, ownerIdParam, businessIdParam);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const currencyCode = String(ctx.branchData?.currency || "USD").toUpperCase();
        const capability = getActivePublicGateways(ctx.gatewayDoc, currencyCode);

        return res.status(200).json({
            businessid: ctx.businessId,
            branchid: ctx.branchData?.branchid ?? null,
            currency: currencyCode,
            currencysymbol: ctx.branchData?.currencysymbol || "$",
            ...capability,
        });
    } catch (error) {
        console.error("Error fetching public active payment gateways:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Finalizes a verified `PaymentTransaction` into an actual confirmed Order (idempotently).
 * If post-capture order validation fails (e.g. Dine-in table snatched during checkout),
 * triggers an automatic gateway refund so customers are never left charged without an order.
 */
const finalizeOrderTransaction = async ({
    adminDb,
    owner,
    ownerDbConnection,
    gatewayDoc,
    txn,
    verificationResult = {},
}) => {
    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
    await connectCustomerDB();
    const customerDbConnection = getCustomerDBConnection();
    const CustomerOrderModel = customerDbConnection
        ? (customerDbConnection.models.CustomerOrder || customerDbConnection.model("CustomerOrder", CustomerOrderSchema))
        : null;

    if (txn.status === "paid" && txn.targetEntityId) {
        const existingOrder = await OrderModel.findOne({
            branchid: Number(txn.branchid),
            orderno: Number(txn.targetEntityId),
            paymentTransactionRef: txn.transactionRef,
        });
        const existingCustomerOrder = CustomerOrderModel
            ? await CustomerOrderModel.findOne({
                branchid: Number(txn.branchid),
                orderno: Number(txn.targetEntityId),
                paymentTransactionRef: txn.transactionRef,
            })
            : null;
        return {
            alreadyProcessed: true,
            order: existingOrder,
            customerOrder: existingCustomerOrder,
            transaction: txn,
        };
    }

    const pending = txn.pendingPayload || {};
    const providerPaymentId = verificationResult.providerPaymentId || txn.providerPaymentId || "";
    const providerOrderId = verificationResult.providerOrderId || txn.providerOrderId || "";
    const providerSessionId = verificationResult.providerSessionId || txn.providerSessionId || "";

    // Branch A: Completing payment for an existing POS / Owner / Cashier order via Pay-by-QR/Link
    if (pending.existingOrderId || pending.existingOrderNo) {
        const orderFilter = pending.existingOrderId && isValidObjectIdString(pending.existingOrderId)
            ? { _id: String(pending.existingOrderId).trim() }
            : { branchid: Number(txn.branchid), orderno: Number(pending.existingOrderNo) };
        const existingOrder = await OrderModel.findOne(orderFilter);
        if (!existingOrder) {
            return handlePostCaptureFailure({
                txn,
                gatewayDoc,
                providerPaymentId,
                providerOrderId,
                providerSessionId,
                failureReason: "Target order not found while confirming payment link.",
                statusCode: 404,
            });
        }

        const nowIso = new Date().toISOString();
        existingOrder.paymentstatus = "Paid";
        existingOrder.paymentmethod = "Online";
        existingOrder.paymentTransactionRef = txn.transactionRef;
        existingOrder.paymentProvider = txn.provider;
        existingOrder.providerPaymentId = providerPaymentId;
        if (!existingOrder.paymentconfirmemployee) {
            existingOrder.paymentconfirmemployee = pending.collectedByName || "Online Payment";
        }
        existingOrder.updatedAt = nowIso;
        existingOrder.statusLogs = Array.isArray(existingOrder.statusLogs) ? existingOrder.statusLogs : [];
        existingOrder.statusLogs.push({
            newStatus: "Payment Confirmed",
            updatedByEmployeeName: pending.collectedByName || "Online Payment",
            updatedAt: nowIso,
        });
        await existingOrder.save();

        let existingCustomerOrder = null;
        if (CustomerOrderModel) {
            existingCustomerOrder = await CustomerOrderModel.findOne({
                branchid: Number(existingOrder.branchid),
                orderno: Number(existingOrder.orderno),
            });
            if (existingCustomerOrder) {
                existingCustomerOrder.paymentstatus = "Paid";
                existingCustomerOrder.paymentmethod = "Online";
                existingCustomerOrder.paymentTransactionRef = txn.transactionRef;
                existingCustomerOrder.paymentProvider = txn.provider;
                existingCustomerOrder.providerPaymentId = providerPaymentId;
                existingCustomerOrder.updatedAt = nowIso;
                await existingCustomerOrder.save().catch(() => { });
            }
        }

        txn.status = "paid";
        txn.providerOrderId = providerOrderId;
        txn.providerSessionId = providerSessionId;
        txn.providerPaymentId = providerPaymentId;
        txn.targetEntityId = String(existingOrder.orderno);
        txn.failureReason = "";
        txn.updatedAt = nowIso;
        await txn.save();

        return {
            alreadyProcessed: false,
            order: existingOrder,
            customerOrder: existingCustomerOrder,
            transaction: txn,
            owner,
        };
    }

    const pendingBody = {
        ...(pending.body || {}),
        paymentmethod: "Online",
        paymentstatus: "Paid",
    };

    const prepared = await prepareCustomerOrderContext({
        adminDb,
        customerid: pending.customerid ?? txn.customerid,
        branchid: pending.branchid ?? txn.branchid,
        reqBody: pendingBody,
        originalUrl: pending.originalUrl || "",
        redeemCoupon: true,
    });

    if (prepared.errorStatus) {
        const failureReason = prepared.errorMessage || "Order validation failed after payment capture.";
        return handlePostCaptureFailure({
            txn,
            gatewayDoc,
            providerPaymentId,
            providerOrderId,
            providerSessionId,
            failureReason,
            statusCode: prepared.errorStatus,
        });
    }

    let order = null;
    let customerOrder = null;
    try {
        const created = await createCustomerOrderFromPrepared(prepared, {
            paymentTransactionRef: txn.transactionRef,
            paymentProvider: txn.provider,
            providerPaymentId,
        });
        order = created.order;
        customerOrder = created.customerOrder;
    } catch (persistErr) {
        return handlePostCaptureFailure({
            txn,
            gatewayDoc,
            providerPaymentId,
            providerOrderId,
            providerSessionId,
            failureReason: persistErr.message || "Order creation failed after payment capture.",
            statusCode: 500,
        });
    }

    txn.status = "paid";
    txn.providerOrderId = providerOrderId;
    txn.providerSessionId = providerSessionId;
    txn.providerPaymentId = providerPaymentId;
    txn.targetEntityId = String(order.orderno);
    txn.failureReason = "";
    txn.updatedAt = new Date().toISOString();
    await txn.save();

    return {
        alreadyProcessed: false,
        order,
        customerOrder,
        transaction: txn,
        owner,
    };
};

const handlePostCaptureFailure = async ({
    txn,
    gatewayDoc,
    providerPaymentId,
    providerOrderId,
    providerSessionId,
    failureReason,
    statusCode = 409,
}) => {
    const nowIso = new Date().toISOString();
    txn.providerOrderId = providerOrderId || txn.providerOrderId;
    txn.providerSessionId = providerSessionId || txn.providerSessionId;
    txn.providerPaymentId = providerPaymentId || txn.providerPaymentId;
    txn.failureReason = failureReason;
    txn.status = "paid";

    let autoRefunded = false;
    if (providerPaymentId && gatewayDoc) {
        try {
            const refundRes = await issueGatewayRefund({
                gatewayDoc,
                provider: txn.provider,
                providerPaymentId,
                amount: txn.amount,
                currency: txn.currency,
                reason: `Auto-refund: ${failureReason}`.slice(0, 200),
            });
            txn.status = "refunded";
            txn.refundedTotal = txn.amount;
            txn.refunds.push({
                refundId: `RFD-${Date.now().toString(36).toUpperCase()}`,
                providerRefundId: refundRes.providerRefundId || "",
                amount: txn.amount,
                reason: failureReason,
                status: refundRes.status || "succeeded",
                refundedBy: "System Auto-Refund",
                refundedAt: nowIso,
            });
            autoRefunded = true;
        } catch (refundErr) {
            console.error(`[PaymentCheckout] Auto-refund failed for ${txn.transactionRef}:`, refundErr.message);
        }
    }

    txn.updatedAt = nowIso;
    await txn.save();

    return {
        errorStatus: statusCode === 404 ? 409 : statusCode,
        errorMessage: autoRefunded
            ? `${failureReason} Your payment has been automatically refunded.`
            : `${failureReason} Please contact support with reference ${txn.transactionRef}.`,
        autoRefunded,
        transactionRef: txn.transactionRef,
    };
};

/**
 * Dispatches verified payment finalization by `txn.purpose` so Razorpay hosted checkout,
 * Stripe/PayPal PayLink callbacks, and webhooks share one unified finalizer path.
 */
const create_order_payment_session = async (req, res) => {
    try {
        const branchIdParam = req.params.branchid || req.params.branchId || req.body.branchid;
        const customerIdParam = req.params.customerid || req.params.customerId || req.body.customerid || req.user?._id || "";
        const provider = String(req.body?.provider || req.body?.gateway || "").trim().toLowerCase();
        const idempotencyKey = req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim() : undefined;

        if (!["razorpay", "stripe", "paypal"].includes(provider)) {
            return res.status(400).json({ message: "Valid payment gateway provider (razorpay, stripe, paypal) is required." });
        }

        const ctx = await resolveBranchGatewayContext(req, branchIdParam);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const { PaymentTransactionModel, gatewayDoc } = ctx;
        if (idempotencyKey) {
            const existingTxn = await PaymentTransactionModel.findOne({
                businessid: ctx.businessId,
                idempotencyKey,
            });
            if (existingTxn && existingTxn.status === "paid" && existingTxn.targetEntityId) {
                return res.status(200).json({
                    alreadyPaid: true,
                    transactionRef: existingTxn.transactionRef,
                    targetEntityId: existingTxn.targetEntityId,
                });
            }
        }

        const creds = resolveGatewayCredentials(gatewayDoc, provider);
        if (!creds || !creds.status) {
            return res.status(400).json({ message: `${provider} payment gateway is not enabled for this business.` });
        }

        const prepared = await prepareCustomerOrderContext({
            adminDb: ctx.adminDb,
            customerid: customerIdParam,
            branchid: ctx.branchData.branchid,
            reqBody: { ...req.body, paymentmethod: "Online" },
            originalUrl: req.originalUrl,
            redeemCoupon: false,
        });

        if (prepared.errorStatus) {
            return res.status(prepared.errorStatus).json({ message: prepared.errorMessage });
        }

        const payableAmount = Number(prepared.billingResult?.totalprice || 0);
        if (!Number.isFinite(payableAmount) || payableAmount <= 0) {
            return res.status(400).json({ message: "Order total must be greater than zero for online payment." });
        }

        const resolvedFiscalYearId = prepared.fiscalYear?.fiscalyearid != null
            ? Number(prepared.fiscalYear.fiscalyearid)
            : null;
        if (!Number.isFinite(resolvedFiscalYearId)) {
            return res.status(400).json({ message: "No active fiscal year found for online payment." });
        }

        const currencyCode = String(prepared.branchData.currency || req.body?.currency || "USD").toUpperCase();
        const transactionRef = generateTransactionRef();
        const defaultChannel = String(req.originalUrl || "").startsWith("/Website") ? "website" : "user_app";
        const channel = ["website", "user_app"].includes(String(req.body?.channel || "").toLowerCase())
            ? String(req.body.channel).toLowerCase()
            : defaultChannel;

        const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
            req,
            provider,
            channel,
            rawSuccessUrl: req.body?.successUrl || req.body?.returnUrl,
            rawCancelUrl: req.body?.cancelUrl,
            transactionRef,
        });

        const session = await createGatewaySession({
            gatewayDoc,
            provider,
            amount: payableAmount,
            currency: currencyCode,
            purpose: "order",
            description: `${ctx.branchData.businessname || "SavoryOps"} - Order Checkout`,
            customer: {
                name: `${prepared.customer.customerfirstname || ""} ${prepared.customer.customerlastname || ""}`.trim(),
                email: prepared.customer.email || "",
                phone: prepared.customer.phone || "",
            },
            receiptRef: transactionRef,
            successUrl,
            cancelUrl,
            metadata: {
                ownerId: String(ctx.owner.ownerid),
                businessId: String(ctx.businessId),
                branchId: String(ctx.branchData.branchid),
                transactionRef,
                purpose: "order",
            },
        });

        const nowIso = new Date().toISOString();
        await ensurePaymentTransactionPartialIndex(PaymentTransactionModel);
        await PaymentTransactionModel.create({
            transactionRef,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            purpose: "order",
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(ctx.businessId),
            branchid: Number(ctx.branchData.branchid),
            fiscalyearid: resolvedFiscalYearId,
            customerid: Number(prepared.customer.customerid),
            customername: `${prepared.customer.customerfirstname || ""} ${prepared.customer.customerlastname || ""}`.trim(),
            customerphone: prepared.customer.phone || "",
            channel,
            provider,
            mode: session.mode || creds.mode || "sandbox",
            providerOrderId: session.providerOrderId || "",
            providerSessionId: session.providerSessionId || "",
            currency: session.currency || currencyCode,
            amount: payableAmount,
            status: "created",
            pendingPayload: {
                customerid: prepared.customer.customerid,
                branchid: Number(ctx.branchData.branchid),
                originalUrl: req.originalUrl,
                body: {
                    ...req.body,
                    paymentmethod: "Online",
                    paymentstatus: "Paid",
                },
            },
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        let hostedCheckoutUrl = "";
        if (provider === "razorpay") {
            const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
            const host = req.get("host") || "";
            if (host) {
                hostedCheckoutUrl = `${proto}://${host}/Customer/Order/RazorpayHostedCheckout/${encodeURIComponent(String(ctx.branchData.branchid))}/${encodeURIComponent(transactionRef)}`;
            }
        }

        return res.status(200).json({
            transactionRef,
            provider,
            mode: session.mode || creds.mode || "sandbox",
            amount: payableAmount,
            currency: session.currency || currencyCode,
            session: {
                ...session,
                ...(hostedCheckoutUrl ? { hostedCheckoutUrl } : {}),
            },
        });
    } catch (error) {
        console.error("Error creating customer order payment session:", error);
        return res.status(400).json({ message: error.message || "Failed to initialize payment session." });
    }
};

/**
 * Verifies payment completion with Razorpay/Stripe/PayPal and creates the confirmed Order idempotently.
 */
const finalizeTransactionByPurpose = async ({
    adminDb,
    owner,
    ownerDbConnection,
    gatewayDoc,
    txn,
    verificationResult = {},
}) => {
    if (txn.purpose === "membership" || txn.purpose === "membership_renewal") {
        return finalizeMembershipTransaction({
            ownerDbConnection,
            txn,
            verificationResult,
        });
    }
    return finalizeOrderTransaction({
        adminDb,
        owner,
        ownerDbConnection,
        gatewayDoc,
        txn,
        verificationResult,
    });
};

const verify_order_payment_and_complete = async (req, res) => {
    const transactionRef = String(req.body?.transactionRef || req.body?.txn || "").trim();
    const lockKey = transactionRef || String(req.body?.sessionId || req.body?.razorpay_order_id || req.body?.orderId || "");
    const releaseLock = await acquireTxnLock(lockKey);

    try {
        const branchIdParam = req.params.branchid || req.params.branchId || req.body?.branchid || req.body?.branchId;
        const ownerIdParam = req.body?.ownerId || req.body?.ownerid || null;
        const businessIdParam = req.body?.businessId || req.body?.businessid || null;

        const ctx = await resolveBranchGatewayContext(req, branchIdParam, ownerIdParam, businessIdParam);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const { PaymentTransactionModel, gatewayDoc, adminDb, owner, ownerDbConnection } = ctx;
        const providerSessionId = req.body?.verificationPayload?.sessionId || req.body?.sessionId || req.body?.stripe_session_id || "";
        const providerOrderId = req.body?.verificationPayload?.razorpay_order_id
            || req.body?.razorpay_order_id
            || req.body?.verificationPayload?.orderId
            || req.body?.orderId
            || req.body?.paypal_order_id
            || req.body?.token
            || "";

        const txnQuery = transactionRef
            ? { transactionRef }
            : providerSessionId
                ? { providerSessionId }
                : providerOrderId
                    ? { providerOrderId }
                    : null;

        if (!txnQuery) {
            return res.status(400).json({ message: "transactionRef or gateway payment reference is required." });
        }

        const txn = await PaymentTransactionModel.findOne(txnQuery);
        if (!txn) {
            return res.status(404).json({ message: "Payment transaction not found." });
        }

        const isMembershipTxn = txn.purpose === "membership" || txn.purpose === "membership_renewal";

        if (txn.status === "paid" && txn.targetEntityId) {
            const done = await finalizeTransactionByPurpose({
                adminDb,
                owner,
                ownerDbConnection,
                gatewayDoc,
                txn,
            });
            return res.status(200).json({
                alreadyProcessed: true,
                message: isMembershipTxn ? "Membership activated successfully" : "Order confirmed successfully",
                transactionRef: txn.transactionRef,
                order: done.order,
                customerOrder: done.customerOrder,
                membership: done.membership,
            });
        }

        const verificationPayload = req.body?.verificationPayload || req.body || {};
        const verificationResult = await verifyAndCapturePayment({
            gatewayDoc,
            provider: txn.provider,
            verificationPayload,
        });

        const finalized = await finalizeTransactionByPurpose({
            adminDb,
            owner,
            ownerDbConnection,
            gatewayDoc,
            txn,
            verificationResult,
        });

        if (finalized.errorStatus) {
            return res.status(finalized.errorStatus).json({
                message: finalized.errorMessage,
                autoRefunded: finalized.autoRefunded,
                transactionRef: finalized.transactionRef,
            });
        }

        return res.status(finalized.alreadyProcessed ? 200 : 201).json({
            alreadyProcessed: Boolean(finalized.alreadyProcessed),
            message: isMembershipTxn ? "Membership activated successfully" : "Order created successfully",
            transactionRef: txn.transactionRef,
            order: finalized.order,
            customerOrder: finalized.customerOrder,
            membership: finalized.membership,
        });
    } catch (error) {
        console.error("Error verifying customer order payment:", error);
        return res.status(400).json({ message: error.message || "Payment verification failed." });
    } finally {
        releaseLock();
    }
};

const extractWebhookLookup = (provider, event) => {
    if (provider === "stripe") {
        const obj = event?.data?.object || {};
        const type = event?.type || "";
        const isPaid =
            (type === "checkout.session.completed" && obj.payment_status === "paid") ||
            type === "checkout.session.async_payment_succeeded" ||
            type === "payment_intent.succeeded";
        const isFailed =
            type === "payment_intent.payment_failed" ||
            type === "checkout.session.async_payment_failed" ||
            type === "checkout.session.expired";
        return {
            eventId: String(event?.id || ""),
            eventType: type,
            transactionRef: obj.metadata?.transactionRef || obj.client_reference_id || "",
            providerSessionId: type.startsWith("checkout.session") ? (obj.id || "") : "",
            providerOrderId: obj.payment_intent || (type.startsWith("payment_intent") ? obj.id : "") || "",
            providerPaymentId: obj.payment_intent || obj.id || "",
            isPaid,
            isFailed,
            failureReason: obj.last_payment_error?.message || type,
        };
    }

    if (provider === "razorpay") {
        const eventType = event?.event || "";
        const payEntity = event?.payload?.payment?.entity || {};
        const orderEntity = event?.payload?.order?.entity || {};
        const notes = payEntity.notes || orderEntity.notes || {};
        const isPaid = eventType === "payment.captured" || eventType === "order.paid";
        const isFailed = eventType === "payment.failed";
        return {
            eventId: String(event?.id || `${eventType}_${payEntity.id || orderEntity.id || ""}`),
            eventType,
            transactionRef: notes.transactionRef || orderEntity.receipt || "",
            providerSessionId: "",
            providerOrderId: payEntity.order_id || orderEntity.id || "",
            providerPaymentId: payEntity.id || "",
            isPaid,
            isFailed,
            failureReason: payEntity.error_description || eventType,
        };
    }

    if (provider === "paypal") {
        const eventType = event?.event_type || "";
        const resObj = event?.resource || {};
        const supIds = resObj.supplementary_data?.related_ids || {};
        const isPaid = eventType === "PAYMENT.CAPTURE.COMPLETED";
        const isFailed = eventType === "PAYMENT.CAPTURE.DENIED" || eventType === "CHECKOUT.ORDER.VOIDED";
        return {
            eventId: String(event?.id || ""),
            eventType,
            transactionRef: resObj.custom_id || resObj.invoice_id || "",
            providerSessionId: supIds.order_id || resObj.id || "",
            providerOrderId: supIds.order_id || resObj.id || "",
            providerPaymentId: resObj.id || "",
            isPaid,
            isFailed,
            failureReason: resObj.status_details?.reason || eventType,
        };
    }

    return {};
};

/**
 * Raw-body gateway webhook endpoint mounted before express.json() in app.js.
 * Acts as an idempotent failsafe when customers lose connectivity before redirect completes.
 */
const webhook_customer_payment = async (req, res) => {
    const ownerIdParam = req.params.ownerId;
    const businessIdParam = req.params.businessId;
    const provider = String(req.params.provider || "").trim().toLowerCase();

    if (!["razorpay", "stripe", "paypal"].includes(provider)) {
        return res.status(400).json({ message: "Unsupported payment gateway provider." });
    }

    try {
        const ctx = await resolveBranchGatewayContext(req, null, ownerIdParam, businessIdParam);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const event = await verifyWebhookSignature({
            gatewayDoc: ctx.gatewayDoc,
            provider,
            rawBody: req.body,
            headers: req.headers,
        });

        const parsed = extractWebhookLookup(provider, event);
        const orConditions = [];
        if (parsed.transactionRef) orConditions.push({ transactionRef: parsed.transactionRef });
        if (parsed.providerSessionId) orConditions.push({ providerSessionId: parsed.providerSessionId });
        if (parsed.providerOrderId) orConditions.push({ providerOrderId: parsed.providerOrderId });

        if (orConditions.length === 0) {
            return res.status(200).json({ received: true, ignored: "no_matching_identifiers" });
        }

        const txn = await ctx.PaymentTransactionModel.findOne({
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(ctx.businessId),
            provider,
            $or: orConditions,
        });

        if (!txn) {
            return res.status(200).json({ received: true, ignored: "transaction_not_found" });
        }

        const releaseLock = await acquireTxnLock(txn.transactionRef);
        try {
            const freshTxn = await ctx.PaymentTransactionModel.findById(txn._id);
            if (!freshTxn) {
                return res.status(200).json({ received: true, ignored: "transaction_not_found" });
            }

            if (parsed.eventId && Array.isArray(freshTxn.webhookEventsProcessed) && freshTxn.webhookEventsProcessed.includes(parsed.eventId)) {
                return res.status(200).json({ received: true, duplicate: true });
            }

            if (parsed.eventId) {
                freshTxn.webhookEventsProcessed.push(parsed.eventId);
            }

            if (parsed.isPaid && freshTxn.status !== "paid") {
                if (freshTxn.purpose === "order" || freshTxn.purpose === "membership" || freshTxn.purpose === "membership_renewal") {
                    await finalizeTransactionByPurpose({
                        adminDb: ctx.adminDb,
                        owner: ctx.owner,
                        ownerDbConnection: ctx.ownerDbConnection,
                        gatewayDoc: ctx.gatewayDoc,
                        txn: freshTxn,
                        verificationResult: {
                            providerPaymentId: parsed.providerPaymentId,
                            providerOrderId: parsed.providerOrderId,
                            providerSessionId: parsed.providerSessionId,
                        },
                    });
                } else {
                    freshTxn.updatedAt = new Date().toISOString();
                    await freshTxn.save();
                }
            } else if (parsed.isFailed && freshTxn.status === "created") {
                freshTxn.status = "failed";
                freshTxn.failureReason = String(parsed.failureReason || "Payment failed");
                freshTxn.updatedAt = new Date().toISOString();
                await freshTxn.save();
            } else if (parsed.eventId) {
                freshTxn.updatedAt = new Date().toISOString();
                await freshTxn.save();
            }

            return res.status(200).json({ received: true, transactionRef: freshTxn.transactionRef });
        } finally {
            releaseLock();
        }
    } catch (error) {
        console.error(`[Webhook:${provider}] Processing error:`, error.message);
        return res.status(400).json({ message: error.message || "Webhook verification failed." });
    }
};

const render_razorpay_hosted_checkout = async (req, res) => {
    try {
        const branchIdParam = req.params.branchId || req.params.branchid;
        const transactionRef = String(req.params.transactionRef || "").trim();
        if (!branchIdParam || !transactionRef) {
            return res.status(400).send("Missing branchId or transactionRef.");
        }

        const ctx = await resolveBranchGatewayContext(req, branchIdParam);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).send(ctx.errorMessage);
        }

        const txn = await ctx.PaymentTransactionModel.findOne({ transactionRef }).lean();
        if (!txn) {
            return res.status(404).send("Payment transaction not found.");
        }
        if (txn.status === "paid" && txn.targetEntityId) {
            return res.status(200).send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Complete</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f0fdf4;color:#065f46;text-align:center;padding:24px;"><div><h2>Payment Confirmed</h2><p>Order #${txn.targetEntityId} is confirmed.</p></div><script>if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage){window.ReactNativeWebView.postMessage(JSON.stringify({type:"payment_success",transactionRef:${JSON.stringify(transactionRef)}}));}</script></body></html>`);
        }

        const creds = resolveGatewayCredentials(ctx.gatewayDoc, "razorpay");
        if (!creds?.keyId) {
            return res.status(400).send("Razorpay is not configured for this business.");
        }

        const verifyUrl = `/Customer/Order/VerifyPaymentAndComplete`;
        const safeBrand = String(ctx.branchData?.businessname || "SavoryOps").replace(/[<>&"']/g, "");
        const safeName = String(txn.customername || "").replace(/[<>&"']/g, "");
        const safePhone = String(txn.customerphone || "").replace(/[<>&"']/g, "");

        return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Complete Payment - ${safeBrand}</title>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;padding:20px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;max-width:420px;width:100%;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,.08)}
.btn{margin-top:16px;background:#16a34a;color:#fff;border:none;border-radius:10px;padding:12px 20px;font-size:15px;font-weight:700;cursor:pointer;width:100%}
.err{color:#dc2626;margin-top:12px;font-size:14px}
.ok{color:#15803d;margin-top:12px;font-size:15px;font-weight:600}
</style>
</head>
<body>
<div class="card">
  <h2 style="margin:0 0 8px">${safeBrand}</h2>
  <p style="margin:0 0 12px;color:#475569">Amount: <strong>${txn.currency} ${Number(txn.amount).toFixed(2)}</strong></p>
  <p id="statusMsg" style="color:#64748b">Opening Razorpay checkout...</p>
  <button id="payBtn" class="btn" type="button" onclick="openCheckout()">Pay Now</button>
</div>
<script>
function notifyApp(payload) {
  if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
    window.ReactNativeWebView.postMessage(JSON.stringify(payload));
  }
}
function openCheckout() {
  var statusEl = document.getElementById('statusMsg');
  if (typeof Razorpay === 'undefined') {
    statusEl.className = 'err';
    statusEl.textContent = 'Unable to load Razorpay Checkout. Check your connection and retry.';
    return;
  }
  var rzp = new Razorpay({
    key: ${JSON.stringify(creds.keyId)},
    order_id: ${JSON.stringify(txn.providerOrderId)},
    name: ${JSON.stringify(safeBrand)},
    description: ${JSON.stringify(
        txn.purpose === "membership" || txn.purpose === "membership_renewal"
            ? `Membership Payment (${transactionRef})`
            : `Order Payment (${transactionRef})`
    )},
    prefill: { name: ${JSON.stringify(safeName)}, contact: ${JSON.stringify(safePhone)} },
    theme: { color: "#16a34a" },
    handler: function(response) {
      statusEl.className = '';
      statusEl.textContent = 'Verifying payment...';
      document.getElementById('payBtn').style.display = 'none';
      fetch(${JSON.stringify(verifyUrl)}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user': 'admin' },
        body: JSON.stringify({
          branchid: ${Number(ctx.branchData.branchid)},
          transactionRef: ${JSON.stringify(transactionRef)},
          verificationPayload: response
        })
      }).then(function(r) { return r.json().then(function(d) { return { ok: r.ok, data: d }; }); })
        .then(function(res) {
          if (res.ok) {
            statusEl.className = 'ok';
            statusEl.textContent = 'Payment successful!';
            notifyApp({ type: 'payment_success', transactionRef: ${JSON.stringify(transactionRef)}, responseData: res.data });
          } else {
            statusEl.className = 'err';
            statusEl.textContent = (res.data && res.data.message) || 'Payment verification failed.';
            document.getElementById('payBtn').style.display = 'inline-block';
            notifyApp({ type: 'payment_failed', transactionRef: ${JSON.stringify(transactionRef)}, message: statusEl.textContent });
          }
        }).catch(function() {
          statusEl.className = 'err';
          statusEl.textContent = 'Network error verifying payment. Please retry.';
          document.getElementById('payBtn').style.display = 'inline-block';
        });
    },
    modal: {
      ondismiss: function() {
        statusEl.className = 'err';
        statusEl.textContent = 'Payment was cancelled.';
        notifyApp({ type: 'payment_cancelled', transactionRef: ${JSON.stringify(transactionRef)} });
      }
    }
  });
  rzp.open();
}
window.addEventListener('load', function() { setTimeout(openCheckout, 250); });
</script>
</body>
</html>`);
    } catch (error) {
        console.error("Error rendering Razorpay hosted checkout:", error);
        return res.status(500).send("Server error loading Razorpay checkout.");
    }
};

/**
 * In-app WebView callback target for Stripe & PayPal redirects on mobile.
 */
const render_app_payment_callback = async (req, res) => {
    const paymentStatus = String(req.query.payment_status || "").trim();
    const transactionRef = String(req.query.txn || "").trim();
    const sessionId = String(req.query.session_id || "").trim();
    const token = String(req.query.token || "").trim();
    const isCancel = paymentStatus === "cancel";
    const payload = {
        type: isCancel ? "payment_cancelled" : "payment_success",
        paymentStatus,
        transactionRef,
        sessionId,
        token,
    };

    return res.status(200).send(`<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Returning to App</title></head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a;text-align:center;padding:24px;">
  <div>
    <h3>${isCancel ? "Payment Cancelled" : "Processing Payment..."}</h3>
  </div>
  <script>
    if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
      window.ReactNativeWebView.postMessage(${JSON.stringify(JSON.stringify(payload))});
    }
  </script>
</body></html>`);
};

/**
 * Generates an online Pay-by-QR / Link session for an existing unpaid Order
 * from Owner Panel, POS, or Employee App (Cashier).
 */
const create_existing_order_payment_link = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId || req.params.ownerid || req.body?.ownerId;
        const orderIdParam = req.params.id || req.params.orderId || req.body?.orderId;
        const employeeIdParam = req.params.employeeId || req.user?.employeeid || null;
        if (!ownerIdParam || !orderIdParam) {
            return res.status(400).json({ message: "ownerId and orderId are required." });
        }

        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable." });
        }

        const ownerQuery = isValidObjectIdString(ownerIdParam)
            ? { _id: String(ownerIdParam).trim() }
            : (Number.isFinite(Number(ownerIdParam)) ? { ownerid: Number(ownerIdParam) } : null);
        if (!ownerQuery) {
            return res.status(400).json({ message: "Invalid ownerId." });
        }

        const owner = await Owner(adminDb).findOne(ownerQuery).lean();
        if (!owner || !owner.dbName) {
            return res.status(404).json({ message: "Owner database not found." });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
        const orderQuery = isValidObjectIdString(orderIdParam)
            ? { _id: String(orderIdParam).trim() }
            : (Number.isFinite(Number(orderIdParam)) ? { orderno: Number(orderIdParam) } : null);
        if (!orderQuery) {
            return res.status(400).json({ message: "Invalid orderId." });
        }

        const order = await OrderModel.findOne(orderQuery).lean();
        if (!order) {
            return res.status(404).json({ message: "Order not found." });
        }

        if (String(order.orderstatus || "").trim().toLowerCase() === "cancelled") {
            return res.status(400).json({ message: "Cannot generate payment link for a cancelled order." });
        }
        const payStatus = String(order.paymentstatus || "").trim().toLowerCase();
        if (payStatus === "paid" || payStatus === "refunded") {
            return res.status(400).json({ message: "Order is already paid." });
        }

        const ctx = await resolveBranchGatewayContext(req, order.branchid, owner.ownerid, order.businessid);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const expectedBranchParam = String(req.body?.branchId || "").trim();
        if (expectedBranchParam) {
            const matchesBranch = isValidObjectIdString(expectedBranchParam)
                ? String(ctx.branchData?._id || "") === expectedBranchParam
                : Number(expectedBranchParam) === Number(order.branchid);
            if (!matchesBranch) {
                return res.status(403).json({ message: "Order does not belong to the specified branch." });
            }
        }

        const currencyCode = String(order.currency || ctx.branchData?.currency || "USD").toUpperCase();
        const currencySymbol = order.currencysymbol || ctx.branchData?.currencysymbol || "$";
        const capability = getActivePublicGateways(ctx.gatewayDoc, currencyCode);
        if (!capability.onlineEnabled || capability.gateways.length === 0) {
            return res.status(400).json({ message: "No active online payment gateway is configured for this business." });
        }

        const requestedProvider = String(req.body?.provider || req.body?.gateway || "").trim().toLowerCase();
        const selectedGw = requestedProvider && requestedProvider !== "auto"
            ? capability.gateways.find((g) => g.id === requestedProvider)
            : capability.gateways[0];

        if (!selectedGw) {
            return res.status(400).json({
                message: `${requestedProvider || "Selected"} payment gateway is not enabled or supported for ${currencyCode}.`,
            });
        }

        const provider = selectedGw.id;
        const payableAmount = Number(order.totalprice ?? order.totalPrice ?? 0);
        if (!Number.isFinite(payableAmount) || payableAmount <= 0) {
            return res.status(400).json({ message: "Order total must be greater than zero." });
        }

        let resolvedFiscalYearId = order.fiscalyearid != null ? Number(order.fiscalyearid) : null;
        if (resolvedFiscalYearId == null) {
            const FiscalYearModel = ctx.ownerDbConnection.models.FiscalYear || ctx.ownerDbConnection.model("FiscalYear", FiscalYearSchema, "fiscalyears");
            const activeFy = await FiscalYearModel.findOne({ ownerid: Number(ctx.owner.ownerid), status: { $regex: /^active$/i } }).select("fiscalyearid").lean();
            if (activeFy?.fiscalyearid != null) {
                resolvedFiscalYearId = Number(activeFy.fiscalyearid);
            } else {
                const latestFy = await FiscalYearModel.findOne({ ownerid: Number(ctx.owner.ownerid) }).sort({ fiscalyearid: -1 }).select("fiscalyearid").lean();
                if (latestFy?.fiscalyearid != null) resolvedFiscalYearId = Number(latestFy.fiscalyearid);
            }
        }
        if (!Number.isFinite(resolvedFiscalYearId)) {
            return res.status(400).json({ message: "Fiscal year is required for creating a payment link." });
        }

        const transactionRef = generateTransactionRef();
        const base = getRequestBaseUrl(req);
        const callbackBase = base ? `${base}/Customer/Order/PayLinkCallback` : "";
        const { successUrl, cancelUrl } = buildStripeAndPaypalReturnUrls({
            req,
            provider,
            channel: "website",
            rawSuccessUrl: callbackBase,
            rawCancelUrl: callbackBase,
            transactionRef,
        });

        const session = await createGatewaySession({
            gatewayDoc: ctx.gatewayDoc,
            provider,
            amount: payableAmount,
            currency: currencyCode,
            purpose: "order",
            description: `${ctx.branchData?.businessname || "SavoryOps"} - Order #${order.orderno}`,
            customer: {
                name: order.customername || "",
                email: "",
                phone: order.customerphone || "",
            },
            receiptRef: transactionRef,
            successUrl,
            cancelUrl,
            metadata: {
                ownerId: String(ctx.owner.ownerid),
                businessId: String(ctx.businessId),
                branchId: String(order.branchid),
                transactionRef,
                orderNo: String(order.orderno),
                purpose: "order",
            },
        });

        const rawChannel = String(req.body?.channel || (employeeIdParam ? "employee_app" : "owner_panel")).toLowerCase();
        const channel = ["website", "user_app", "pos", "employee_app", "owner_panel"].includes(rawChannel)
            ? rawChannel
            : "owner_panel";

        const nowIso = new Date().toISOString();
        await ensurePaymentTransactionPartialIndex(ctx.PaymentTransactionModel);
        await ctx.PaymentTransactionModel.create({
            transactionRef,
            purpose: "order",
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(ctx.businessId),
            branchid: Number(order.branchid),
            fiscalyearid: resolvedFiscalYearId,
            customerid: order.customerid ?? null,
            customername: order.customername || "",
            customerphone: order.customerphone || "",
            channel,
            provider,
            mode: session.mode || selectedGw.mode || "sandbox",
            providerOrderId: session.providerOrderId || "",
            providerSessionId: session.providerSessionId || "",
            currency: session.currency || currencyCode,
            amount: payableAmount,
            status: "created",
            pendingPayload: {
                existingOrderId: String(order._id),
                existingOrderNo: Number(order.orderno),
                branchid: Number(order.branchid),
                ownerid: Number(ctx.owner.ownerid),
                checkoutUrl: session.checkoutUrl || "",
                approvalUrl: session.approvalUrl || "",
                collectedByName: req.body?.collectedByName || order.employeename || (employeeIdParam ? "Cashier" : "Owner"),
            },
            targetEntityId: String(order.orderno),
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        const paymentUrl = base
            ? `${base}/Customer/Order/PayLink/${encodeURIComponent(String(order.branchid))}/${encodeURIComponent(transactionRef)}`
            : (session.checkoutUrl || session.approvalUrl || "");
        const qrCodeDataUrl = paymentUrl
            ? await QRCode.toDataURL(paymentUrl, { width: 320, margin: 2 })
            : "";

        return res.status(200).json({
            transactionRef,
            provider,
            mode: session.mode || selectedGw.mode || "sandbox",
            amount: payableAmount,
            currency: session.currency || currencyCode,
            currencySymbol,
            orderNo: order.orderno,
            orderId: String(order._id),
            paymentUrl,
            qrCodeDataUrl,
            availableGateways: capability.gateways,
        });
    } catch (error) {
        console.error("Error creating existing order payment link:", error);
        return res.status(400).json({ message: error.message || "Failed to create payment link." });
    }
};

/**
 * Polls Pay-by-QR / Link status for Owner Panel / POS / Cashier App.
 */
const get_existing_order_payment_link_status = async (req, res) => {
    try {
        const ownerIdParam = req.params.ownerId || req.params.ownerid;
        const orderIdParam = req.params.id || req.params.orderId;
        const transactionRef = String(req.params.transactionRef || "").trim();
        if (!ownerIdParam || !orderIdParam || !transactionRef) {
            return res.status(400).json({ message: "ownerId, orderId, and transactionRef are required." });
        }

        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) return res.status(500).json({ message: "Admin database unavailable." });
        const ownerQuery = isValidObjectIdString(ownerIdParam)
            ? { _id: String(ownerIdParam).trim() }
            : { ownerid: Number(ownerIdParam) };
        const owner = await Owner(adminDb).findOne(ownerQuery).lean();
        if (!owner?.dbName) return res.status(404).json({ message: "Owner not found." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);

        const [txn, order] = await Promise.all([
            PaymentTransactionModel.findOne({ transactionRef }).lean(),
            isValidObjectIdString(orderIdParam)
                ? OrderModel.findById(orderIdParam).select("paymentstatus paymentmethod paymentTransactionRef paymentProvider orderno").lean()
                : OrderModel.findOne({ orderno: Number(orderIdParam) }).select("paymentstatus paymentmethod paymentTransactionRef paymentProvider orderno").lean(),
        ]);

        if (!txn) return res.status(404).json({ message: "Transaction not found." });
        return res.status(200).json({
            transactionRef: txn.transactionRef,
            provider: txn.provider,
            status: txn.status,
            amount: txn.amount,
            currency: txn.currency,
            orderPaymentStatus: order?.paymentstatus || "UnPaid",
            orderNo: order?.orderno || txn.targetEntityId || "",
            failureReason: txn.failureReason || "",
        });
    } catch (error) {
        console.error("Error polling order payment link status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Public hosted checkout page for customers scanning Pay-by-QR or opening a Payment Link.
 */
const render_public_pay_link_page = async (req, res) => {
    try {
        const branchIdParam = req.params.branchId || req.params.branchid;
        const transactionRef = String(req.params.transactionRef || "").trim();
        if (!branchIdParam || !transactionRef) {
            return res.status(400).send("Missing branchId or transactionRef.");
        }

        const ctx = await resolveBranchGatewayContext(req, branchIdParam);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).send(ctx.errorMessage);

        const txn = await ctx.PaymentTransactionModel.findOne({ transactionRef }).lean();
        if (!txn) return res.status(404).send("Payment link not found or expired.");

        const safeBrand = String(ctx.branchData?.businessname || "SavoryOps").replace(/[<>&"']/g, "");
        const safeBranch = String(ctx.branchData?.branchname || "").replace(/[<>&"']/g, "");
        const orderLabel = txn.targetEntityId || txn.pendingPayload?.existingOrderNo || "";
        const isMembershipTxn = txn.purpose === "membership" || txn.purpose === "membership_renewal";
        const subjectLine = isMembershipTxn
            ? `Membership ${txn.pendingPayload?.memberCode || (orderLabel ? `#${orderLabel}` : "")}${txn.pendingPayload?.planName ? ` — ${String(txn.pendingPayload.planName).replace(/[<>&"']/g, "")}` : ""}`.trim()
            : (orderLabel ? `Order #${orderLabel}` : "");

        if (txn.status === "paid") {
            return res.status(200).send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Complete - ${safeBrand}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f0fdf4;color:#065f46;padding:24px;text-align:center;">
  <div style="background:#fff;border-radius:18px;padding:32px;max-width:420px;width:100%;box-shadow:0 10px 30px rgba(6,95,70,.12)">
    <div style="font-size:42px;margin-bottom:8px;">✓</div>
    <h2 style="margin:0 0 8px;color:#065f46;">Payment Confirmed</h2>
    <p style="margin:0 0 8px;color:#334155;">${safeBrand}${subjectLine ? ` — ${subjectLine}` : ""}</p>
    <p style="margin:0;font-weight:700;font-size:18px;">${txn.currency} ${Number(txn.amount).toFixed(2)}</p>
    <p style="margin-top:14px;font-size:13px;color:#64748b;">Ref: ${transactionRef}</p>
  </div>
</body></html>`);
        }

        if (txn.provider === "razorpay") {
            req.params.branchId = branchIdParam;
            req.params.transactionRef = transactionRef;
            return render_razorpay_hosted_checkout(req, res);
        }

        const redirectUrl = txn.provider === "stripe"
            ? txn.pendingPayload?.checkoutUrl
            : txn.pendingPayload?.approvalUrl;

        if (!redirectUrl) {
            return res.status(400).send("Checkout session URL is unavailable for this payment link.");
        }

        return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Pay ${safeBrand}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;padding:20px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;max-width:420px;width:100%;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,.08)}
.btn{display:inline-block;margin-top:18px;background:#028802;color:#fff;text-decoration:none;border-radius:10px;padding:13px 22px;font-size:15px;font-weight:700;width:100%;box-sizing:border-box}
</style>
</head>
<body>
<div class="card">
  <h2 style="margin:0 0 6px;">${safeBrand}</h2>
  ${safeBranch ? `<p style="margin:0 0 12px;color:#64748b;font-size:14px;">${safeBranch}</p>` : ""}
  ${subjectLine ? `<p style="margin:0 0 8px;font-weight:600;">${subjectLine}</p>` : ""}
  <p style="margin:0 0 16px;font-size:22px;font-weight:800;color:#0f172a;">${txn.currency} ${Number(txn.amount).toFixed(2)}</p>
  <p style="margin:0;color:#475569;font-size:14px;">Redirecting you to ${txn.provider.toUpperCase()} secure checkout...</p>
  <a class="btn" href="${redirectUrl}">Proceed to Pay</a>
</div>
<script>setTimeout(function(){ window.location.href = ${JSON.stringify(redirectUrl)}; }, 450);</script>
</body>
</html>`);
    } catch (error) {
        console.error("Error rendering public pay link page:", error);
        return res.status(500).send("Server error loading payment page.");
    }
};

/**
 * Callback page after Stripe / PayPal payment link completion; verifies capture idempotently.
 */
const render_public_pay_link_callback = async (req, res) => {
    const paymentStatus = String(req.query.payment_status || "").trim();
    const transactionRef = String(req.query.txn || "").trim();
    const sessionId = String(req.query.session_id || "").trim();
    const token = String(req.query.token || "").trim();

    if (paymentStatus === "cancel") {
        return res.status(200).send(`<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Cancelled</title></head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fff7ed;color:#9a3412;padding:24px;text-align:center;">
  <div style="background:#fff;border-radius:16px;padding:28px;max-width:400px;width:100%;box-shadow:0 8px 24px rgba(0,0,0,.08)">
    <h2 style="margin:0 0 8px;">Payment Cancelled</h2>
    <p style="margin:0;color:#475569;">No charge was completed. You can retry payment or ask the staff for assistance.</p>
  </div>
</body></html>`);
    }

    const releaseLock = await acquireTxnLock(transactionRef);
    try {
        const adminDb = await resolveAdminConnection(req);
        if (!adminDb || !transactionRef) {
            return res.status(400).send("Invalid payment callback parameters.");
        }

        // Locate transaction owner/branch across DB or pass branchId if present; PaymentTransaction lookup requires resolving owner via admin or branch
        const allOwners = await Owner(adminDb).find({ dbName: { $exists: true, $ne: "" } }).select("ownerid dbName").lean();
        let matched = null;
        for (const owner of allOwners) {
            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const PaymentTransactionModel = ownerDbConnection.models.PaymentTransaction || ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
            const foundTxn = await PaymentTransactionModel.findOne({ transactionRef });
            if (foundTxn) {
                const GatewayModel = ownerDbConnection.models.OwnerPaymentGateway || ownerDbConnection.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);
                const gatewayDoc = await GatewayModel.findOne({ ownerid: Number(owner.ownerid), businessid: Number(foundTxn.businessid) }).lean();
                matched = { owner, ownerDbConnection, txn: foundTxn, gatewayDoc };
                break;
            }
        }

        if (!matched) {
            return res.status(404).send("Payment transaction not found.");
        }

        const isMembershipTxn = matched.txn.purpose === "membership" || matched.txn.purpose === "membership_renewal";
        let orderNoLabel = matched.txn.targetEntityId || matched.txn.pendingPayload?.existingOrderNo || "";
        let memberCodeLabel = matched.txn.pendingPayload?.memberCode || "";
        if (matched.txn.status !== "paid") {
            const verificationResult = await verifyAndCapturePayment({
                gatewayDoc: matched.gatewayDoc,
                provider: matched.txn.provider,
                verificationPayload: { sessionId, token, orderId: token },
            });
            const finalized = await finalizeTransactionByPurpose({
                adminDb,
                owner: matched.owner,
                ownerDbConnection: matched.ownerDbConnection,
                gatewayDoc: matched.gatewayDoc,
                txn: matched.txn,
                verificationResult,
            });
            if (finalized.errorStatus) {
                return res.status(finalized.errorStatus).send(finalized.errorMessage || "Payment verification failed.");
            }
            orderNoLabel = finalized.order?.orderno || finalized.membership?.membershipid || orderNoLabel;
            memberCodeLabel = finalized.membership?.memberCode || memberCodeLabel;
        }

        const confirmationLine = isMembershipTxn
            ? `Membership ${memberCodeLabel || (orderNoLabel ? `#${orderNoLabel}` : "")} is now Active.`
            : (orderNoLabel ? `Order #${orderNoLabel} is now Paid.` : "");

        return res.status(200).send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Successful</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f0fdf4;color:#065f46;padding:24px;text-align:center;">
  <div style="background:#fff;border-radius:18px;padding:32px;max-width:420px;width:100%;box-shadow:0 10px 30px rgba(6,95,70,.12)">
    <div style="font-size:44px;margin-bottom:8px;">✓</div>
    <h2 style="margin:0 0 8px;color:#065f46;">Payment Successful</h2>
    ${confirmationLine ? `<p style="margin:0 0 8px;color:#334155;">${confirmationLine}</p>` : ""}
    <p style="margin:0;font-weight:700;font-size:18px;">${matched.txn.currency} ${Number(matched.txn.amount).toFixed(2)}</p>
    <p style="margin-top:14px;font-size:13px;color:#64748b;">Ref: ${transactionRef}</p>
  </div>
</body></html>`);
    } catch (error) {
        console.error("Error verifying public pay link callback:", error);
        return res.status(400).send(error.message || "Payment verification failed.");
    } finally {
        releaseLock();
    }
};

module.exports = {
    get_active_payment_gateways,
    create_order_payment_session,
    verify_order_payment_and_complete,
    render_razorpay_hosted_checkout,
    render_app_payment_callback,
    create_existing_order_payment_link,
    get_existing_order_payment_link_status,
    render_public_pay_link_page,
    render_public_pay_link_callback,
    webhook_customer_payment,
    ensurePaymentTransactionPartialIndex,
    buildStripeAndPaypalReturnUrls,
    generateTransactionRef,
    getRequestBaseUrl,
    isValidObjectIdString,
};