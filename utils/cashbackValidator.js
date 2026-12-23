"use strict";

const OrderSchema = require("../models/Owner/Home/Order-model");
const CustomerOrderSchema = require("../models/Customer/Order/order-model");
const MiscSettingSchema = require("../models/Owner/System/Setting/miscsetting-model");
const BranchHoursSchema = require("../models/Owner/Main/branchours-model");
const BranchSchema = require("../models/Owner/Main/branch-model");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { isOwnerModuleEnabled } = require("./subscriptionModuleHelper");
const {
    roundMoney,
    normalizePhoneDigits,
    buildPhoneLookupQuery,
    getCashbackModels,
    getOwnerCustomerModel,
    getNextCashbackSequence,
    normalizeChannelName,
    normalizeCurrencyCode,
    ensureWalletAccountCurrencyIndex,
    syncOwnerCustomerWalletBalance,
    getOrCreateWalletAccount,
    computeCashbackExpiresAtIso,
    findMatchingCashbackRule,
    computeCashbackAmountForRule,
    drainWalletBatchesFIFO,
} = require("./cashbackHelpers");
const { releaseGiftCardAtomic } = require("./giftCardValidator");
const { resolveTenantCurrencyMeta } = require("./currencyMetaHelper");

const resolveBranchCurrencyCode = async (ownerDbConnection, branchId, explicitCurrency = "") => {
    const direct = normalizeCurrencyCode(explicitCurrency);
    if (direct) return direct;
    const bNum = Number(branchId);
    if (!ownerDbConnection || !Number.isFinite(bNum)) return "";
    const BranchModel = ownerDbConnection.models.Branches || ownerDbConnection.models.Branch || ownerDbConnection.model("Branches", BranchSchema);
    const branch = await BranchModel.findOne({ branchid: bNum }).select("currency").lean().catch(() => null);
    return normalizeCurrencyCode(branch?.currency);
};

/**
 * Extracts requested Cashback Wallet redemption intent from request payload.
 */
const parseRequestedWalletAmount = (reqBody = {}, explicitAmount = null, explicitUseWallet = false) => {
    const rawAmt = explicitAmount != null
        ? explicitAmount
        : (reqBody?.walletAmount ?? reqBody?.walletPaidAmount ?? reqBody?.cashbackWalletAmount ?? null);
    const numAmt = rawAmt != null && rawAmt !== "" ? roundMoney(rawAmt) : null;
    const useFlag = Boolean(explicitUseWallet || reqBody?.useWallet === true || reqBody?.useCashbackWallet === true);
    return { numAmt, useFlag };
};

/**
 * Validates customer Cashback Wallet redemption against SaaS `cashback` module flag,
 * account balance, and remaining payable order total (never allowing > balance or > remaining total).
 */
const validateCashbackWalletRedemption = async ({
    ownerDbConnection,
    adminDb,
    ownerId,
    businessId,
    branchId = null,
    branchCurrency = "",
    channel = "",
    customerId = null,
    customerPhone = "",
    reqBody = {},
    walletAmount = null,
    useWallet = false,
    orderTotalRemaining = 0,
}) => {
    const { numAmt, useFlag } = parseRequestedWalletAmount(reqBody, walletAmount, useWallet);
    if ((numAmt == null || numAmt <= 0) && !useFlag) {
        return { valid: true, applied: false, amountApplied: 0, account: null };
    }

    const normChannel = normalizeChannelName(channel || reqBody?.channel || reqBody?.createdBy || "");
    if (normChannel === "pos" || normChannel === "employee_app") {
        return {
            valid: false,
            statusCode: 403,
            message: "Cashback wallet can only be redeemed on Customer App and Customer Website.",
        };
    }

    if (numAmt != null && (!Number.isFinite(numAmt) || numAmt < 0)) {
        return { valid: false, statusCode: 400, message: "Invalid wallet amount requested." };
    }

    if (!ownerDbConnection || !Number.isFinite(Number(businessId))) {
        return { valid: false, statusCode: 400, message: "Invalid business context for wallet redemption." };
    }

    let moduleActive = true;
    if (adminDb && ownerId != null) {
        moduleActive = await isOwnerModuleEnabled(adminDb, ownerId, "cashback");
    }

    const bizNum = Number(businessId);
    const remaining = Math.max(0, roundMoney(orderTotalRemaining));
    if (remaining <= 0) {
        if (numAmt != null && numAmt > 0) {
            return { valid: false, statusCode: 400, message: "Order payable balance is already covered." };
        }
        return { valid: true, applied: false, amountApplied: 0, account: null };
    }

    const { CustomerWalletAccountModel } = getCashbackModels(ownerDbConnection);
    await ensureWalletAccountCurrencyIndex(CustomerWalletAccountModel);

    const targetCurrency = await resolveBranchCurrencyCode(
        ownerDbConnection,
        branchId ?? reqBody?.branchid,
        branchCurrency || reqBody?.currency || ""
    );

    let phoneDigits = normalizePhoneDigits(customerPhone);

    if (!phoneDigits && customerId != null && Number.isFinite(Number(customerId))) {
        const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
        const ownerCust = await OwnerCustomerModel.findOne({ customerid: Number(customerId) }).select("phone").lean();
        if (ownerCust?.phone) phoneDigits = normalizePhoneDigits(ownerCust.phone);
    }

    const findMatchingCurrencyAccount = async (identityClause) => {
        if (!targetCurrency) {
            return await CustomerWalletAccountModel.findOne({
                businessid: bizNum,
                ...identityClause,
            })
                .sort({ availableBalance: -1, updatedAt: -1 })
                .lean();
        }
        const exact = await CustomerWalletAccountModel.findOne({
            businessid: bizNum,
            ...identityClause,
            currency: targetCurrency,
        }).lean();
        if (exact) return exact;
        return await CustomerWalletAccountModel.findOne({
            businessid: bizNum,
            ...identityClause,
            $or: [{ currency: "" }, { currency: null }, { currency: { $exists: false } }],
        }).lean();
    };

    let account = null;
    if (phoneDigits) {
        const phoneQuery = buildPhoneLookupQuery(phoneDigits, "customerphone");
        account = await findMatchingCurrencyAccount(phoneQuery || { customerphone: phoneDigits });
    }
    if (!account && customerId != null && Number.isFinite(Number(customerId))) {
        account = await findMatchingCurrencyAccount({ customerid: Number(customerId) });
    }

    const available = Math.max(0, roundMoney(account?.availableBalance || 0));
    if (!moduleActive && available <= 0) {
        return {
            valid: false,
            statusCode: 403,
            message: "Cashback & Wallet module is not active in your subscription plan.",
        };
    }
    if (!account || available <= 0) {
        if (numAmt != null && numAmt > 0) {
            const msg = targetCurrency
                ? `Insufficient cashback wallet balance for ${targetCurrency}.`
                : "Insufficient cashback wallet balance.";
            return { valid: false, statusCode: 400, message: msg };
        }
        return { valid: true, applied: false, amountApplied: 0, account: account || null };
    }

    if (numAmt != null && numAmt > available + 0.001) {
        return {
            valid: false,
            statusCode: 400,
            message: `Requested wallet amount (${numAmt.toFixed(2)}) exceeds available balance (${available.toFixed(2)}).`,
        };
    }

    const targetAmount = numAmt != null && numAmt > 0
        ? Math.min(numAmt, available, remaining)
        : Math.min(available, remaining);
    const amountApplied = roundMoney(targetAmount);

    if (amountApplied <= 0) {
        return { valid: true, applied: false, amountApplied: 0, account };
    }

    return {
        valid: true,
        applied: true,
        amountApplied,
        account,
    };
};

