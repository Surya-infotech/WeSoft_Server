const PaymentGateway = require("../../../../models/AdminPanel/System/Setting/paymentgateway-model");
const { logAuditEvent } = require("../../../../utils/auditLogger");
const {
    encryptSecret,
    maskSecret,
    isMaskedSecret,
} = require("../../../../utils/cryptoSecretHelper");

const resolveUpdatedAdminSecret = (existingStored, incomingVal) => {
    if (incomingVal === undefined) return existingStored || "";
    const trimmed = String(incomingVal).trim();
    if (!trimmed) return "";
    if (isMaskedSecret(trimmed)) return existingStored || "";
    return encryptSecret(trimmed);
};

const sanitizeAdminGatewayResponse = (doc) => {
    const plain = doc?.toObject ? doc.toObject() : { ...(doc || {}) };
    const rp = plain.razorpay || {};
    const pp = plain.paypal || {};
    const st = plain.stripe || {};

    const rpSecretMasked = maskSecret(rp.razorpay_key_secret || "");
    const ppSecretMasked = maskSecret(pp.paypal_secret_key || "");
    const stSecretMasked = maskSecret(st.stripe_secret_key || "");

    return {
        ...plain,
        razorpay: {
            ...rp,
            razorpay_key_id: rp.razorpay_key_id || "",
            razorpay_key_secret: rpSecretMasked,
            razorpay_mode: rp.razorpay_mode || "sandbox",
            status: rp.status ?? true,
            hasKeySecret: Boolean(rpSecretMasked),
        },
        paypal: {
            ...pp,
            paypal_client_id: pp.paypal_client_id || "",
            paypal_secret_key: ppSecretMasked,
            paypal_mode: pp.paypal_mode || "sandbox",
            status: pp.status ?? true,
            hasSecretKey: Boolean(ppSecretMasked),
        },
        stripe: {
            ...st,
            stripe_publishable_key: st.stripe_publishable_key || "",
            stripe_secret_key: stSecretMasked,
            stripe_mode: st.stripe_mode || "sandbox",
            status: st.status ?? true,
            hasSecretKey: Boolean(stSecretMasked),
        },
    };
};

const get_payment_gateway_setting = async (req, res) => {
    try {
        const PaymentGatewayModel = PaymentGateway(req.db);
        let paymentGateway = await PaymentGatewayModel.findOne();

        if (!paymentGateway) {
            paymentGateway = new PaymentGatewayModel();
            await paymentGateway.save();
        }

        return res.status(200).json(sanitizeAdminGatewayResponse(paymentGateway));
    } catch (error) {
        console.log("Error retrieving payment gateway setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_payment_gateway_setting = async (req, res) => {
    try {
        const {
            gateway,
            razorpay,
            paypal,
            stripe,
            razorpay_key_id,
            razorpay_key_secret,
            razorpay_mode,
            paypal_client_id,
            paypal_secret_key,
            paypal_mode,
            stripe_publishable_key,
            stripe_secret_key,
            stripe_mode,
            status,
        } = req.body;

        const PaymentGatewayModel = PaymentGateway(req.db);
        let paymentGateway = await PaymentGatewayModel.findOne();

        if (!paymentGateway) {
            paymentGateway = new PaymentGatewayModel();
        }

        if (gateway === "razorpay" || razorpay) {
            const incomingRpSecret = razorpay?.razorpay_key_secret !== undefined
                ? razorpay.razorpay_key_secret
                : razorpay_key_secret;
            paymentGateway.razorpay = {
                razorpay_key_id: String(razorpay?.razorpay_key_id ?? razorpay_key_id ?? paymentGateway.razorpay?.razorpay_key_id ?? "").trim(),
                razorpay_key_secret: resolveUpdatedAdminSecret(paymentGateway.razorpay?.razorpay_key_secret, incomingRpSecret),
                razorpay_mode: (razorpay?.razorpay_mode ?? razorpay_mode ?? paymentGateway.razorpay?.razorpay_mode ?? "sandbox") === "live" ? "live" : "sandbox",
                status: razorpay?.status !== undefined ? Boolean(razorpay.status) : (status !== undefined && gateway === "razorpay" ? Boolean(status) : paymentGateway.razorpay?.status ?? true),
            };
        }

        if (gateway === "paypal" || paypal) {
            const incomingPpSecret = paypal?.paypal_secret_key !== undefined
                ? paypal.paypal_secret_key
                : paypal_secret_key;
            paymentGateway.paypal = {
                paypal_client_id: String(paypal?.paypal_client_id ?? paypal_client_id ?? paymentGateway.paypal?.paypal_client_id ?? "").trim(),
                paypal_secret_key: resolveUpdatedAdminSecret(paymentGateway.paypal?.paypal_secret_key, incomingPpSecret),
                paypal_mode: (paypal?.paypal_mode ?? paypal_mode ?? paymentGateway.paypal?.paypal_mode ?? "sandbox") === "live" ? "live" : "sandbox",
                status: paypal?.status !== undefined ? Boolean(paypal.status) : (status !== undefined && gateway === "paypal" ? Boolean(status) : paymentGateway.paypal?.status ?? true),
            };
        }

        if (gateway === "stripe" || stripe) {
            const incomingStSecret = stripe?.stripe_secret_key !== undefined
                ? stripe.stripe_secret_key
                : stripe_secret_key;
            paymentGateway.stripe = {
                stripe_publishable_key: String(stripe?.stripe_publishable_key ?? stripe_publishable_key ?? paymentGateway.stripe?.stripe_publishable_key ?? "").trim(),
                stripe_secret_key: resolveUpdatedAdminSecret(paymentGateway.stripe?.stripe_secret_key, incomingStSecret),
                stripe_mode: (stripe?.stripe_mode ?? stripe_mode ?? paymentGateway.stripe?.stripe_mode ?? "sandbox") === "live" ? "live" : "sandbox",
                status: stripe?.status !== undefined ? Boolean(stripe.status) : (status !== undefined && gateway === "stripe" ? Boolean(status) : paymentGateway.stripe?.status ?? true),
            };
        }

        paymentGateway.updatedAt = new Date().toISOString();
        paymentGateway.markModified("razorpay");
        paymentGateway.markModified("paypal");
        paymentGateway.markModified("stripe");
        await paymentGateway.save();

        await logAuditEvent(req, {
            action: "Payment Gateway Updated",
            category: "Settings",
            description: `Updated payment gateway credentials for ${gateway || "configured gateways"}`,
            targetResource: {
                resourceType: "PaymentGateway",
                resourceName: gateway || "Payment Gateways",
            },
            changes: {
                after: {
                    gateway: gateway || "all",
                    razorpay_mode: paymentGateway.razorpay?.razorpay_mode,
                    razorpay_status: paymentGateway.razorpay?.status,
                    razorpay_key_id: maskSecret(paymentGateway.razorpay?.razorpay_key_id),
                    paypal_mode: paymentGateway.paypal?.paypal_mode,
                    paypal_status: paymentGateway.paypal?.status,
                    paypal_client_id: maskSecret(paymentGateway.paypal?.paypal_client_id),
                    stripe_mode: paymentGateway.stripe?.stripe_mode,
                    stripe_status: paymentGateway.stripe?.status,
                    stripe_publishable_key: maskSecret(paymentGateway.stripe?.stripe_publishable_key),
                },
            },
        });

        return res.status(200).json(sanitizeAdminGatewayResponse(paymentGateway));
    } catch (error) {
        console.log("Error updating payment gateway setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_payment_gateway_setting,
    update_payment_gateway_setting,
};