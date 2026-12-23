const crypto = require("crypto");
const Razorpay = require("razorpay");
const { decryptSecret } = require("./cryptoSecretHelper");

const PAYPAL_SUPPORTED_CURRENCIES = new Set([
    "AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS",
    "JPY", "MYR", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD",
    "SEK", "CHF", "THB", "USD",
]);

const ZERO_DECIMAL_CURRENCIES = new Set([
    "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
    "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

const getCurrencyMultiplier = (currencyCode) => {
    const cur = String(currencyCode || "USD").toUpperCase();
    if (ZERO_DECIMAL_CURRENCIES.has(cur)) return 1;
    if (THREE_DECIMAL_CURRENCIES.has(cur)) return 1000;
    return 100;
};

const toMinorUnits = (amount, currencyCode) => {
    const multiplier = getCurrencyMultiplier(currencyCode);
    return Math.round(Number(amount || 0) * multiplier);
};

const normalizePaypalCurrency = (currencyCode) => {
    const cur = String(currencyCode || "USD").toUpperCase();
    return PAYPAL_SUPPORTED_CURRENCIES.has(cur) ? cur : "USD";
};

const getPaypalBaseUrl = (mode) =>
    mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";

const assertCapturedAmountMatchesExpected = ({
    provider,
    expectedAmount,
    expectedCurrency,
    capturedAmountMinor,
    capturedCurrency,
}) => {
    const label = String(provider || "Gateway");
    if (expectedCurrency) {
        const expCur = String(expectedCurrency).trim().toUpperCase();
        const capCur = String(capturedCurrency || "").trim().toUpperCase();
        if (!capCur || capCur !== expCur) {
            throw new Error(
                `${label} captured currency mismatch (expected ${expCur}, got ${capCur || "unknown"}).`
            );
        }
    }
    if (expectedAmount !== null && expectedAmount !== undefined && Number.isFinite(Number(expectedAmount))) {
        const curForMinor = String(expectedCurrency || capturedCurrency || "USD").trim().toUpperCase();
        const expectedMinor = toMinorUnits(Number(expectedAmount), curForMinor);
        const capMinor = Number(capturedAmountMinor);
        if (!Number.isFinite(capMinor) || capMinor !== expectedMinor) {
            throw new Error(
                `${label} captured amount mismatch (expected ${expectedMinor} minor units, got ${capMinor}).`
            );
        }
    }
};

/**
 * Extracts and decrypts provider credentials from either an Owner or Admin gateway doc.
 * Also guards against swapped Stripe publishable/secret keys.
 */
const resolveGatewayCredentials = (gatewayDoc, provider) => {
    const normProvider = String(provider || "").toLowerCase();
    if (!gatewayDoc) return null;

    if (normProvider === "razorpay") {
        const cfg = gatewayDoc.razorpay || {};
        return {
            status: Boolean(cfg.status),
            mode: cfg.razorpay_mode === "live" ? "live" : "sandbox",
            keyId: String(cfg.razorpay_key_id || "").trim(),
            keySecret: decryptSecret(cfg.razorpay_key_secret || ""),
            webhookSecret: decryptSecret(cfg.razorpay_webhook_secret || ""),
        };
    }

    if (normProvider === "stripe") {
        const cfg = gatewayDoc.stripe || {};
        let publishableKey = String(cfg.stripe_publishable_key || "").trim();
        let secretKey = decryptSecret(cfg.stripe_secret_key || "");
        if (publishableKey.startsWith("sk_") && secretKey.startsWith("pk_")) {
            [publishableKey, secretKey] = [secretKey, publishableKey];
        }
        return {
            status: Boolean(cfg.status),
            mode: cfg.stripe_mode === "live" ? "live" : "sandbox",
            publishableKey,
            secretKey,
            webhookSecret: decryptSecret(cfg.stripe_webhook_secret || ""),
        };
    }

    if (normProvider === "paypal") {
        const cfg = gatewayDoc.paypal || {};
        return {
            status: Boolean(cfg.status),
            mode: cfg.paypal_mode === "live" ? "live" : "sandbox",
            clientId: String(cfg.paypal_client_id || "").trim(),
            secretKey: decryptSecret(cfg.paypal_secret_key || ""),
            webhookId: String(cfg.paypal_webhook_id || "").trim(),
        };
    }

    return null;
};

/**
 * Returns only safe, client-facing public gateway capabilities (never exposes secrets).
 */
const getActivePublicGateways = (gatewayDoc, currencyCode = "USD") => {
    const cur = String(currencyCode || "USD").toUpperCase();
    const gateways = [];

    if (gatewayDoc) {
        const rp = resolveGatewayCredentials(gatewayDoc, "razorpay");
        if (rp?.status && rp.keyId && rp.keySecret) {
            gateways.push({
                id: "razorpay",
                provider: "razorpay",
                name: "Razorpay",
                publicKey: rp.keyId,
                mode: rp.mode,
                currency: cur,
            });
        }

        const st = resolveGatewayCredentials(gatewayDoc, "stripe");
        if (st?.status && st.publishableKey && st.secretKey) {
            gateways.push({
                id: "stripe",
                provider: "stripe",
                name: "Stripe",
                publicKey: st.publishableKey,
                mode: st.mode,
                currency: cur,
            });
        }

        const pp = resolveGatewayCredentials(gatewayDoc, "paypal");
        if (pp?.status && pp.clientId && pp.secretKey && PAYPAL_SUPPORTED_CURRENCIES.has(cur)) {
            gateways.push({
                id: "paypal",
                provider: "paypal",
                name: "PayPal",
                publicKey: pp.clientId,
                mode: pp.mode,
                currency: cur,
            });
        }
    }

    return {
        onlineEnabled: gateways.length > 0,
        gateways,
    };
};

const fetchPaypalAccessToken = async (clientId, secretKey, mode) => {
    const baseUrl = getPaypalBaseUrl(mode);
    const auth = Buffer.from(`${clientId}:${secretKey}`).toString("base64");
    const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
        method: "POST",
        headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) {
        throw new Error(data.error_description || data.message || "Failed to authenticate with PayPal");
    }
    return { accessToken: data.access_token, baseUrl };
};

/**
 * Verifies live/sandbox API credentials against the provider without charging any amount.
 */
const testGatewayCredentials = async ({ provider, credentials }) => {
    const normProvider = String(provider || "").toLowerCase();

    if (normProvider === "razorpay") {
        const { keyId, keySecret } = credentials || {};
        if (!keyId || !keySecret) {
            throw new Error("Razorpay Key ID and Key Secret are required.");
        }
        const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
        await instance.orders.all({ count: 1 });
        return { ok: true, provider: "razorpay", message: "Razorpay credentials verified." };
    }

    if (normProvider === "stripe") {
        const { publishableKey, secretKey, mode } = credentials || {};
        if (!publishableKey || !secretKey) {
            throw new Error("Stripe Publishable Key and Secret Key are required.");
        }
        if (mode === "live" && (secretKey.startsWith("sk_test_") || publishableKey.startsWith("pk_test_"))) {
            throw new Error("Live mode selected, but test keys were provided.");
        }
        if (mode === "sandbox" && (secretKey.startsWith("sk_live_") || publishableKey.startsWith("pk_live_"))) {
            throw new Error("Sandbox mode selected, but live keys were provided.");
        }
        const res = await fetch("https://api.stripe.com/v1/balance", {
            method: "GET",
            headers: { Authorization: `Bearer ${secretKey}` },
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(data?.error?.message || "Invalid Stripe credentials.");
        }
        return { ok: true, provider: "stripe", message: "Stripe credentials verified." };
    }

    if (normProvider === "paypal") {
        const { clientId, secretKey, mode } = credentials || {};
        if (!clientId || !secretKey) {
            throw new Error("PayPal Client ID and Secret Key are required.");
        }
        await fetchPaypalAccessToken(clientId, secretKey, mode || "sandbox");
        return { ok: true, provider: "paypal", message: "PayPal credentials verified." };
    }

    throw new Error("Unsupported payment gateway provider.");
};

/**
 * Creates a provider payment session / order for customer online payments.
 */
const createGatewaySession = async ({
    gatewayDoc,
    provider,
    amount,
    currency = "USD",
    purpose = "order",
    description = "SavoryOps Payment",
    customer = {},
    receiptRef,
    successUrl,
    cancelUrl,
    metadata = {},
}) => {
    const normProvider = String(provider || "").toLowerCase();
    const creds = resolveGatewayCredentials(gatewayDoc, normProvider);
    if (!creds || !creds.status) {
        throw new Error(`${normProvider || "Selected"} payment gateway is disabled or not configured.`);
    }

    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        throw new Error("Payment amount must be greater than zero.");
    }

    const upperCurrency = String(currency || "USD").toUpperCase();

    if (normProvider === "razorpay") {
        if (!creds.keyId || !creds.keySecret) {
            throw new Error("Razorpay credentials are not configured.");
        }
        const amountMinor = toMinorUnits(numericAmount, upperCurrency);
        if (amountMinor < 1) throw new Error("Invalid Razorpay order amount.");

        const instance = new Razorpay({ key_id: creds.keyId, key_secret: creds.keySecret });
        const order = await instance.orders.create({
            amount: amountMinor,
            currency: upperCurrency,
            receipt: String(receiptRef || `rcpt_${Date.now()}`).slice(0, 40),
            notes: {
                purpose,
                ...metadata,
            },
        });

        return {
            provider: "razorpay",
            mode: creds.mode,
            providerOrderId: order.id,
            providerSessionId: "",
            amount: numericAmount,
            amountMinor: order.amount,
            currency: order.currency,
            publicKey: creds.keyId,
            receipt: order.receipt,
        };
    }

    if (normProvider === "stripe") {
        if (!creds.secretKey) {
            throw new Error("Stripe secret key is not configured.");
        }
        if (!successUrl || !cancelUrl) {
            throw new Error("Stripe successUrl and cancelUrl are required.");
        }
        const unitAmount = toMinorUnits(numericAmount, upperCurrency);
        if (unitAmount < 1) throw new Error("Invalid Stripe amount.");

        const params = new URLSearchParams();
        params.append("mode", "payment");
        params.append("success_url", successUrl);
        params.append("cancel_url", cancelUrl);
        if (receiptRef) params.append("client_reference_id", String(receiptRef));
        if (customer?.email) params.append("customer_email", String(customer.email));

        params.append("line_items[0][price_data][currency]", upperCurrency.toLowerCase());
        params.append("line_items[0][price_data][unit_amount]", String(unitAmount));
        params.append("line_items[0][price_data][product_data][name]", String(description).slice(0, 250));
        params.append("line_items[0][quantity]", "1");

        params.append("metadata[purpose]", String(purpose));
        if (receiptRef) params.append("metadata[transactionRef]", String(receiptRef));
        Object.entries(metadata || {}).forEach(([k, v]) => {
            if (v !== undefined && v !== null) {
                params.append(`metadata[${k}]`, String(v).slice(0, 500));
            }
        });

        const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${creds.secretKey}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params.toString(),
        });
        const session = await stripeRes.json();
        if (!stripeRes.ok || !session.id) {
            throw new Error(session?.error?.message || "Failed to create Stripe Checkout session.");
        }

        return {
            provider: "stripe",
            mode: creds.mode,
            providerOrderId: session.payment_intent || "",
            providerSessionId: session.id,
            checkoutUrl: session.url,
            publicKey: creds.publishableKey,
            amount: numericAmount,
            currency: upperCurrency,
        };
    }

    if (normProvider === "paypal") {
        if (!creds.clientId || !creds.secretKey) {
            throw new Error("PayPal credentials are not configured.");
        }
        if (!PAYPAL_SUPPORTED_CURRENCIES.has(upperCurrency)) {
            throw new Error(`PayPal does not support ${upperCurrency} currency for this checkout.`);
        }
        const paypalCurrency = upperCurrency;
        const { accessToken, baseUrl } = await fetchPaypalAccessToken(creds.clientId, creds.secretKey, creds.mode);

        const decimals = THREE_DECIMAL_CURRENCIES.has(paypalCurrency)
            ? 3
            : ZERO_DECIMAL_CURRENCIES.has(paypalCurrency)
                ? 0
                : 2;

        const orderPayload = {
            intent: "CAPTURE",
            purchase_units: [
                {
                    reference_id: String(receiptRef || `pp_${Date.now()}`).slice(0, 127),
                    ...(receiptRef ? { custom_id: String(receiptRef).slice(0, 127) } : {}),
                    description: String(description).slice(0, 127),
                    amount: {
                        currency_code: paypalCurrency,
                        value: numericAmount.toFixed(decimals),
                    },
                },
            ],
            application_context: {
                brand_name: "SavoryOps",
                landing_page: "NO_PREFERENCE",
                user_action: "PAY_NOW",
                ...(successUrl ? { return_url: successUrl } : {}),
                ...(cancelUrl ? { cancel_url: cancelUrl } : {}),
            },
        };

        const createRes = await fetch(`${baseUrl}/v2/checkout/orders`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(orderPayload),
        });
        const orderData = await createRes.json();
        if (!createRes.ok || !orderData.id) {
            throw new Error(orderData.message || "Failed to create PayPal order.");
        }

        const approvalUrl = orderData.links?.find((l) => l.rel === "approve")?.href || "";
        return {
            provider: "paypal",
            mode: creds.mode,
            providerOrderId: orderData.id,
            providerSessionId: orderData.id,
            approvalUrl,
            publicKey: creds.clientId,
            amount: numericAmount,
            currency: paypalCurrency,
        };
    }

    throw new Error("Unsupported payment gateway provider.");
};