/**
 * Atomically debits wallet balance with conditional `$gte`, drains FIFO earn batches,
 * appends immutable `"redeem"` ledger entry, and syncs `OwnerCustomer.walletBalance`.
 */
const redeemWalletAtomic = async ({
    ownerDbConnection,
    account,
    businessId,
    amountToRedeem,
    orderId = "",
    orderno = null,
    branchId = null,
    channel = "",
    employeeId = null,
    employeeName = "",
    reason = "",
    session = null,
}) => {
    const amt = roundMoney(amountToRedeem);
    if (!ownerDbConnection || !account || amt <= 0) {
        return { success: false, message: "Invalid wallet redemption parameters." };
    }

    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const nowIso = new Date().toISOString();

    const updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
        {
            accountId: Number(account.accountId),
            businessid: Number(businessId),
            availableBalance: { $gte: amt },
        },
        {
            $inc: {
                availableBalance: -amt,
                lifetimeRedeemed: amt,
            },
            $set: {
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true, ...(session ? { session } : {}) }
    ).lean();

    if (!updatedAccount) {
        return {
            success: false,
            message: "Insufficient cashback wallet balance (concurrent redemption conflict).",
        };
    }

    const cleanBalance = Math.max(0, roundMoney(updatedAccount.availableBalance));
    if (cleanBalance !== Number(updatedAccount.availableBalance)) {
        await CustomerWalletAccountModel.updateOne(
            { _id: updatedAccount._id },
            { $set: { availableBalance: cleanBalance } },
            session ? { session } : undefined
        ).catch(() => {});
        updatedAccount.availableBalance = cleanBalance;
    }

    const drainRes = await drainWalletBatchesFIFO({
        WalletLedgerModel,
        businessId,
        accountId: updatedAccount.accountId,
        customerphone: updatedAccount.customerphone,
        currency: updatedAccount.currency || "",
        amountToDrain: amt,
        session,
    });

    const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");
    const balanceAfter = roundMoney(updatedAccount.availableBalance);
    const balanceBefore = roundMoney(balanceAfter + amt);

    const ledgerCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId,
        businessId: updatedAccount.businessid,
        currency: updatedAccount.currency,
        source: updatedAccount,
    });

    const ledgerDoc = {
        ledgerId,
        accountId: updatedAccount.accountId,
        ownerid: updatedAccount.ownerid,
        businessid: updatedAccount.businessid,
        branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        ...ledgerCurrencyMeta,
        customerid: updatedAccount.customerid ?? null,
        customerphone: updatedAccount.customerphone,
        type: "redeem",
        amountDelta: -amt,
        balanceBefore,
        balanceAfter,
        remainingBatchAmount: 0,
        expiresAt: drainRes?.latestExpiresAt ?? null,
        orderId: orderId ? String(orderId) : "",
        orderno: orderno != null ? Number(orderno) : null,
        channel: String(channel || "").trim(),
        reason: reason || (orderno != null ? `Wallet redeemed on Order #${orderno}` : "Wallet redeemed at checkout"),
        performedByEmployeeId: employeeId != null ? Number(employeeId) : null,
        performedByEmployeeName: String(employeeName || "").trim(),
        createdAt: nowIso,
    };
    if (session) {
        await WalletLedgerModel.create([ledgerDoc], { session });
    } else {
        await WalletLedgerModel.create(ledgerDoc);
    }

    try {
        await syncOwnerCustomerWalletBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid,
            customerphone: updatedAccount.customerphone,
            availableBalance: updatedAccount.availableBalance,
            session,
        });
    } catch {
        // Non-fatal CRM cache sync
    }

    return {
        success: true,
        account: updatedAccount,
        ledgerId,
        amountApplied: amt,
    };
};

