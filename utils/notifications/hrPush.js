"use strict";

const { dispatchEmployeeNotifications } = require("./pushTransport");

async function notifyEmployeesOnPublishedRoster({
    owner,
    branchId,
    branchName = "",
    weekStart = "",
    weekEnd = "",
    shiftCountsByEmployee = {},
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !branchId) return { sentCount: 0, targetsCount: 0 };
    const employeeIds = Object.keys(shiftCountsByEmployee)
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0);
    if (employeeIds.length === 0) return { sentCount: 0, targetsCount: 0 };

    return dispatchEmployeeNotifications({
        owner,
        branchId,
        employeeIds,
        type: "SHIFT_ROSTER_PUBLISHED",
        inAppUrl: "/MySchedule",
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyEmployeesOnPublishedRoster",
        resolveRecipientPayload: ({ emp }) => {
            const count = Number(shiftCountsByEmployee[String(emp.employeeid)] || 1);
            return {
                title: `New Shift Schedule Published${branchName ? ` - ${branchName}` : ""}`,
                body: `You have ${count} published shift${count === 1 ? "" : "s"} for ${weekStart} to ${weekEnd}.`,
                data: {
                    type: "SHIFT_ROSTER_PUBLISHED",
                    screen: "MySchedule",
                    branchId: String(branchId),
                    weekStart: String(weekStart),
                    weekEnd: String(weekEnd),
                    shiftCount: String(count),
                },
            };
        },
    });
}

async function notifyEmployeeOnRequestReview({
    owner,
    branchId,
    employeeIds = [],
    requestKind = "leave",
    status = "approved",
    summaryText = "",
    reviewNote = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !branchId || !Array.isArray(employeeIds) || employeeIds.length === 0) {
        return { sentCount: 0, targetsCount: 0 };
    }
    const kindLabel = requestKind === "swap" ? "Shift Swap Request" : "Leave Request";
    const statusLabel = status === "approved" ? "Approved" : "Rejected";
    const noteSuffix = reviewNote ? ` Note: ${reviewNote}` : "";

    return dispatchEmployeeNotifications({
        owner,
        branchId,
        employeeIds,
        title: `${kindLabel} ${statusLabel}`,
        body: `${summaryText || kindLabel} has been ${statusLabel.toLowerCase()}.${noteSuffix}`.trim(),
        type: "SHIFT_REQUEST_REVIEWED",
        inAppUrl: "/MySchedule",
        data: {
            type: "SHIFT_REQUEST_REVIEWED",
            screen: "MySchedule",
            requestKind: String(requestKind),
            status: String(status),
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyEmployeeOnRequestReview",
    });
}

async function notifyManagersOnEmployeeShiftRequest({
    owner,
    branchId,
    employeeName = "",
    requestKind = "leave",
    summaryText = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !branchId) return { sentCount: 0, targetsCount: 0 };
    const kindLabel = requestKind === "swap" ? "Shift Swap Request" : "Leave Request";

    return dispatchEmployeeNotifications({
        owner,
        branchId,
        roles: ["Manager"],
        title: `New ${kindLabel}`,
        body: `${employeeName || "A team member"} submitted a ${kindLabel.toLowerCase()}: ${summaryText}`.trim(),
        type: "SHIFT_REQUEST_SUBMITTED",
        inAppUrl: "/MySchedule",
        data: {
            type: "SHIFT_REQUEST_SUBMITTED",
            requestKind: String(requestKind),
            branchId: String(branchId),
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyManagersOnEmployeeShiftRequest",
    });
}

async function notifyManagersOnMissingClockOut({
    owner,
    branchId,
    branchName = "",
    flaggedCount = 0,
    employeeNames = [],
    shiftDateLocal = "",
    ownerDbConnection = null,
    employeeDbConnection = null,
    waitForPush = false,
} = {}) {
    if (!owner || !branchId || flaggedCount <= 0) return { sentCount: 0, targetsCount: 0 };

    const cleanNames = (employeeNames || []).filter(Boolean);
    const previewNames =
        cleanNames.length <= 2
            ? cleanNames.join(", ")
            : `${cleanNames.slice(0, 2).join(", ")} +${cleanNames.length - 2} more`;

    const branchLabel = branchName ? `${branchName}: ` : "";
    const body =
        flaggedCount === 1 && previewNames
            ? `${branchLabel}${previewNames} missed clocking out (${shiftDateLocal || "shift"}). Status marked Needs Review.`
            : `${branchLabel}${flaggedCount} open shift(s) missed clock-out (${previewNames || shiftDateLocal}). Marked Needs Review.`;

    return dispatchEmployeeNotifications({
        owner,
        branchId,
        roles: ["Manager"],
        title: "Missing Clock-Out Alert",
        body,
        type: "MISSING_CLOCK_OUT_ALERT",
        inAppUrl: "/HRMS/Attendance",
        data: {
            type: "MISSING_CLOCK_OUT_ALERT",
            branchId: String(branchId),
            shiftDateLocal: String(shiftDateLocal || ""),
            flaggedCount: String(flaggedCount),
        },
        ownerDbConnection,
        employeeDbConnection,
        waitForPush,
        logLabel: "notifyManagersOnMissingClockOut",
    });
}


module.exports = {
    notifyEmployeesOnPublishedRoster,
    notifyEmployeeOnRequestReview,
    notifyManagersOnEmployeeShiftRequest,
    notifyManagersOnMissingClockOut,
};
