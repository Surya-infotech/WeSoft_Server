"use strict";

const EmployeePermission = require("../models/Owner/HRMS/employeepermission-model");

const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));

/**
 * Derive normalized Phase 6 RBAC permission flags from either the OwnerWeb
 * matrix structure (`timesheets`, `shiftRoster`, `payroll`, `staffPerformanceReport`)
 * or direct boolean flags (`view_timesheets`, `edit_timesheets`, etc.).
 */
const resolveGranularPermissionFlags = (rawPermissions = {}) => {
    const perms = rawPermissions && typeof rawPermissions === "object" ? rawPermissions : {};
    const empPerm = perms.employee && typeof perms.employee === "object" ? perms.employee : null;

    const view_timesheets = hasOwn(perms, "timesheets")
        ? Boolean(perms.timesheets?.view)
        : hasOwn(perms, "view_timesheets")
            ? Boolean(perms.view_timesheets)
            : Boolean(empPerm?.view);

    const edit_timesheets = hasOwn(perms, "timesheets")
        ? Boolean(perms.timesheets?.edit)
        : hasOwn(perms, "edit_timesheets")
            ? Boolean(perms.edit_timesheets)
            : Boolean(empPerm?.edit);

    const view_shift_roster = hasOwn(perms, "shiftRoster")
        ? Boolean(perms.shiftRoster?.view || perms.shiftRoster?.add || perms.shiftRoster?.edit || perms.shiftRoster?.delete)
        : hasOwn(perms, "manage_shift_roster")
            ? Boolean(perms.manage_shift_roster)
            : Boolean(empPerm?.view || empPerm?.add || empPerm?.edit);

    const manage_shift_roster = hasOwn(perms, "shiftRoster")
        ? Boolean(perms.shiftRoster?.add || perms.shiftRoster?.edit || perms.shiftRoster?.delete)
        : hasOwn(perms, "manage_shift_roster")
            ? Boolean(perms.manage_shift_roster)
            : Boolean(empPerm?.add || empPerm?.edit);

    const view_staff_performance = hasOwn(perms, "staffPerformanceReport")
        ? Boolean(perms.staffPerformanceReport?.view)
        : Boolean(perms.view_staff_performance);

    const view_payroll = hasOwn(perms, "payroll")
        ? Boolean(perms.payroll?.view || perms.payroll?.add || perms.payroll?.edit)
        : hasOwn(perms, "run_payroll")
            ? Boolean(perms.run_payroll)
            : Boolean(empPerm?.view && empPerm?.edit);

    const run_payroll = hasOwn(perms, "payroll")
        ? Boolean(perms.payroll?.add || perms.payroll?.edit)
        : hasOwn(perms, "run_payroll")
            ? Boolean(perms.run_payroll)
            : Boolean(empPerm?.add && empPerm?.edit);

    const view_employee = Boolean(empPerm?.view);
    const add_employee = Boolean(empPerm?.add);
    const manage_employee = Boolean(empPerm?.edit);
    const delete_employee = Boolean(empPerm?.delete);

    const view_rewards = hasOwn(perms, "rewards")
        ? Boolean(perms.rewards?.view)
        : Boolean(perms.view_rewards);

    const add_rewards = hasOwn(perms, "rewards")
        ? Boolean(perms.rewards?.add)
        : Boolean(perms.add_rewards);

    const edit_rewards = hasOwn(perms, "rewards")
        ? Boolean(perms.rewards?.edit)
        : Boolean(perms.edit_rewards);

    const view_loyalty_report = hasOwn(perms, "loyaltyReport")
        ? Boolean(perms.loyaltyReport?.view)
        : Boolean(perms.view_loyalty_report);

    const view_gift_cards = hasOwn(perms, "giftCards")
        ? Boolean(perms.giftCards?.view)
        : Boolean(perms.view_gift_cards);

    const add_gift_cards = hasOwn(perms, "giftCards")
        ? Boolean(perms.giftCards?.add)
        : Boolean(perms.add_gift_cards);

    const edit_gift_cards = hasOwn(perms, "giftCards")
        ? Boolean(perms.giftCards?.edit)
        : Boolean(perms.edit_gift_cards);

    const view_cashback = hasOwn(perms, "cashback")
        ? Boolean(perms.cashback?.view)
        : Boolean(perms.view_cashback);

    const add_cashback = hasOwn(perms, "cashback")
        ? Boolean(perms.cashback?.add)
        : Boolean(perms.add_cashback);

    const edit_cashback = hasOwn(perms, "cashback")
        ? Boolean(perms.cashback?.edit)
        : Boolean(perms.edit_cashback);

    const view_gift_card_liability_report = hasOwn(perms, "giftCardLiabilityReport")
        ? Boolean(perms.giftCardLiabilityReport?.view)
        : (hasOwn(perms, "giftCardCashbackReport")
            ? Boolean(perms.giftCardCashbackReport?.view)
            : Boolean(perms.view_gift_card_liability_report ?? perms.view_gift_card_cashback_report));

    const view_cashback_wallet_report = hasOwn(perms, "cashbackWalletReport")
        ? Boolean(perms.cashbackWalletReport?.view)
        : (hasOwn(perms, "giftCardCashbackReport")
            ? Boolean(perms.giftCardCashbackReport?.view)
            : Boolean(perms.view_cashback_wallet_report ?? perms.view_gift_card_cashback_report));

    const view_gift_card_cashback_report = Boolean(
        view_gift_card_liability_report ||
        view_cashback_wallet_report ||
        (hasOwn(perms, "giftCardCashbackReport") ? perms.giftCardCashbackReport?.view : perms.view_gift_card_cashback_report)
    );

    const inventory_stock_count = hasOwn(perms, "inventoryStockCount")
        ? Boolean(perms.inventoryStockCount?.view || perms.inventoryStockCount?.add || perms.inventoryStockCount?.edit)
        : hasOwn(perms, "inventory_stock_count")
            ? Boolean(perms.inventory_stock_count)
            : Boolean(perms.inventoryAdjustments?.add || perms.inventoryAdjustments?.view);

    const approve_stock_count = hasOwn(perms, "inventoryStockCount")
        ? Boolean(perms.inventoryStockCount?.edit)
        : hasOwn(perms, "approve_stock_count")
            ? Boolean(perms.approve_stock_count)
            : Boolean(perms.inventoryAdjustments?.edit || (perms.inventoryAdjustments?.add && perms.inventoryAdjustments?.delete));

    const view_expected_stock_in_count = hasOwn(perms, "inventoryStockCount")
        ? Boolean(perms.inventoryStockCount?.export)
        : hasOwn(perms, "view_expected_stock_in_count")
            ? Boolean(perms.view_expected_stock_in_count)
            : Boolean(perms.inventoryAdjustments?.edit);

    const view_ai_copilot = hasOwn(perms, "aiCopilot")
        ? Boolean(perms.aiCopilot?.view)
        : Boolean(perms.view_ai_copilot);

    const use_ai_copilot = hasOwn(perms, "aiCopilot")
        ? Boolean(perms.aiCopilot?.add || perms.aiCopilot?.view)
        : Boolean(perms.use_ai_copilot ?? perms.view_ai_copilot);

    const view_ai_insights = hasOwn(perms, "aiInsights")
        ? Boolean(perms.aiInsights?.view)
        : Boolean(perms.view_ai_insights);

    const manage_ai_insights = hasOwn(perms, "aiInsights")
        ? Boolean(perms.aiInsights?.add || perms.aiInsights?.edit)
        : Boolean(perms.manage_ai_insights);

    return {
        view_timesheets,
        edit_timesheets,
        view_shift_roster,
        manage_shift_roster,
        view_staff_performance,
        view_payroll,
        run_payroll,
        view_employee,
        add_employee,
        manage_employee,
        delete_employee,
        view_rewards,
        add_rewards,
        edit_rewards,
        view_loyalty_report,
        view_gift_cards,
        add_gift_cards,
        edit_gift_cards,
        view_cashback,
        add_cashback,
        edit_cashback,
        view_gift_card_liability_report,
        view_cashback_wallet_report,
        view_gift_card_cashback_report,
        inventory_stock_count,
        approve_stock_count,
        view_expected_stock_in_count,
        view_ai_copilot,
        use_ai_copilot,
        view_ai_insights,
        manage_ai_insights,
    };
};