const linkWalletRedemptionToOrder = async (
    ownerDbConnection,
    ledgerId,
    { orderId = "", orderno = null, branchid = null } = {}
) => {
    if (!ownerDbConnection || !ledgerId) return null;
    const { WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    return WalletLedgerModel.findOneAndUpdate(
        { ledgerId: Number(ledgerId) },
        {
            $set: {
                ...(orderId ? { orderId: String(orderId) } : {}),
                ...(orderno != null ? { orderno: Number(orderno) } : {}),
                ...(branchid != null ? { branchid: Number(branchid) } : {}),
            },
        }
    );
};

/**
 * Releases reserved wallet funds on order-save rollback (`type: "release"`)
 * OR refunds spent wallet funds back to the customer on order/KOT cancellation (`type: "refund_credit"`).
 * Strictly caps refunds against existing `"refund_credit"` ledger entries for `orderId` to guarantee idempotency.
 */
const releaseWalletAtomic = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    branchId = null,
    currency = "",
    customerid = null,
    customerphone = "",
    orderId = "",
    orderno = null,
    amountToRelease = 0,
    channel = "",
    reason = "Order wallet release",
    employeeId = null,
    employeeName = "",
    isRefund = false,
}) => {
    const requestedAmt = roundMoney(amountToRelease);
    if (!ownerDbConnection || requestedAmt <= 0) {
        return { released: 0 };
    }

    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const bizNum = Number(businessId);
    const orderIdStr = orderId ? String(orderId) : "";
    const resolvedCurrency = await resolveBranchCurrencyCode(ownerDbConnection, branchId, currency);

    const effectiveRelease = requestedAmt;
    if (effectiveRelease <= 0) {
        return { released: 0 };
    }

    let phoneDigits = normalizePhoneDigits(customerphone);
    if (!phoneDigits && customerid != null && Number.isFinite(Number(customerid))) {
        const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
        const oc = await OwnerCustomerModel.findOne({ customerid: Number(customerid) }).select("phone").lean();
        if (oc?.phone) phoneDigits = normalizePhoneDigits(oc.phone);
    }

    const account = await getOrCreateWalletAccount({
        ownerDbConnection,
        ownerId,
        businessId: bizNum,
        customerid,
        customerphone: phoneDigits,
        currency: resolvedCurrency,
    });
    if (!account) return { released: 0 };

    const nowIso = new Date().toISOString();
    const decRedeemed = Math.min(Math.max(0, roundMoney(account.lifetimeRedeemed || 0)), effectiveRelease);

    const updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
        {
            accountId: account.accountId,
            businessid: bizNum,
        },
        {
            $inc: {
                availableBalance: effectiveRelease,
                ...(decRedeemed > 0 ? { lifetimeRedeemed: -decRedeemed } : {}),
            },
            $set: {
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true }
    ).lean();

    if (!updatedAccount) return { released: 0 };

    const balanceAfter = roundMoney(updatedAccount.availableBalance);
    const balanceBefore = roundMoney(Math.max(0, balanceAfter - effectiveRelease));
    const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");

    // Preserve the original drained batch expiry so expiring cashback cannot be laundered via order cancellation.
    let restoredExpiresAt = null;
    if (orderIdStr) {
        const origRedeem = await WalletLedgerModel.findOne({
            orderId: orderIdStr,
            type: "redeem",
        })
            .select("expiresAt")
            .lean();
        if (origRedeem?.expiresAt) {
            const origExpMs = new Date(origRedeem.expiresAt).getTime();
            restoredExpiresAt = Number.isFinite(origExpMs) && origExpMs > Date.now()
                ? new Date(origExpMs).toISOString()
                : computeCashbackExpiresAtIso(7, nowIso);
        }
    }

    const releaseCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId,
        businessId: updatedAccount.businessid,
        currency: resolvedCurrency || updatedAccount.currency,
        source: updatedAccount,
    });

    await WalletLedgerModel.create({
        ledgerId,
        accountId: updatedAccount.accountId,
        ownerid: updatedAccount.ownerid,
        businessid: updatedAccount.businessid,
        branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        ...releaseCurrencyMeta,
        customerid: updatedAccount.customerid ?? null,
        customerphone: updatedAccount.customerphone,
        type: isRefund ? "refund_credit" : "release",
        amountDelta: effectiveRelease,
        balanceBefore,
        balanceAfter,
        remainingBatchAmount: effectiveRelease,
        expiresAt: restoredExpiresAt,
        orderId: orderIdStr,
        orderno: orderno != null ? Number(orderno) : null,
        channel: String(channel || "").trim(),
        reason: String(reason || (isRefund ? "Order cancellation wallet refund" : "Order creation rollback")).trim(),
        performedByEmployeeId: employeeId != null ? Number(employeeId) : null,
        performedByEmployeeName: String(employeeName || "").trim(),
        createdAt: nowIso,
    });

    await syncOwnerCustomerWalletBalance({
        ownerDbConnection,
        customerid: updatedAccount.customerid,
        customerphone: updatedAccount.customerphone,
        availableBalance: updatedAccount.availableBalance,
    }).catch(() => {});

    return {
        released: effectiveRelease,
        availableBalance: updatedAccount.availableBalance,
        ledgerId,
    };
};

/**
 * Automatically credits promotional Cashback into `CustomerWalletAccount` when an order
 * is BOTH (`Completed` | `Delivered`) AND `Paid`.
 * Uses atomic `findOneAndUpdate({ "cashback.credited": { $ne: true } })` lock to prevent duplicates.
 * Eligible basis defaults to `cashOnlinePaid = max(0, totalprice - giftCardPaidAmount - walletPaidAmount)`.
 */
