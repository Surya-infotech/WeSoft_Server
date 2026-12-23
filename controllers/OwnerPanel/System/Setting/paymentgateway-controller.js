const moment = require("moment-timezone");
const Owner = require("../../../../models/UserType/owner-model");
const BusinessSchema = require("../../../../models/Owner/Main/business-model");
const BranchSchema = require("../../../../models/Owner/Main/branch-model");
const FiscalYearSchema = require("../../../../models/Owner/System/Setting/fiscalyear-model");
const MiscSettingSchema = require("../../../../models/Owner/System/Setting/miscsetting-model");
const OwnerPaymentGatewaySchema = require("../../../../models/Owner/System/Setting/paymentgateway-model");
const PaymentTransactionSchema = require("../../../../models/Owner/Finance/payment-transaction-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { paginateQuery } = require("../../../../utils/paginationHelper");
const { parseFiscalBoundaryUtc } = require("../../../../utils/parseFiscalBoundaryUtc");
const { logAuditEvent } = require("../../../../utils/auditLogger");
const {
    encryptSecret,
    decryptSecret,
    maskSecret,
    isMaskedSecret,
} = require("../../../../utils/cryptoSecretHelper");
const { testGatewayCredentials, issueGatewayRefund } = require("../../../../utils/paymentGatewayService");
const {
    getMembershipModels,
    syncMembershipDocToCustomerDB,
    dispatchMembershipNotificationAndEmail,
} = require("../../../../utils/membershipHelpers");
const { getPublicErrorPayload } = require("../../../../middlewares/securityMiddleware");

const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const buildIdQuery = (paramVal, numericField) => {
    if (isValidObjectIdString(paramVal)) {
        return { _id: String(paramVal).trim() };
    }
    const num = Number(paramVal);
    if (Number.isFinite(num)) {
        return { [numericField]: num };
    }
    return null;
};

const isOwnerAuthorized = (req, ownerDoc) => {
    if (!req?.user) return false;
    if (req.userType === "Manager" || req.user.employeeid != null) {
        return false;
    }
    if (req.userType === "Admin") return true;

    const tokenOwnerId = req.user.ownerid != null ? Number(req.user.ownerid) : null;
    const tokenMongoId = req.user._id ? String(req.user._id) : null;
    return (
        (tokenMongoId && String(ownerDoc._id) === tokenMongoId) ||
        (tokenOwnerId !== null && Number(ownerDoc.ownerid) === tokenOwnerId)
    );
};

const resolveOwnerAndBusinessContext = async (req, ownerIdParam, businessIdParam = null) => {
    const ownerQuery = buildIdQuery(ownerIdParam, "ownerid");
    if (!ownerQuery) {
        return { errorStatus: 400, errorMessage: "Invalid owner ID." };
    }

    const owner = await Owner(req.db).findOne(ownerQuery);
    if (!owner) {
        return { errorStatus: 404, errorMessage: "Owner not found." };
    }
    if (!isOwnerAuthorized(req, owner)) {
        return { errorStatus: 403, errorMessage: "Only business owners can manage payment gateway settings." };
    }
    if (!owner.dbName) {
        return { errorStatus: 400, errorMessage: "Database not found for this owner." };
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);

    let business = null;
    if (businessIdParam !== null && businessIdParam !== undefined) {
        const businessQuery = buildIdQuery(businessIdParam, "businessid");
        if (!businessQuery) {
            return { errorStatus: 400, errorMessage: "Invalid business ID." };
        }
        const BusinessModel =
            ownerDbConnection.models.Business ||
            ownerDbConnection.model("Business", BusinessSchema);
        business = await BusinessModel.findOne(businessQuery).lean();
        if (!business) {
            return { errorStatus: 404, errorMessage: "Business not found." };
        }
    }

    return { owner, ownerDbConnection, business };
};

const cleanedGatewayDbs = new Set();

const ensureOwnerGatewayCollectionClean = async (GatewayModel) => {
    const dbKey = GatewayModel?.db?.name || "";
    if (!dbKey || cleanedGatewayDbs.has(dbKey)) return;
    try {
        const col = GatewayModel.collection;
        const indexes = await col.indexes();
        const legacyIdx = indexes.find((idx) => idx.name === "ownerid_1_businessid_1_branchid_1");
        if (legacyIdx) {
            await col.dropIndex("ownerid_1_businessid_1_branchid_1").catch(() => { });
        }
        await col.createIndex({ ownerid: 1, businessid: 1 }, { unique: true }).catch(() => { });
        await GatewayModel.updateMany(
            { branchid: { $exists: true } },
            { $unset: { branchid: "" } },
            { strict: false }
        );
        cleanedGatewayDbs.add(dbKey);
    } catch (err) {
        console.warn("[OwnerPaymentGateway] Cleanup skipped:", err.message);
    }
};

const getOwnerGatewayModel = (conn) =>
    conn.models.OwnerPaymentGateway || conn.model("OwnerPaymentGateway", OwnerPaymentGatewaySchema);

const resolveUpdatedSecret = (existingEncrypted, incomingVal, clearFlag = false) => {
    if (clearFlag === true) return "";
    if (incomingVal === undefined) return existingEncrypted || "";
    const trimmed = String(incomingVal).trim();
    if (!trimmed) return "";
    if (isMaskedSecret(trimmed)) return existingEncrypted || "";
    return encryptSecret(trimmed);
};

const resolveCandidateSecret = (existingEncrypted, incomingVal) => {
    if (incomingVal === undefined || incomingVal === null) {
        return decryptSecret(existingEncrypted || "");
    }
    const trimmed = String(incomingVal).trim();
    if (!trimmed || isMaskedSecret(trimmed)) {
        return decryptSecret(existingEncrypted || "");
    }
    return trimmed;
};

const sanitizeGatewayResponse = (req, doc, ownerIdNum, businessIdNum) => {
    const hostProto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const hostName = req.get("host") || "";
    const baseWebhookUrl = hostName
        ? `${hostProto}://${hostName}/Webhook/CustomerPayment/${ownerIdNum}/${businessIdNum}`
        : `/Webhook/CustomerPayment/${ownerIdNum}/${businessIdNum}`;

    const rp = doc?.razorpay || {};
    const st = doc?.stripe || {};
    const pp = doc?.paypal || {};

    const rpSecretMasked = maskSecret(rp.razorpay_key_secret || "");
    const rpWebhookMasked = maskSecret(rp.razorpay_webhook_secret || "");
    const stSecretMasked = maskSecret(st.stripe_secret_key || "");
    const stWebhookMasked = maskSecret(st.stripe_webhook_secret || "");
    const ppSecretMasked = maskSecret(pp.paypal_secret_key || "");

    return {
        ownerid: ownerIdNum,
        businessid: businessIdNum,
        razorpay: {
            razorpay_key_id: rp.razorpay_key_id || "",
            razorpay_key_secret: rpSecretMasked,
            razorpay_webhook_secret: rpWebhookMasked,
            razorpay_mode: rp.razorpay_mode || "sandbox",
            status: Boolean(rp.status),
            hasKeySecret: Boolean(rpSecretMasked),
            hasWebhookSecret: Boolean(rpWebhookMasked),
        },
        stripe: {
            stripe_publishable_key: st.stripe_publishable_key || "",
            stripe_secret_key: stSecretMasked,
            stripe_webhook_secret: stWebhookMasked,
            stripe_mode: st.stripe_mode || "sandbox",
            status: Boolean(st.status),
            hasSecretKey: Boolean(stSecretMasked),
            hasWebhookSecret: Boolean(stWebhookMasked),
        },
        paypal: {
            paypal_client_id: pp.paypal_client_id || "",
            paypal_secret_key: ppSecretMasked,
            paypal_webhook_id: pp.paypal_webhook_id || "",
            paypal_mode: pp.paypal_mode || "sandbox",
            status: Boolean(pp.status),
            hasSecretKey: Boolean(ppSecretMasked),
        },
        webhookUrls: {
            razorpay: `${baseWebhookUrl}/razorpay`,
            stripe: `${baseWebhookUrl}/stripe`,
            paypal: `${baseWebhookUrl}/paypal`,
        },
        updatedBy: doc?.updatedBy || "",
        createdAt: doc?.createdAt || null,
        updatedAt: doc?.updatedAt || null,
    };
};

const get_business_payment_gateways = async (req, res) => {
    try {
        const ctx = await resolveOwnerAndBusinessContext(req, req.params.ownerId, req.params.businessId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const GatewayModel = getOwnerGatewayModel(ctx.ownerDbConnection);
        await ensureOwnerGatewayCollectionClean(GatewayModel);
        const ownerIdNum = Number(ctx.owner.ownerid);
        const businessIdNum = Number(ctx.business.businessid);

        let doc = await GatewayModel.findOne({ ownerid: ownerIdNum, businessid: businessIdNum });
        if (!doc) {
            doc = await GatewayModel.create({
                ownerid: ownerIdNum,
                businessid: businessIdNum,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            });
        }

        return res.status(200).json(sanitizeGatewayResponse(req, doc, ownerIdNum, businessIdNum));
    } catch (error) {
        console.error("Error fetching business payment gateways:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_business_payment_gateways = async (req, res) => {
    try {
        const ctx = await resolveOwnerAndBusinessContext(req, req.params.ownerId, req.params.businessId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const GatewayModel = getOwnerGatewayModel(ctx.ownerDbConnection);
        await ensureOwnerGatewayCollectionClean(GatewayModel);
        const ownerIdNum = Number(ctx.owner.ownerid);
        const businessIdNum = Number(ctx.business.businessid);

        let doc = await GatewayModel.findOne({ ownerid: ownerIdNum, businessid: businessIdNum });
        if (!doc) {
            doc = new GatewayModel({
                ownerid: ownerIdNum,
                businessid: businessIdNum,
                createdAt: new Date().toISOString(),
            });
        }

        const {
            gateway,
            razorpay,
            stripe,
            paypal,
        } = req.body || {};

        const updateRazorpay = gateway === "razorpay" || Boolean(razorpay);
        if (updateRazorpay) {
            const input = razorpay || req.body;
            const nextKeyId = String(input.razorpay_key_id ?? doc.razorpay?.razorpay_key_id ?? "").trim();
            const nextKeySecret = resolveUpdatedSecret(
                doc.razorpay?.razorpay_key_secret,
                input.razorpay_key_secret,
                input.clearKeySecret
            );
            const nextWebhookSecret = resolveUpdatedSecret(
                doc.razorpay?.razorpay_webhook_secret,
                input.razorpay_webhook_secret,
                input.clearWebhookSecret
            );
            const nextMode = (input.razorpay_mode ?? doc.razorpay?.razorpay_mode ?? "sandbox") === "live" ? "live" : "sandbox";
            const nextStatus = input.status !== undefined ? Boolean(input.status) : Boolean(doc.razorpay?.status);

            if (nextStatus && (!nextKeyId || !nextKeySecret)) {
                return res.status(400).json({ message: "Razorpay Key ID and Key Secret are required to enable Razorpay." });
            }

            doc.razorpay = {
                razorpay_key_id: nextKeyId,
                razorpay_key_secret: nextKeySecret,
                razorpay_webhook_secret: nextWebhookSecret,
                razorpay_mode: nextMode,
                status: nextStatus,
            };
            doc.markModified("razorpay");
        }

        const updateStripe = gateway === "stripe" || Boolean(stripe);
        if (updateStripe) {
            const input = stripe || req.body;
            const nextPubKey = String(input.stripe_publishable_key ?? doc.stripe?.stripe_publishable_key ?? "").trim();
            const nextSecKey = resolveUpdatedSecret(
                doc.stripe?.stripe_secret_key,
                input.stripe_secret_key,
                input.clearSecretKey
            );
            const nextWebhookSecret = resolveUpdatedSecret(
                doc.stripe?.stripe_webhook_secret,
                input.stripe_webhook_secret,
                input.clearWebhookSecret
            );
            const nextMode = (input.stripe_mode ?? doc.stripe?.stripe_mode ?? "sandbox") === "live" ? "live" : "sandbox";
            const nextStatus = input.status !== undefined ? Boolean(input.status) : Boolean(doc.stripe?.status);

            if (nextStatus && (!nextPubKey || !nextSecKey)) {
                return res.status(400).json({ message: "Stripe Publishable Key and Secret Key are required to enable Stripe." });
            }

            doc.stripe = {
                stripe_publishable_key: nextPubKey,
                stripe_secret_key: nextSecKey,
                stripe_webhook_secret: nextWebhookSecret,
                stripe_mode: nextMode,
                status: nextStatus,
            };
            doc.markModified("stripe");
        }

        const updatePaypal = gateway === "paypal" || Boolean(paypal);
        if (updatePaypal) {
            const input = paypal || req.body;
            const nextClientId = String(input.paypal_client_id ?? doc.paypal?.paypal_client_id ?? "").trim();
            const nextSecretKey = resolveUpdatedSecret(
                doc.paypal?.paypal_secret_key,
                input.paypal_secret_key,
                input.clearSecretKey
            );
            const nextWebhookId = String(input.paypal_webhook_id ?? doc.paypal?.paypal_webhook_id ?? "").trim();
            const nextMode = (input.paypal_mode ?? doc.paypal?.paypal_mode ?? "sandbox") === "live" ? "live" : "sandbox";
            const nextStatus = input.status !== undefined ? Boolean(input.status) : Boolean(doc.paypal?.status);

            if (nextStatus && (!nextClientId || !nextSecretKey)) {
                return res.status(400).json({ message: "PayPal Client ID and Secret Key are required to enable PayPal." });
            }

            doc.paypal = {
                paypal_client_id: nextClientId,
                paypal_secret_key: nextSecretKey,
                paypal_webhook_id: nextWebhookId,
                paypal_mode: nextMode,
                status: nextStatus,
            };
            doc.markModified("paypal");
        }

        const actorName = `${ctx.owner.ownerfirstname || ""} ${ctx.owner.ownerlastname || ""}`.trim() || ctx.owner.email || "";
        doc.updatedBy = actorName;
        doc.updatedAt = new Date().toISOString();
        await doc.save();

        const sanitized = sanitizeGatewayResponse(req, doc, ownerIdNum, businessIdNum);
        await logAuditEvent(req, {
            action: "Business Payment Gateway Updated",
            category: "Settings",
            description: `Updated payment gateway settings for business ${ctx.business.businessname || businessIdNum}`,
            targetResource: {
                resourceType: "OwnerPaymentGateway",
                resourceId: String(businessIdNum),
                resourceName: ctx.business.businessname || `Business #${businessIdNum}`,
            },
            changes: {
                after: {
                    gateway: gateway || "general",
                    razorpay: {
                        mode: sanitized.razorpay.razorpay_mode,
                        status: sanitized.razorpay.status,
                        keyId: maskSecret(sanitized.razorpay.razorpay_key_id),
                    },
                    stripe: {
                        mode: sanitized.stripe.stripe_mode,
                        status: sanitized.stripe.status,
                        publishableKey: maskSecret(sanitized.stripe.stripe_publishable_key),
                    },
                    paypal: {
                        mode: sanitized.paypal.paypal_mode,
                        status: sanitized.paypal.status,
                        clientId: maskSecret(sanitized.paypal.paypal_client_id),
                    },
                },
            },
        });

        return res.status(200).json(sanitized);
    } catch (error) {
        console.error("Error updating business payment gateways:", error);
        return res.status(500).json(getPublicErrorPayload(error, "Error updating business payment gateways"));
    }
};

const test_business_payment_gateway = async (req, res) => {
    try {
        const ctx = await resolveOwnerAndBusinessContext(req, req.params.ownerId, req.params.businessId);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const GatewayModel = getOwnerGatewayModel(ctx.ownerDbConnection);
        await ensureOwnerGatewayCollectionClean(GatewayModel);
        const ownerIdNum = Number(ctx.owner.ownerid);
        const businessIdNum = Number(ctx.business.businessid);
        const existingDoc = await GatewayModel.findOne({ ownerid: ownerIdNum, businessid: businessIdNum }).lean();

        const provider = String(req.body?.provider || req.body?.gateway || "").toLowerCase();
        if (!["razorpay", "stripe", "paypal"].includes(provider)) {
            return res.status(400).json({ message: "Valid gateway provider (razorpay, stripe, paypal) is required." });
        }

        let credentials = {};
        if (provider === "razorpay") {
            const input = req.body?.razorpay || req.body || {};
            credentials = {
                keyId: String(input.razorpay_key_id ?? existingDoc?.razorpay?.razorpay_key_id ?? "").trim(),
                keySecret: resolveCandidateSecret(existingDoc?.razorpay?.razorpay_key_secret, input.razorpay_key_secret),
            };
        } else if (provider === "stripe") {
            const input = req.body?.stripe || req.body || {};
            credentials = {
                publishableKey: String(input.stripe_publishable_key ?? existingDoc?.stripe?.stripe_publishable_key ?? "").trim(),
                secretKey: resolveCandidateSecret(existingDoc?.stripe?.stripe_secret_key, input.stripe_secret_key),
                mode: (input.stripe_mode ?? existingDoc?.stripe?.stripe_mode ?? "sandbox") === "live" ? "live" : "sandbox",
            };
        } else if (provider === "paypal") {
            const input = req.body?.paypal || req.body || {};
            credentials = {
                clientId: String(input.paypal_client_id ?? existingDoc?.paypal?.paypal_client_id ?? "").trim(),
                secretKey: resolveCandidateSecret(existingDoc?.paypal?.paypal_secret_key, input.paypal_secret_key),
                mode: (input.paypal_mode ?? existingDoc?.paypal?.paypal_mode ?? "sandbox") === "live" ? "live" : "sandbox",
            };
        }

        const result = await testGatewayCredentials({ provider, credentials });
        return res.status(200).json(result);
    } catch (error) {
        console.error("Gateway credential test failed:", error.message);
        return res.status(400).json({ ok: false, message: error.message || "Gateway verification failed." });
    }
};

const get_payment_transactions = async (req, res) => {
    try {
        const ctx = await resolveOwnerAndBusinessContext(req, req.params.ownerId, null);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const PaymentTransactionModel =
            ctx.ownerDbConnection.models.PaymentTransaction ||
            ctx.ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);

        const baseFilter = { ownerid: Number(ctx.owner.ownerid) };
        if (req.query.businessid && Number.isFinite(Number(req.query.businessid))) {
            baseFilter.businessid = Number(req.query.businessid);
        }
        const branchParam = req.params.selectedBranch ?? req.query.branchid ?? req.query.selectedBranch;
        if (branchParam && branchParam !== "all" && Number.isFinite(Number(branchParam))) {
            baseFilter.branchid = Number(branchParam);
        }
        const fyParam = req.params.selectedFiscalYear ?? req.query.fiscalyearid ?? req.query.selectedFiscalYear;
        if (fyParam && fyParam !== "all" && Number.isFinite(Number(fyParam))) {
            baseFilter.fiscalyearid = Number(fyParam);
        }
        if (req.query.purpose && req.query.purpose !== "all") {
            baseFilter.purpose = String(req.query.purpose);
        }
        if (req.query.provider && req.query.provider !== "all") {
            baseFilter.provider = String(req.query.provider);
        }
        if (req.query.status && req.query.status !== "all") {
            baseFilter.status = String(req.query.status);
        }

        const BranchModel =
            ctx.ownerDbConnection.models.Branches ||
            ctx.ownerDbConnection.models.Branch ||
            ctx.ownerDbConnection.model("Branch", BranchSchema);
        const BusinessModel =
            ctx.ownerDbConnection.models.Business ||
            ctx.ownerDbConnection.model("Business", BusinessSchema);
        const FiscalYearModel =
            ctx.ownerDbConnection.models.FiscalYear ||
            ctx.ownerDbConnection.model("FiscalYear", FiscalYearSchema, "fiscalyears");
        const MiscSettingModel =
            ctx.ownerDbConnection.models.MiscSetting ||
            ctx.ownerDbConnection.model("MiscSetting", MiscSettingSchema);

        const [miscSetting, allFiscalYears] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: Number(ctx.owner.ownerid) }).select("timeZone").lean(),
            FiscalYearModel.find({ ownerid: Number(ctx.owner.ownerid) }).lean(),
        ]);

        const timeZone = miscSetting?.timeZone || "UTC";

        // One-time auto-backfill for legacy PaymentTransaction docs missing fiscalyearid
        const legacyMissingFy = await PaymentTransactionModel.find({
            ownerid: Number(ctx.owner.ownerid),
            $or: [{ fiscalyearid: null }, { fiscalyearid: { $exists: false } }],
        })
            .select("_id createdAt")
            .lean();

        if (legacyMissingFy.length > 0 && allFiscalYears.length > 0) {
            const fyRanges = allFiscalYears.map((fy) => {
                const startUtc = parseFiscalBoundaryUtc(fy.startdate);
                const endUtc = parseFiscalBoundaryUtc(fy.enddate);
                return {
                    fiscalyearid: Number(fy.fiscalyearid),
                    isActive: /^active$/i.test(String(fy.status || "")),
                    startIso: startUtc ? moment.tz(startUtc.toISOString().slice(0, 10), timeZone).startOf("day").toISOString() : "",
                    endIso: endUtc ? moment.tz(endUtc.toISOString().slice(0, 10), timeZone).endOf("day").toISOString() : "",
                };
            });
            const fallbackFy = fyRanges.find((r) => r.isActive) || fyRanges[0];
            const bulkOps = legacyMissingFy.map((doc) => {
                const ts = String(doc.createdAt || "");
                const matched = fyRanges.find((r) => r.startIso && r.endIso && ts >= r.startIso && ts <= r.endIso) || fallbackFy;
                return {
                    updateOne: {
                        filter: { _id: doc._id },
                        update: { $set: { fiscalyearid: matched.fiscalyearid } },
                    },
                };
            });
            if (bulkOps.length > 0) {
                await PaymentTransactionModel.bulkWrite(bulkOps);
            }
        }

        let gteIso = null;
        let lteIso = null;

        if (req.query.fromDate) {
            gteIso = moment.tz(String(req.query.fromDate).trim().slice(0, 10), timeZone).startOf("day").toISOString();
        }
        if (req.query.toDate) {
            lteIso = moment.tz(String(req.query.toDate).trim().slice(0, 10), timeZone).endOf("day").toISOString();
        }

        if (gteIso || lteIso) {
            baseFilter.createdAt = {};
            if (gteIso) baseFilter.createdAt.$gte = gteIso;
            if (lteIso) baseFilter.createdAt.$lte = lteIso;
        }

        const [branches, businesses, summaryRows, result] = await Promise.all([
            BranchModel.find({}).select("branchid branchname currency currencysymbol currencyposition decimal thousandseparator decimalseparator").lean(),
            BusinessModel.find({}).select("businessid businessname").lean(),
            PaymentTransactionModel.find(baseFilter).select("amount refundedTotal status").lean(),
            paginateQuery(PaymentTransactionModel, req.query, {
                baseFilter,
                searchFields: ["transactionRef", "customername", "customerphone", "providerOrderId", "providerPaymentId", "targetEntityId"],
                defaultSort: { createdAt: -1 },
            }),
        ]);

        const branchObjMap = Object.fromEntries(branches.map((b) => [Number(b.branchid), b]));
        const businessMap = Object.fromEntries(businesses.map((b) => [Number(b.businessid), b.businessname || ""]));
        const selectedBranchCurrency = baseFilter.branchid != null
            ? (branchObjMap[Number(baseFilter.branchid)] || null)
            : (branches[0] || null);

        const enrichRows = (rows) =>
            (rows || []).map((row) => {
                const bInfo = row.branchid != null ? branchObjMap[Number(row.branchid)] : null;
                return {
                    ...row,
                    branchname: bInfo?.branchname || "",
                    businessname: row.businessid != null ? (businessMap[Number(row.businessid)] || "") : "",
                    currencyDetails: bInfo ? {
                        currency: bInfo.currency || row.currency || "USD",
                        currencysymbol: bInfo.currencysymbol || "$",
                        currencyposition: bInfo.currencyposition || "left",
                        decimal: bInfo.decimal ?? 2,
                        thousandseparator: bInfo.thousandseparator ?? ",",
                        decimalseparator: bInfo.decimalseparator ?? ".",
                    } : null,
                };
            });

        const summary = summaryRows.reduce(
            (acc, row) => {
                acc.totalCount += 1;
                const amt = Number(row.amount || 0);
                const refAmt = Number(row.refundedTotal || 0);
                if (["paid", "partially_refunded", "refunded"].includes(row.status)) {
                    acc.paidCount += 1;
                    acc.grossAmount += amt;
                }
                if (refAmt > 0 || row.status === "refunded" || row.status === "partially_refunded") {
                    acc.refundedCount += 1;
                    acc.refundedAmount += refAmt > 0 ? refAmt : amt;
                }
                if (row.status === "failed") {
                    acc.failedCount += 1;
                }
                return acc;
            },
            { totalCount: 0, paidCount: 0, failedCount: 0, refundedCount: 0, grossAmount: 0, refundedAmount: 0, netAmount: 0 }
        );
        summary.netAmount = Math.max(0, summary.grossAmount - summary.refundedAmount);

        const currencyDetails = selectedBranchCurrency
            ? {
                currency: selectedBranchCurrency.currency || "USD",
                currencysymbol: selectedBranchCurrency.currencysymbol || "$",
                currencyposition: selectedBranchCurrency.currencyposition || "left",
                decimal: selectedBranchCurrency.decimal ?? 2,
                thousandseparator: selectedBranchCurrency.thousandseparator ?? ",",
                decimalseparator: selectedBranchCurrency.decimalseparator ?? ".",
            }
            : null;

        if (!result.isPaginated) {
            return res.status(200).json(enrichRows(result.data));
        }
        return res.status(200).json({
            ...result,
            data: enrichRows(result.data),
            summary,
            currencyDetails,
        });
    } catch (error) {
        console.error("Error fetching payment transactions:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * POST /Owner/Finance/RefundMembershipTransaction/:ownerId/:transactionRef
 * Issues a gateway refund (full or partial) for a paid online membership transaction
 * using the business's configured gateway credentials and mirrors status to CustomerMembership & CustomerDB.
 */
const refund_membership_transaction = async (req, res) => {
    try {
        const ctx = await resolveOwnerAndBusinessContext(req, req.params.ownerId, null);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }

        const transactionRef = String(req.params.transactionRef || "").trim();
        if (!transactionRef) {
            return res.status(400).json({ message: "transactionRef is required." });
        }

        const PaymentTransactionModel =
            ctx.ownerDbConnection.models.PaymentTransaction ||
            ctx.ownerDbConnection.model("PaymentTransaction", PaymentTransactionSchema);
        const GatewayModel = getOwnerGatewayModel(ctx.ownerDbConnection);

        const txn = await PaymentTransactionModel.findOne({
            ownerid: Number(ctx.owner.ownerid),
            transactionRef,
        });
        if (!txn) {
            return res.status(404).json({ message: "Payment transaction not found." });
        }
        if (txn.purpose !== "membership" && txn.purpose !== "membership_renewal") {
            return res.status(400).json({ message: "Only membership gateway transactions can be refunded here." });
        }
        if (!["paid", "partially_refunded"].includes(txn.status) || !txn.providerPaymentId) {
            return res.status(400).json({ message: "Transaction is not eligible for a gateway refund." });
        }

        const remainingRefundable = Math.max(0, Number((Number(txn.amount || 0) - Number(txn.refundedTotal || 0)).toFixed(2)));
        if (remainingRefundable <= 0) {
            return res.status(400).json({ message: "Transaction has already been fully refunded." });
        }

        const requestedAmt = req.body?.amount != null ? Number(req.body.amount) : remainingRefundable;
        const effectiveRefund = Number.isFinite(requestedAmt) && requestedAmt > 0
            ? Math.min(remainingRefundable, Number(requestedAmt.toFixed(2)))
            : remainingRefundable;
        const reason = String(req.body?.reason || "Membership payment refund").trim();

        const gatewayDoc = await GatewayModel.findOne({
            ownerid: Number(ctx.owner.ownerid),
            businessid: Number(txn.businessid),
        }).lean();
        if (!gatewayDoc) {
            return res.status(404).json({ message: "Business payment gateway configuration not found." });
        }

        const refundRes = await issueGatewayRefund({
            gatewayDoc,
            provider: txn.provider,
            providerPaymentId: txn.providerPaymentId,
            amount: effectiveRefund,
            currency: txn.currency,
            reason,
        });

        const actorName =
            `${ctx.owner.ownerfirstname || ""} ${ctx.owner.ownerlastname || ""}`.trim() ||
            ctx.owner.email ||
            "Owner";
        const nowIso = new Date().toISOString();

        txn.refundedTotal = Number((Number(txn.refundedTotal || 0) + effectiveRefund).toFixed(2));
        txn.status = txn.refundedTotal >= Number(txn.amount || 0) ? "refunded" : "partially_refunded";
        txn.refunds = Array.isArray(txn.refunds) ? txn.refunds : [];
        txn.refunds.push({
            refundId: `RFD-${Date.now().toString(36).toUpperCase()}`,
            providerRefundId: refundRes.providerRefundId || "",
            amount: effectiveRefund,
            reason,
            status: refundRes.status || "succeeded",
            refundedBy: actorName,
            refundedAt: nowIso,
        });
        txn.updatedAt = nowIso;
        await txn.save();

        // Update matching CustomerMembership paymentHistory & expire initial pass if fully refunded
        const { CustomerMembershipModel } = getMembershipModels(ctx.ownerDbConnection);
        const memberQuery = {
            ownerid: Number(ctx.owner.ownerid),
            $or: [
                ...(txn.targetEntityId && Number.isFinite(Number(txn.targetEntityId))
                    ? [{ membershipid: Number(txn.targetEntityId) }]
                    : []),
                { "paymentHistory.transactionRef": txn.transactionRef },
            ],
        };
        const memberDoc = await CustomerMembershipModel.findOne(memberQuery);
        if (memberDoc) {
            let updatedHistory = false;
            memberDoc.paymentHistory = (memberDoc.paymentHistory || []).map((entry) => {
                if (entry.transactionRef === txn.transactionRef) {
                    updatedHistory = true;
                    return {
                        ...(typeof entry.toObject === "function" ? entry.toObject() : entry),
                        paymentStatus: txn.status === "refunded" ? "Refunded" : "Partially Refunded",
                    };
                }
                return entry;
            });
            if (updatedHistory) {
                memberDoc.markModified("paymentHistory");
            }
            if (txn.purpose === "membership" && txn.status === "refunded") {
                memberDoc.status = "expired";
                memberDoc.endDate = nowIso;
            }
            memberDoc.updatedAt = nowIso;
            await memberDoc.save();
            await syncMembershipDocToCustomerDB(memberDoc);

            dispatchMembershipNotificationAndEmail({
                membership: memberDoc,
                eventType: "refunded",
                amountLabel: `${txn.currency} ${effectiveRefund.toFixed(2)}`,
                owner: ctx.owner,
                ownerDbConnection: ctx.ownerDbConnection,
            }).catch(() => { });
        }

        await logAuditEvent(req, {
            action: "Membership Gateway Refund Issued",
            category: "Finance",
            description: `Refunded ${txn.currency} ${effectiveRefund.toFixed(2)} for membership txn ${txn.transactionRef}`,
            targetResource: {
                resourceType: "PaymentTransaction",
                resourceId: txn.transactionRef,
                resourceName: txn.transactionRef,
            },
            changes: {
                after: {
                    refundAmount: effectiveRefund,
                    status: txn.status,
                    providerRefundId: refundRes.providerRefundId || "",
                    reason,
                },
            },
        });

        return res.status(200).json({
            message: "Membership gateway refund processed successfully.",
            transaction: txn,
            refund: refundRes,
        });
    } catch (error) {
        console.error("Error refunding membership transaction:", error);
        return res.status(400).json({ message: error.message || "Gateway refund failed." });
    }
};

module.exports = {
    get_business_payment_gateways,
    update_business_payment_gateways,
    test_business_payment_gateway,
    get_payment_transactions,
    refund_membership_transaction,
};