/**
 * Attach explicit top-level Phase 6 granular permission booleans onto a permissions map
 * while preserving the full OwnerWeb page-action matrix structure.
 */
const normalizePermissionsWithGranularFlags = (rawPermissions = {}) => {
    const base = rawPermissions && typeof rawPermissions === "object" ? { ...rawPermissions } : {};
    const flags = resolveGranularPermissionFlags(base);
    return {
        ...base,
        view_timesheets: flags.view_timesheets,
        edit_timesheets: flags.edit_timesheets,
        manage_shift_roster: flags.manage_shift_roster,
        view_staff_performance: flags.view_staff_performance,
        run_payroll: flags.run_payroll,
        view_rewards: flags.view_rewards,
        add_rewards: flags.add_rewards,
        edit_rewards: flags.edit_rewards,
        view_loyalty_report: flags.view_loyalty_report,
        view_gift_cards: flags.view_gift_cards,
        add_gift_cards: flags.add_gift_cards,
        edit_gift_cards: flags.edit_gift_cards,
        view_cashback: flags.view_cashback,
        add_cashback: flags.add_cashback,
        edit_cashback: flags.edit_cashback,
        view_gift_card_liability_report: flags.view_gift_card_liability_report,
        view_cashback_wallet_report: flags.view_cashback_wallet_report,
        view_gift_card_cashback_report: flags.view_gift_card_cashback_report,
        inventory_stock_count: flags.inventory_stock_count,
        approve_stock_count: flags.approve_stock_count,
        view_expected_stock_in_count: flags.view_expected_stock_in_count,
        view_ai_copilot: flags.view_ai_copilot,
        use_ai_copilot: flags.use_ai_copilot,
        view_ai_insights: flags.view_ai_insights,
        manage_ai_insights: flags.manage_ai_insights,
    };
};