const creditCashbackIfEligible = async ({
    ownerDbConnection,
    adminDb,
    owner,
    order,
    customerDb = null,
}) => {
    if (!ownerDbConnection || !owner || !order?._id) {
        return { credited: false, reason: "invalid_context" };
    }

    const orderStatus = String(order.orderstatus || "").trim().toLowerCase();
    const paymentStatus = String(order.paymentstatus || "").trim().toLowerCase();
    if (!["completed", "complete", "delivered"].includes(orderStatus) || paymentStatus !== "paid") {
        return { credited: false, reason: "not_completed_and_paid" };
    }

    if (order.cashback?.credited) {
        return { credited: false, reason: "already_credited" };
    }

    if (adminDb) {
        const enabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "cashback");
        if (!enabled) {
            return { credited: false, reason: "module_disabled" };
        }
    }

    let resolvedPhone = normalizePhoneDigits(order.customerphone || order.phone || "");
    if (!resolvedPhone && order.customerid != null) {
        const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
        const oc = await OwnerCustomerModel.findOne({ customerid: Number(order.customerid) }).select("phone").lean();
        if (oc?.phone) resolvedPhone = normalizePhoneDigits(oc.phone);
    }

    if (!resolvedPhone && order.customerid == null) {
        return { credited: false, reason: "no_customer" };
    }

    const totalprice = roundMoney(Math.max(0, Number(order.totalprice || 0)));
    const giftCardPaid = roundMoney(Math.max(0, Number(order.giftCardPaidAmount || 0)));
    const walletPaid = roundMoney(Math.max(0, Number(order.walletPaidAmount || 0)));
    const cashOnlinePaid = roundMoney(Math.max(0, totalprice - giftCardPaid - walletPaid));

    if (cashOnlinePaid <= 0) {
        return { credited: false, reason: "no_cash_online_portion" };
    }

    const orderCurrency = await resolveBranchCurrencyCode(ownerDbConnection, order.branchid, order.currency);

    const account = await getOrCreateWalletAccount({
        ownerDbConnection,
        ownerId: owner.ownerid,
        businessId: order.businessid,
        customerid: order.customerid ?? null,
        customername: order.customername || "",
        customerphone: resolvedPhone,
        currency: orderCurrency,
    });
    if (!account) {
        return { credited: false, reason: "account_unavailable" };
    }

    const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSettingSchema);
    const BranchHoursModel = ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHoursSchema);
    const [miscSetting, branchHours] = await Promise.all([
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).select("timeZone").lean().catch(() => null),
        BranchHoursModel.findOne({ branchid: Number(order.branchid) }).select("timezone").lean().catch(() => null),
    ]);
    const timeZone = miscSetting?.timeZone || branchHours?.timezone || "UTC";

    const orderChannel = normalizeChannelName(order.createdBy || "pos");

    // Match rules and compute cashback strictly against real cash/online paid amount.
    const rule = await findMatchingCashbackRule({
        ownerDbConnection,
        ownerId: owner.ownerid,
        businessId: order.businessid,
        branchId: order.branchid,
        currency: orderCurrency,
        orderAmount: cashOnlinePaid,
        qualifyingOrdersCount: account.qualifyingOrdersCount || 0,
        customerphone: account.customerphone,
        nowDate: new Date(),
        timeZone,
    });

    if (!rule) {
        return { credited: false, reason: "no_matching_rule" };
    }

    const cashbackAmt = computeCashbackAmountForRule(rule, cashOnlinePaid);
    if (cashbackAmt <= 0) {
        return { credited: false, reason: "zero_cashback" };
    }

    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
    const nowIso = new Date().toISOString();
    const cashbackSnapshot = {
        credited: true,
        amount: cashbackAmt,
        ruleId: rule.ruleId,
        ruleTitle: rule.title || "",
        creditedAt: nowIso,
        clawbackAmount: 0,
    };

    const lockedOrder = await OrderModel.findOneAndUpdate(
        {
            _id: order._id,
            "cashback.credited": { $ne: true },
        },
        {
            $set: { cashback: cashbackSnapshot },
        },
        { new: true }
    );

    if (!lockedOrder) {
        return { credited: false, reason: "already_credited_concurrent" };
    }

    try {
        const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);

        const updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
            {
                accountId: account.accountId,
                businessid: Number(order.businessid),
            },
            {
                $inc: {
                    availableBalance: cashbackAmt,
                    lifetimeCashbackEarned: cashbackAmt,
                    qualifyingOrdersCount: 1,
                },
                $set: {
                    lastActivityAt: nowIso,
                    updatedAt: nowIso,
                    ...(order.customerid && !account.customerid ? { customerid: Number(order.customerid) } : {}),
                    ...(order.customername && !account.customername ? { customername: order.customername } : {}),
                },
            },
            { new: true }
        ).lean();

        const balanceAfter = roundMoney(updatedAccount.availableBalance);
        const balanceBefore = roundMoney(Math.max(0, balanceAfter - cashbackAmt));
        const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");

        const earnCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: order.branchid,
            businessId: updatedAccount.businessid,
            currency: orderCurrency || updatedAccount.currency,
            source: updatedAccount,
        });

        await WalletLedgerModel.create({
            ledgerId,
            accountId: updatedAccount.accountId,
            ownerid: updatedAccount.ownerid,
            businessid: updatedAccount.businessid,
            branchid: order.branchid != null ? Number(order.branchid) : null,
            ...earnCurrencyMeta,
            customerid: updatedAccount.customerid ?? null,
            customerphone: updatedAccount.customerphone,
            type: "cashback_earn",
            amountDelta: cashbackAmt,
            balanceBefore,
            balanceAfter,
            remainingBatchAmount: cashbackAmt,
            expiresAt: computeCashbackExpiresAtIso(rule.cashbackExpiryDays, nowIso),
            ruleId: rule.ruleId,
            ruleTitle: rule.title || "",
            orderId: String(order._id),
            orderno: order.orderno ?? null,
            channel: orderChannel,
            reason: `Cashback earned (${rule.title || "Rule"}) on Order #${order.orderno || ""}`,
            createdAt: nowIso,
        });

        await syncOwnerCustomerWalletBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid,
            customerphone: updatedAccount.customerphone,
            availableBalance: updatedAccount.availableBalance,
        }).catch(() => {});

        if (typeof order.set === "function") {
            order.set("cashback", cashbackSnapshot);
        } else {
            order.cashback = cashbackSnapshot;
        }

        // Sync CustomerOrder cashback snapshot best-effort
        try {
            let custConn = customerDb || getCustomerDBConnection();
            if (!custConn && process.env.MONGODB_CUSTOMER_URI) {
                await connectCustomerDB();
                custConn = getCustomerDBConnection();
            }
            if (custConn && order.fiscalyearid != null) {
                const CustomerOrderModel = custConn.models.CustomerOrder || custConn.model("CustomerOrder", CustomerOrderSchema);
                await CustomerOrderModel.updateOne(
                    {
                        orderno: Number(order.orderno),
                        branchid: Number(order.branchid),
                        fiscalyearid: Number(order.fiscalyearid),
                    },
                    { $set: { cashback: cashbackSnapshot } }
                );
            }
        } catch (syncErr) {
            console.warn("[CashbackEarn] CustomerOrder sync warning:", syncErr?.message || syncErr);
        }

        // Fire-and-forget Email + FCM push notification for Cashback Earned
        try {
            const { sendCashbackEventEmail, formatMoneyLabel } = require("./cashbackEmailService");
            const { notifyCustomerOnCashbackWalletEvent } = require("./fcmNotificationService");
            const BusinessSchema = require("../models/Owner/Main/business-model");
            const BusinessModel = ownerDbConnection.models.Business || ownerDbConnection.model("Business", BusinessSchema);
            const biz = await BusinessModel.findOne({ businessid: Number(order.businessid) })
                .select("businessname")
                .lean()
                .catch(() => null);
            const businessName = biz?.businessname || order.businessname || "Restaurant";
            const currencySymbol = order.currencysymbol || "$";
            const decimal = order.decimal ?? 2;
            const expiryIso = computeCashbackExpiresAtIso(rule.cashbackExpiryDays, nowIso);
            const expiryLabel = expiryIso ? String(expiryIso).slice(0, 10) : "";

            let targetEmail = String(order.customeremail || order.email || "").trim();
            if ((!targetEmail || !targetEmail.includes("@")) && updatedAccount.customerid != null) {
                const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
                const oc = await OwnerCustomerModel.findOne({ customerid: Number(updatedAccount.customerid) })
                    .select("email")
                    .lean()
                    .catch(() => null);
                if (oc?.email && String(oc.email).includes("@")) targetEmail = String(oc.email).trim();
            }

            await Promise.allSettled([
                notifyCustomerOnCashbackWalletEvent({
                    account: updatedAccount,
                    eventType: "cashback_earned",
                    amountLabel: formatMoneyLabel(cashbackAmt, currencySymbol, decimal),
                    balanceLabel: formatMoneyLabel(updatedAccount.availableBalance, currencySymbol, decimal),
                    orderno: order.orderno ?? null,
                    businessName,
                    expiryLabel,
                    owner,
                    ownerDbConnection,
                    customerDb,
                }),
                targetEmail
                    ? sendCashbackEventEmail({
                        to: targetEmail,
                        customerName: updatedAccount.customername || order.customername || "Guest",
                        businessName,
                        amount: cashbackAmt,
                        availableBalance: updatedAccount.availableBalance,
                        currencySymbol,
                        decimal,
                        expiryLabel,
                        orderno: order.orderno ?? null,
                        ruleTitle: rule.title || "",
                        eventType: "cashback_earned",
                    })
                    : Promise.resolve(),
            ]);
        } catch {
            // Non-blocking notification failure
        }

        return {
            credited: true,
            amount: cashbackAmt,
            ruleId: rule.ruleId,
            ruleTitle: rule.title || "",
            availableBalance: updatedAccount.availableBalance,
        };
    } catch (err) {
        await OrderModel.updateOne(
            { _id: order._id },
            { $set: { "cashback.credited": false, "cashback.amount": 0, "cashback.creditedAt": "" } }
        ).catch(() => {});
        throw err;
    }
};