/**
 * Verifies & captures payment completion with the provider's authoritative API.
 */
const verifyAndCapturePayment = async ({
    gatewayDoc,
    provider,
    verificationPayload = {},
    expectedAmount = null,
    expectedCurrency = null,
    txn = null,
}) => {
    const normProvider = String(provider || "").toLowerCase();
    const creds = resolveGatewayCredentials(gatewayDoc, normProvider);
    if (!creds) throw new Error("Payment gateway credentials not configured.");

    if (normProvider === "razorpay") {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = verificationPayload;
        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            throw new Error("razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.");
        }
        const expected = crypto
            .createHmac("sha256", creds.keySecret)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest("hex");

        const sigBuf = Buffer.from(String(razorpay_signature));
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            throw new Error("Razorpay payment signature verification failed.");
        }

        const instance = new Razorpay({ key_id: creds.keyId, key_secret: creds.keySecret });
        let payment = await instance.payments.fetch(razorpay_payment_id);
        if (!payment || !["captured", "authorized"].includes(payment.status)) {
            throw new Error(`Razorpay payment is not captured (status: ${payment?.status || "unknown"}).`);
        }
        if (payment.order_id && String(payment.order_id) !== String(razorpay_order_id)) {
            throw new Error("Razorpay payment order_id does not match.");
        }
        if (expectedAmount !== null || expectedCurrency) {
            assertCapturedAmountMatchesExpected({
                provider: "Razorpay",
                expectedAmount,
                expectedCurrency,
                capturedAmountMinor: Number(payment.amount),
                capturedCurrency: payment.currency,
            });
        }

        if (payment.status === "authorized") {
            const captured = await instance.payments.capture(
                razorpay_payment_id,
                Number(payment.amount),
                String(payment.currency || expectedCurrency || "INR").toUpperCase()
            );
            if (!captured || captured.status !== "captured") {
                throw new Error(`Razorpay payment capture failed (status: ${captured?.status || "unknown"}).`);
            }
            payment = captured;
        }

        return {
            verified: true,
            provider: "razorpay",
            providerOrderId: razorpay_order_id,
            providerPaymentId: razorpay_payment_id,
            capturedAmountMinor: Number(payment.amount),
            capturedCurrency: String(payment.currency || "").toUpperCase(),
            status: "paid",
        };
    }

    if (normProvider === "stripe") {
        const providedSessionId = String(
            verificationPayload.sessionId || verificationPayload.stripe_session_id || verificationPayload.session_id || ""
        ).trim();
        const storedSessionId = String(txn?.providerSessionId || "").trim();
        if (providedSessionId && storedSessionId && providedSessionId !== storedSessionId) {
            throw new Error("Stripe sessionId does not match transaction.");
        }
        const sessionId = providedSessionId || storedSessionId;
        if (!sessionId) throw new Error("Stripe sessionId is required.");

        const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${creds.secretKey}` },
        });
        const session = await res.json();
        if (!res.ok || !session.id) {
            throw new Error(session?.error?.message || "Failed to retrieve Stripe session.");
        }
        if (session.payment_status !== "paid") {
            throw new Error(`Stripe payment not completed (status: ${session.payment_status}).`);
        }
        if (expectedAmount !== null || expectedCurrency) {
            assertCapturedAmountMatchesExpected({
                provider: "Stripe",
                expectedAmount,
                expectedCurrency,
                capturedAmountMinor: Number(session.amount_total),
                capturedCurrency: session.currency,
            });
        }

        return {
            verified: true,
            provider: "stripe",
            providerSessionId: session.id,
            providerOrderId: session.payment_intent || "",
            providerPaymentId: session.payment_intent || session.id,
            capturedAmountMinor: Number(session.amount_total),
            capturedCurrency: String(session.currency || "").toUpperCase(),
            status: "paid",
        };
    }

    if (normProvider === "paypal") {
        const orderId =
            verificationPayload.orderId ||
            verificationPayload.paypal_order_id ||
            verificationPayload.token ||
            txn?.providerOrderId ||
            txn?.providerSessionId;
        if (!orderId) throw new Error("PayPal orderId is required.");

        const { accessToken, baseUrl } = await fetchPaypalAccessToken(creds.clientId, creds.secretKey, creds.mode);
        const captureRes = await fetch(`${baseUrl}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
        });
        const captureData = await captureRes.json();

        let finalData = captureData;
        if (captureData.status !== "COMPLETED") {
            const getRes = await fetch(`${baseUrl}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json",
                },
            });
            finalData = await getRes.json();
            if (finalData.status !== "COMPLETED") {
                throw new Error(`PayPal payment not completed (status: ${finalData?.status || "unknown"}).`);
            }
        }

        const captureObj = finalData.purchase_units?.[0]?.payments?.captures?.[0];
        const captureId = captureObj?.id || orderId;
        const capCurrency = String(
            captureObj?.amount?.currency_code || finalData.purchase_units?.[0]?.amount?.currency_code || ""
        ).toUpperCase();
        const capVal = captureObj?.amount?.value ?? finalData.purchase_units?.[0]?.amount?.value;
        const capMinor = capVal !== undefined && capVal !== null
            ? toMinorUnits(Number(capVal), capCurrency || expectedCurrency || "USD")
            : NaN;

        if (expectedAmount !== null || expectedCurrency) {
            assertCapturedAmountMatchesExpected({
                provider: "PayPal",
                expectedAmount,
                expectedCurrency,
                capturedAmountMinor: capMinor,
                capturedCurrency: capCurrency,
            });
        }

        return {
            verified: true,
            provider: "paypal",
            providerOrderId: orderId,
            providerPaymentId: captureId,
            capturedAmountMinor: capMinor,
            capturedCurrency: capCurrency,
            status: "paid",
        };
    }

    throw new Error("Unsupported payment gateway provider.");
};

/**
 * Verifies inbound gateway webhook signatures for Stripe and Razorpay, and
 * validates PayPal webhook headers/payload via PayPal's verify-webhook-signature API.
 */
const verifyWebhookSignature = async ({ gatewayDoc, provider, rawBody, headers = {} }) => {
    const normProvider = String(provider || "").toLowerCase();
    const creds = resolveGatewayCredentials(gatewayDoc, normProvider);
    if (!creds) throw new Error("Payment gateway credentials not configured.");

    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "");

    if (normProvider === "razorpay") {
        const signature = headers["x-razorpay-signature"] || headers["X-Razorpay-Signature"];
        if (!creds.webhookSecret || !signature) {
            throw new Error("Razorpay webhook secret or signature missing.");
        }
        const expected = crypto.createHmac("sha256", creds.webhookSecret).update(bodyStr).digest("hex");
        const sigBuf = Buffer.from(String(signature));
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            throw new Error("Invalid Razorpay webhook signature.");
        }
        return JSON.parse(bodyStr);
    }

    if (normProvider === "stripe") {
        const sigHeader = headers["stripe-signature"] || headers["Stripe-Signature"];
        if (!creds.webhookSecret || !sigHeader) {
            throw new Error("Stripe webhook secret or signature header missing.");
        }
        const parts = Object.fromEntries(
            String(sigHeader)
                .split(",")
                .map((kv) => kv.split("="))
                .filter((pair) => pair.length === 2)
        );
        const timestamp = parts.t;
        const v1 = parts.v1;
        if (!timestamp || !v1) throw new Error("Malformed Stripe-Signature header.");

        const ageSec = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
        if (!Number.isFinite(ageSec) || ageSec > 300) {
            throw new Error("Stripe webhook timestamp outside allowed 5-minute tolerance.");
        }

        const expected = crypto
            .createHmac("sha256", creds.webhookSecret)
            .update(`${timestamp}.${bodyStr}`)
            .digest("hex");
        const sigBuf = Buffer.from(String(v1));
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            throw new Error("Invalid Stripe webhook signature.");
        }
        return JSON.parse(bodyStr);
    }

    if (normProvider === "paypal") {
        if (!creds.webhookId) {
            throw new Error("PayPal Webhook ID is not configured.");
        }
        const eventBody = JSON.parse(bodyStr);
        const { accessToken, baseUrl } = await fetchPaypalAccessToken(creds.clientId, creds.secretKey, creds.mode);

        const verifyRes = await fetch(`${baseUrl}/v1/notifications/verify-webhook-signature`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                auth_algo: headers["paypal-auth-algo"],
                cert_url: headers["paypal-cert-url"],
                transmission_id: headers["paypal-transmission-id"],
                transmission_sig: headers["paypal-transmission-sig"],
                transmission_time: headers["paypal-transmission-time"],
                webhook_id: creds.webhookId,
                webhook_event: eventBody,
            }),
        });
        const verifyData = await verifyRes.json();
        if (!verifyRes.ok || verifyData.verification_status !== "SUCCESS") {
            throw new Error("Invalid PayPal webhook signature.");
        }
        return eventBody;
    }

    throw new Error("Unsupported payment gateway provider.");
};

/**
 * Issues a full or partial refund using the Business's configured gateway credentials.
 */
const issueGatewayRefund = async ({
    gatewayDoc,
    provider,
    providerPaymentId,
    amount,
    currency = "USD",
    reason = "",
}) => {
    const normProvider = String(provider || "").toLowerCase();
    const creds = resolveGatewayCredentials(gatewayDoc, normProvider);
    if (!creds) throw new Error("Payment gateway credentials not configured.");
    if (!providerPaymentId) throw new Error("providerPaymentId is required for gateway refund.");

    const numericAmount = Number(amount);
    const hasPartialAmount = Number.isFinite(numericAmount) && numericAmount > 0;
    const upperCurrency = String(currency || "USD").toUpperCase();

    if (normProvider === "razorpay") {
        const instance = new Razorpay({ key_id: creds.keyId, key_secret: creds.keySecret });
        const payload = hasPartialAmount
            ? { amount: toMinorUnits(numericAmount, upperCurrency), notes: { reason: String(reason || "") } }
            : { notes: { reason: String(reason || "") } };
        const refund = await instance.payments.refund(providerPaymentId, payload);
        return {
            provider: "razorpay",
            providerRefundId: refund.id,
            status: refund.status === "failed" ? "failed" : "succeeded",
        };
    }

    if (normProvider === "stripe") {
        const params = new URLSearchParams();
        if (String(providerPaymentId).startsWith("pi_")) {
            params.append("payment_intent", providerPaymentId);
        } else {
            params.append("charge", providerPaymentId);
        }
        if (hasPartialAmount) {
            params.append("amount", String(toMinorUnits(numericAmount, upperCurrency)));
        }
        if (reason) params.append("metadata[reason]", String(reason).slice(0, 500));

        const res = await fetch("https://api.stripe.com/v1/refunds", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${creds.secretKey}`,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params.toString(),
        });
        const data = await res.json();
        if (!res.ok || !data.id) {
            throw new Error(data?.error?.message || "Stripe refund failed.");
        }
        return {
            provider: "stripe",
            providerRefundId: data.id,
            status: data.status === "failed" ? "failed" : data.status === "pending" ? "pending" : "succeeded",
        };
    }

    if (normProvider === "paypal") {
        const { accessToken, baseUrl } = await fetchPaypalAccessToken(creds.clientId, creds.secretKey, creds.mode);
        const paypalCurrency = normalizePaypalCurrency(upperCurrency);
        const decimals = THREE_DECIMAL_CURRENCIES.has(paypalCurrency)
            ? 3
            : ZERO_DECIMAL_CURRENCIES.has(paypalCurrency)
                ? 0
                : 2;
        const body = hasPartialAmount
            ? { amount: { value: numericAmount.toFixed(decimals), currency_code: paypalCurrency }, note_to_payer: String(reason || "").slice(0, 255) }
            : { note_to_payer: String(reason || "").slice(0, 255) };

        const res = await fetch(`${baseUrl}/v2/payments/captures/${encodeURIComponent(providerPaymentId)}/refund`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok || !data.id) {
            throw new Error(data?.message || "PayPal refund failed.");
        }
        return {
            provider: "paypal",
            providerRefundId: data.id,
            status: data.status === "FAILED" ? "failed" : data.status === "PENDING" ? "pending" : "succeeded",
        };
    }

    throw new Error("Unsupported payment gateway provider.");
};

module.exports = {
    toMinorUnits,
    assertCapturedAmountMatchesExpected,
    resolveGatewayCredentials,
    getActivePublicGateways,
    testGatewayCredentials,
    createGatewaySession,
    verifyAndCapturePayment,
    verifyWebhookSignature,
    issueGatewayRefund,
};