const hasGranularPermission = (permissions, requiredPermission) => {
    if (!requiredPermission) return true;
    if (!permissions || typeof permissions !== "object") return false;
    const flags = resolveGranularPermissionFlags(permissions);
    if (Array.isArray(requiredPermission)) {
        return requiredPermission.some((key) => hasGranularPermission(permissions, key));
    }
    if (Object.prototype.hasOwnProperty.call(flags, requiredPermission)) {
        return Boolean(flags[requiredPermission]);
    }
    return Boolean(permissions[requiredPermission]);
};

/**
 * Enforce granular RBAC permission for Manager / Employee requests.
 * Owners (`userType === "Owner"` or requests without `req.user.employeeid`) always pass.
 */
const verifyManagerPermission = async (req, ownerDbConnection, requiredPermission) => {
    if (!requiredPermission) return null;
    if (!req?.user || (req.userType !== "Manager" && !req.user.employeeid)) {
        return null;
    }

    const employeeId = Number(req.user.employeeid);
    if (!Number.isFinite(employeeId) || employeeId <= 0 || !ownerDbConnection) {
        return { errorStatus: 403, errorMessage: "Insufficient permissions" };
    }

    const EmployeePermissionModel =
        ownerDbConnection.models.EmployeePermission ||
        ownerDbConnection.model("EmployeePermission", EmployeePermission);
    const record = await EmployeePermissionModel.findOne({ employeeid: employeeId }).lean();
    const permissions = record?.permissions || {};

    if (Object.keys(permissions).length === 0) {
        return {
            errorStatus: 403,
            errorMessage: `Permission denied: missing ${requiredPermission}`,
        };
    }

    if (!hasGranularPermission(permissions, requiredPermission)) {
        const permLabel = Array.isArray(requiredPermission) ? requiredPermission.join(" or ") : requiredPermission;
        return {
            errorStatus: 403,
            errorMessage: `Permission denied: missing ${permLabel}`,
        };
    }

    return null;
};

module.exports = {
    resolveGranularPermissionFlags,
    hasGranularPermission,
    normalizePermissionsWithGranularFlags,
    verifyManagerPermission,
};