/**
 * Claws back previously earned cashback proportionally (partial KOT/item cancel) or completely (full cancel),
 * clamped safely by remaining available wallet balance.
 */
const clawbackCashbackOnOrderCancel = async ({
    ownerDbConnection,
    order,
    reason = "Order cancelled",
    isPartialRefund = false,
    cancelRatio = 1,
    employeeId = null,
    employeeName = "",
    additionalRecoveredFromRefund = 0,
}) => {
    if (!ownerDbConnection || !order?._id) {
        return { clawedBack: 0, targetClawback: 0, unrecoveredShortfall: 0 };
    }

    const totalEarned = roundMoney(Math.max(0, Number(order.cashback?.amount || 0)));
    const alreadyClawedBack = roundMoney(Math.max(0, Number(order.cashback?.clawbackAmount || 0)));
    const remainingReversible = roundMoney(Math.max(0, totalEarned - alreadyClawedBack));

    if (!order.cashback?.credited || remainingReversible <= 0) {
        return { clawedBack: 0, targetClawback: 0, unrecoveredShortfall: 0 };
    }

    const clampedRatio = Math.min(1, Math.max(0, Number(cancelRatio || 0)));
    const targetClawback = isPartialRefund
        ? roundMoney(Math.min(remainingReversible, Math.max(0, totalEarned * clampedRatio)))
        : remainingReversible;

    if (targetClawback <= 0) {
        return { clawedBack: 0, targetClawback: 0, unrecoveredShortfall: 0 };
    }

    const orderCurrency = await resolveBranchCurrencyCode(ownerDbConnection, order.branchid, order.currency);

    const account = await getOrCreateWalletAccount({
        ownerDbConnection,
        ownerId: order.ownerid,
        businessId: order.businessid,
        customerid: order.customerid ?? null,
        customerphone: order.customerphone || order.phone || "",
        currency: orderCurrency,
    });
    if (!account) {
        return {
            clawedBack: 0,
            targetClawback,
            unrecoveredShortfall: targetClawback,
        };
    }

    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
    const nowIso = new Date().toISOString();
    const actualClawback = roundMoney(Math.min(Math.max(0, Number(account.availableBalance || 0)), targetClawback));

    let updatedAccount = account;
    if (actualClawback > 0) {
        const decEarned = Math.min(Math.max(0, roundMoney(account.lifetimeCashbackEarned || 0)), actualClawback);
        updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
            {
                accountId: account.accountId,
                businessid: Number(order.businessid),
                availableBalance: { $gte: actualClawback },
            },
            {
                $inc: {
                    availableBalance: -actualClawback,
                    ...(decEarned > 0 ? { lifetimeCashbackEarned: -decEarned } : {}),
                },
                $set: {
                    lastActivityAt: nowIso,
                    updatedAt: nowIso,
                },
            },
            { new: true }
        ).lean();

        if (!updatedAccount) {
            return {
                clawedBack: 0,
                targetClawback,
                unrecoveredShortfall: targetClawback,
            };
        }

        await drainWalletBatchesFIFO({
            WalletLedgerModel,
            businessId: order.businessid,
            accountId: updatedAccount.accountId,
            customerphone: updatedAccount.customerphone,
            currency: orderCurrency || updatedAccount.currency || "",
            amountToDrain: actualClawback,
        });

        const balanceAfter = roundMoney(updatedAccount.availableBalance);
        const balanceBefore = roundMoney(balanceAfter + actualClawback);
        const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");

        const clawbackCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
            branchId: order.branchid,
            businessId: updatedAccount.businessid,
            currency: orderCurrency || updatedAccount.currency,
            source: updatedAccount,
        });

        await WalletLedgerModel.create({
            ledgerId,
            accountId: updatedAccount.accountId,
            ownerid: updatedAccount.ownerid,
            businessid: updatedAccount.businessid,
            branchid: order.branchid ?? null,
            ...clawbackCurrencyMeta,
            customerid: updatedAccount.customerid ?? null,
            customerphone: updatedAccount.customerphone,
            type: "clawback",
            amountDelta: -actualClawback,
            balanceBefore,
            balanceAfter,
            remainingBatchAmount: 0,
            expiresAt: null,
            ruleId: order.cashback?.ruleId ?? null,
            ruleTitle: order.cashback?.ruleTitle || "",
            orderId: String(order._id),
            orderno: order.orderno ?? null,
            channel: normalizeChannelName(order.createdBy || ""),
            reason: reason || `Cashback clawback on Order #${order.orderno || ""}`,
            performedByEmployeeId: employeeId != null ? Number(employeeId) : null,
            performedByEmployeeName: String(employeeName || "").trim(),
            createdAt: nowIso,
        });

        await syncOwnerCustomerWalletBalance({
            ownerDbConnection,
            customerid: updatedAccount.customerid,
            customerphone: updatedAccount.customerphone,
            availableBalance: updatedAccount.availableBalance,
        }).catch(() => {});
    }

    const extraRecovered = roundMoney(Math.min(Math.max(0, targetClawback - actualClawback), Math.max(0, Number(additionalRecoveredFromRefund || 0))));
    const nextClawbackTotal = roundMoney(alreadyClawedBack + actualClawback + extraRecovered);
    await OrderModel.updateOne(
        { _id: order._id },
        { $set: { "cashback.clawbackAmount": nextClawbackTotal } }
    );
    if (order.cashback) {
        order.cashback.clawbackAmount = nextClawbackTotal;
    }

    try {
        let customerDbConnection = getCustomerDBConnection();
        if (!customerDbConnection && process.env.MONGODB_CUSTOMER_URI) {
            await connectCustomerDB();
            customerDbConnection = getCustomerDBConnection();
        }
        if (customerDbConnection && order.fiscalyearid != null) {
            const CustomerOrderModel = customerDbConnection.models.CustomerOrder || customerDbConnection.model("CustomerOrder", CustomerOrderSchema);
            await CustomerOrderModel.updateOne(
                {
                    orderno: Number(order.orderno),
                    branchid: Number(order.branchid),
                    fiscalyearid: Number(order.fiscalyearid),
                },
                { $set: { "cashback.clawbackAmount": nextClawbackTotal } }
            );
        }
    } catch {
        // non-blocking sync
    }

    return {
        clawedBack: actualClawback,
        targetClawback,
        unrecoveredShortfall: roundMoney(Math.max(0, targetClawback - actualClawback - extraRecovered)),
        totalClawbackAmount: nextClawbackTotal,
        availableBalance: updatedAccount?.availableBalance || 0,
    };
};

/**
 * Credits a paid Cash, Online Gateway, or Table Reservation Deposit refund amount
 * directly into the customer's Cashback Wallet as non-expiring spendable funds
 * (`type: "order_refund"` or `"deposit_refund"`, `expiresAt: null`).
 * Does NOT decrement `lifetimeRedeemed` and does NOT inflate `lifetimeCashbackEarned`.
 * Returns `{ credited: false, reason: "no_customer_phone" }` if no customer phone/ID resolves.
 */
const creditRefundAmountToWalletAtomic = async ({
    ownerDbConnection,
    ownerId,
    businessId,
    branchId = null,
    currency = "",
    customerid = null,
    customername = "",
    customerphone = "",
    amountToCredit = 0,
    type = "order_refund",
    orderId = "",
    orderno = null,
    reservationId = "",
    reservationno = null,
    channel = "",
    reason = "",
    employeeId = null,
    employeeName = "",
}) => {
    const requestedAmt = roundMoney(amountToCredit);
    if (!ownerDbConnection || requestedAmt <= 0) {
        return { credited: false, amountCredited: 0, reason: "invalid_amount" };
    }

    const ledgerType = type === "deposit_refund" ? "deposit_refund" : "order_refund";
    const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const bizNum = Number(businessId);
    const resolvedCurrency = await resolveBranchCurrencyCode(ownerDbConnection, branchId, currency);

    let phoneDigits = normalizePhoneDigits(customerphone);
    if (!phoneDigits && customerid != null && Number.isFinite(Number(customerid))) {
        const OwnerCustomerModel = getOwnerCustomerModel(ownerDbConnection);
        const oc = await OwnerCustomerModel.findOne({ customerid: Number(customerid) })
            .select("phone customerfirstname customerlastname")
            .lean()
            .catch(() => null);
        if (oc?.phone) phoneDigits = normalizePhoneDigits(oc.phone);
        if (!customername && oc) {
            customername = `${oc.customerfirstname || ""} ${oc.customerlastname || ""}`.trim();
        }
    }

    if (!phoneDigits) {
        return { credited: false, amountCredited: 0, reason: "no_customer_phone" };
    }

    const account = await getOrCreateWalletAccount({
        ownerDbConnection,
        ownerId,
        businessId: bizNum,
        customerid,
        customername,
        customerphone: phoneDigits,
        currency: resolvedCurrency,
    });
    if (!account) {
        return { credited: false, amountCredited: 0, reason: "no_customer_phone" };
    }

    const nowIso = new Date().toISOString();
    const updatedAccount = await CustomerWalletAccountModel.findOneAndUpdate(
        {
            accountId: account.accountId,
            businessid: bizNum,
        },
        {
            $inc: {
                availableBalance: requestedAmt,
            },
            $set: {
                lastActivityAt: nowIso,
                updatedAt: nowIso,
            },
        },
        { new: true }
    ).lean();

    if (!updatedAccount) {
        return { credited: false, amountCredited: 0, reason: "wallet_update_failed" };
    }

    const balanceAfter = roundMoney(updatedAccount.availableBalance);
    const balanceBefore = roundMoney(Math.max(0, balanceAfter - requestedAmt));
    const ledgerId = await getNextCashbackSequence(WalletLedgerModel, "ledgerId");

    const creditCurrencyMeta = await resolveTenantCurrencyMeta(ownerDbConnection, {
        branchId,
        businessId: updatedAccount.businessid,
        currency: resolvedCurrency || updatedAccount.currency,
        source: updatedAccount,
    });

    await WalletLedgerModel.create({
        ledgerId,
        accountId: updatedAccount.accountId,
        ownerid: updatedAccount.ownerid,
        businessid: updatedAccount.businessid,
        branchid: branchId != null && Number.isFinite(Number(branchId)) ? Number(branchId) : null,
        ...creditCurrencyMeta,
        customerid: updatedAccount.customerid ?? null,
        customerphone: updatedAccount.customerphone,
        type: ledgerType,
        amountDelta: requestedAmt,
        balanceBefore,
        balanceAfter,
        remainingBatchAmount: requestedAmt,
        expiresAt: null,
        orderId: orderId ? String(orderId) : "",
        orderno: orderno != null ? Number(orderno) : null,
        reservationId: reservationId ? String(reservationId) : "",
        reservationno: reservationno != null ? Number(reservationno) : null,
        channel: String(channel || "").trim(),
        reason: String(
            reason ||
            (ledgerType === "deposit_refund"
                ? (reservationno != null ? `Reservation #${reservationno} deposit refund to Wallet` : "Reservation deposit refund to Wallet")
                : (orderno != null ? `Order #${orderno} refund to Wallet` : "Order refund to Wallet"))
        ).trim(),
        performedByEmployeeId: employeeId != null ? Number(employeeId) : null,
        performedByEmployeeName: String(employeeName || "").trim(),
        createdAt: nowIso,
    });

    await syncOwnerCustomerWalletBalance({
        ownerDbConnection,
        customerid: updatedAccount.customerid,
        customerphone: updatedAccount.customerphone,
        availableBalance: updatedAccount.availableBalance,
    }).catch(() => {});

    return {
        credited: true,
        amountCredited: requestedAmt,
        accountId: updatedAccount.accountId,
        balanceAfter,
        ledgerId,
        currency: updatedAccount.currency || resolvedCurrency || "",
    };
};

/**
 * Reverse Refund & Clawback orchestrator for order/KOT/item cancellation & refunds:
 * 1. Refunds `walletPaidAmount` FIRST back to `CustomerWalletAccount` (`"refund_credit"`)
 * 2. Refunds `giftCardPaidAmount` / `giftCardPayments` NEXT back to `GiftCard` (`"refund_credit"`)
 * 3. Claws back any credited cashback when eligible (deducting shortfall from remaining refund).
 * 4. Transfers remaining Cash / Online refund directly into Customer Wallet (`"order_refund"`, never expires)
 *    when a customer phone resolves; falls back to `cashOrGatewayRefund` if anonymous walk-in.
 */
const reverseTendersAndClawbackOnCancel = async ({
    ownerDbConnection,
    order,
    refundAmount = 0,
    reason = "Order cancelled",
    isPartialRefund = false,
    cancelRatio = 1,
    employeeId = null,
    employeeName = "",
    transferRemainingToWallet = true,
}) => {
    const targetDecimals = Number.isFinite(Number(order?.decimal)) ? Number(order.decimal) : 2;
    const targetRefund = roundMoney(Math.max(0, Number(refundAmount || 0)), targetDecimals);
    if (!ownerDbConnection || !order?._id) {
        return {
            walletRefunded: 0,
            giftCardRefunded: 0,
            cashOrGatewayRefundedToWallet: 0,
            cashOrGatewayRefund: targetRefund,
            cashbackClawedBack: 0,
        };
    }

    const orderIdStr = String(order._id);
    const { WalletLedgerModel } = getCashbackModels(ownerDbConnection);
    const walletPaidOriginal = roundMoney(Math.max(0, Number(order.walletPaidAmount || 0)), targetDecimals);
    const giftCardPayments = Array.isArray(order.giftCardPayments) && order.giftCardPayments.length > 0
        ? order.giftCardPayments
        : [];
    const giftCardPaidOriginal = roundMoney(Math.max(0, Number(order.giftCardPaidAmount || 0)), targetDecimals);
    const isPaidOrder = String(order.paymentstatus || "").trim().toLowerCase() === "paid"
        || String(order.paymentstatus || "").trim().toLowerCase() === "refunded";

    // On UnPaid orders canceled cleanly (all KOTs cancelled), still restore any pre-applied tenders in full!
    const effectiveRefundCap = !isPaidOrder ? roundMoney(walletPaidOriginal + giftCardPaidOriginal, targetDecimals) : targetRefund;

    let remainingToRefund = effectiveRefundCap;
    let walletRefunded = 0;
    let giftCardRefunded = 0;

    // Step 1: Refund Cashback Wallet FIRST
    if (walletPaidOriginal > 0 && remainingToRefund > 0) {
        const priorWalletCredits = await WalletLedgerModel.find({
            orderId: orderIdStr,
            type: "refund_credit",
        })
            .select("amountDelta")
            .lean();
        const alreadyWalletRefunded = roundMoney(
            priorWalletCredits.reduce((s, row) => s + Math.max(0, Number(row.amountDelta || 0)), 0)
        );
        const remainingWalletCapacity = roundMoney(Math.max(0, walletPaidOriginal - alreadyWalletRefunded));
        const walletTarget = roundMoney(Math.min(remainingWalletCapacity, remainingToRefund));

        if (walletTarget > 0) {
            const walRes = await releaseWalletAtomic({
                ownerDbConnection,
                ownerId: order.ownerid,
                businessId: order.businessid,
                branchId: order.branchid,
                currency: order.currency || "",
                customerid: order.customerid ?? null,
                customerphone: order.customerphone || order.phone || "",
                orderId: orderIdStr,
                orderno: order.orderno,
                amountToRelease: walletTarget,
                channel: order.createdBy || "",
                reason: reason || "Order refund to wallet",
                employeeId,
                employeeName,
                isRefund: true,
            });
            walletRefunded = roundMoney(walRes.released || 0);
            remainingToRefund = roundMoney(Math.max(0, remainingToRefund - walletRefunded));
        }
    }

    // Step 2: Refund Gift Card NEXT
    if (giftCardPaidOriginal > 0 && remainingToRefund > 0 && giftCardPayments.length > 0) {
        const gcRes = await releaseGiftCardAtomic({
            ownerDbConnection,
            giftCardPayments,
            orderId: orderIdStr,
            orderno: order.orderno,
            branchId: order.branchid,
            channel: order.createdBy || "",
            employeeId,
            employeeName,
            reason: reason || "Order refund to gift card",
            isRefund: true,
            maxRefundAmount: remainingToRefund,
            decimalPlaces: targetDecimals,
        });
        giftCardRefunded = roundMoney(gcRes.releasedTotal || 0, targetDecimals);
        remainingToRefund = roundMoney(Math.max(0, remainingToRefund - giftCardRefunded), targetDecimals);
    }

    // Step 3: Cashback clawback (if credited), deducting any already-spent shortfall from remaining Cash/Gateway refund
    let cashbackClawedBack = 0;
    let cashOrGatewayRefund = isPaidOrder ? roundMoney(Math.max(0, remainingToRefund)) : 0;
    if (order.cashback?.credited) {
        const cbRes = await clawbackCashbackOnOrderCancel({
            ownerDbConnection,
            order,
            reason,
            isPartialRefund,
            cancelRatio,
            employeeId,
            employeeName,
        });
        cashbackClawedBack = roundMoney(cbRes.clawedBack || 0);

        const shortfall = roundMoney(Math.max(0, Number(cbRes.unrecoveredShortfall || 0)));
        if (shortfall > 0 && cashOrGatewayRefund > 0) {
            const shortfallDeducted = roundMoney(Math.min(cashOrGatewayRefund, shortfall));
            cashOrGatewayRefund = roundMoney(Math.max(0, cashOrGatewayRefund - shortfallDeducted));
            if (shortfallDeducted > 0) {
                const updatedTotalClawback = roundMoney(Number(order.cashback?.clawbackAmount || 0) + shortfallDeducted);
                const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", OrderSchema);
                await OrderModel.updateOne(
                    { _id: order._id },
                    { $set: { "cashback.clawbackAmount": updatedTotalClawback } }
                ).catch(() => {});
                if (order.cashback) {
                    order.cashback.clawbackAmount = updatedTotalClawback;
                }
                try {
                    let custConn = getCustomerDBConnection();
                    if (!custConn && process.env.MONGODB_CUSTOMER_URI) {
                        await connectCustomerDB();
                        custConn = getCustomerDBConnection();
                    }
                    if (custConn && order.fiscalyearid != null) {
                        const CustomerOrderModel = custConn.models.CustomerOrder || custConn.model("CustomerOrder", CustomerOrderSchema);
                        await CustomerOrderModel.updateOne(
                            {
                                orderno: Number(order.orderno),
                                branchid: Number(order.branchid),
                                fiscalyearid: Number(order.fiscalyearid),
                            },
                            { $set: { "cashback.clawbackAmount": updatedTotalClawback } }
                        ).catch(() => {});
                    }
                } catch {
                    // non-blocking sync
                }
            }
        }
    }

    // Step 4: Transfer net Cash / Online Gateway refund into Customer Wallet (if customer phone resolves)
    let cashOrGatewayRefundedToWallet = 0;
    if (transferRemainingToWallet && cashOrGatewayRefund > 0) {
        const walletTransferRes = await creditRefundAmountToWalletAtomic({
            ownerDbConnection,
            ownerId: order.ownerid,
            businessId: order.businessid,
            branchId: order.branchid,
            currency: order.currency || "",
            customerid: order.customerid ?? null,
            customername: order.customername || "",
            customerphone: order.customerphone || order.phone || "",
            amountToCredit: cashOrGatewayRefund,
            type: "order_refund",
            orderId: String(order._id),
            orderno: order.orderno,
            channel: order.createdBy || "",
            reason: order.orderno != null
                ? `${reason} (Order #${order.orderno} refund to Wallet)`
                : reason,
            employeeId,
            employeeName,
        });
        if (walletTransferRes?.credited && walletTransferRes.amountCredited > 0) {
            cashOrGatewayRefundedToWallet = roundMoney(walletTransferRes.amountCredited);
            cashOrGatewayRefund = roundMoney(Math.max(0, cashOrGatewayRefund - cashOrGatewayRefundedToWallet));
        }
    }

    return {
        walletRefunded,
        giftCardRefunded,
        cashOrGatewayRefundedToWallet,
        cashOrGatewayRefund,
        cashbackClawedBack,
    };
};

module.exports = {
    parseRequestedWalletAmount,
    validateCashbackWalletRedemption,
    redeemWalletAtomic,
    linkWalletRedemptionToOrder,
    releaseWalletAtomic,
    creditRefundAmountToWalletAtomic,
    creditCashbackIfEligible,
    reverseTendersAndClawbackOnCancel,
};
