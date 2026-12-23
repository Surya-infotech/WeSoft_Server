const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const Employee = require("../../../../models/Owner/HRMS/employee-model");
const EmployeeAttendance = require("../../../../models/Owner/HRMS/employee-attendance-model");
const moment = require("moment-timezone");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const { isOwnerModuleEnabled } = require("../../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../../utils/hrmsPermissionHelper");
const { computeOrderTotalDiscount } = require("../../../../utils/orderAttributionHelper");
const { resolveOrderFinancialSummary } = require("../../../../utils/orderDiscountSummary");

const ROLE_GROUP_MAP = {
    waiters: ["waiter"],
    cashiers: ["cashier", "pos operator"],
    drivers: ["delivery driver"],
};

const matchesRoleFilter = (empRole, roleFilter) => {
    const cleanFilter = String(roleFilter || "all").trim().toLowerCase();
    if (!cleanFilter || cleanFilter === "all") return true;
    const roleLower = String(empRole || "").trim().toLowerCase();
    if (ROLE_GROUP_MAP[cleanFilter]) {
        return ROLE_GROUP_MAP[cleanFilter].includes(roleLower);
    }
    return roleLower === cleanFilter;
};

const getStaffPerformanceReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const branchIdNum = parseInt(selectedBranch, 10);
        const fiscalYearIdNum = parseInt(selectedFiscalYear, 10);

        const [ownerDbConnection, hrmsEnabled] = await Promise.all([
            getDatabaseConnection(owner.dbName),
            isOwnerModuleEnabled(req.db, owner.ownerid, "hrms").catch(() => false),
        ]);

        const permError = await verifyManagerPermission(req, ownerDbConnection, "view_staff_performance");
        if (permError) return res.status(permError.errorStatus).json({ message: permError.errorMessage });

        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
        const EmployeeModel = ownerDbConnection.models.Employee || ownerDbConnection.model("Employee", Employee);
        const AttendanceModel =
            ownerDbConnection.models.EmployeeAttendance ||
            ownerDbConnection.model("EmployeeAttendance", EmployeeAttendance);

        const [generalSettings, branch, employees] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ branchid: branchIdNum }).lean(),
            EmployeeModel.find(
                { ownerid: owner.ownerid, branchid: branchIdNum },
                { employeeid: 1, employeefirstname: 1, employeelastname: 1, role: 1, empid: 1 }
            ).lean(),
        ]);

        const timeZone = generalSettings?.timeZone || "UTC";

        let createdAtFilter = null;
        if (fromDate && toDate) {
            createdAtFilter = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            createdAtFilter = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            createdAtFilter = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        const orderQuery = {
            fiscalyearid: fiscalYearIdNum,
            branchid: branchIdNum,
            $or: [
                { orderstatus: { $in: ["Completed", "Complete", "Delivered"] }, paymentstatus: "Paid" },
                { orderstatus: "Cancelled" },
                { paymentstatus: { $in: ["Void", "Refunded"] } },
                { refundAmount: { $gt: 0 } },
                { "kotDetails.kotStatus": "Cancelled" },
                { "kotDetails.kotItems.itemStatus": "Cancelled" },
            ],
        };
        if (createdAtFilter) {
            orderQuery.createdAt = createdAtFilter;
        }

        const attendanceQuery = {
            ownerid: owner.ownerid,
            branchid: branchIdNum,
            status: { $in: ["approved", "locked"] },
        };
        if (createdAtFilter) {
            attendanceQuery.clockInUtc = createdAtFilter;
        } else if (Number.isFinite(fiscalYearIdNum)) {
            attendanceQuery.$or = [{ fiscalyearid: fiscalYearIdNum }, { fiscalyearid: null }];
        }

        const [orders, attendanceRows] = await Promise.all([
            OrderModel.find(orderQuery, {
                employeeid: 1,
                employeename: 1,
                createdBy: 1,
                createdByEmployeeId: 1,
                createdByEmployeeName: 1,
                settledByEmployeeId: 1,
                settledByEmployeeName: 1,
                paymentconfirmemployee: 1,
                assignedDriverId: 1,
                assignedDriverName: 1,
                cancelledby: 1,
                voidedByEmployeeId: 1,
                refundedByEmployeeId: 1,
                orderstatus: 1,
                paymentstatus: 1,
                totalprice: 1,
                subtotalprice: 1,
                discountAmount: 1,
                coupon: 1,
                membershipDiscountAmount: 1,
                totalDiscountAmount: 1,
                membership: 1,
                loyaltyPointsDiscount: 1,
                loyalty: 1,
                refundAmount: 1,
                refundDetails: 1,
                ordertype: 1,
                kotDetails: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
            }).lean(),
            AttendanceModel.find(attendanceQuery, { employeeid: 1, totalWorkedMinutes: 1 }).lean(),
        ]);

        const currencyDetails = orders.length > 0
            ? {
                currencysymbol: orders[0].currencysymbol,
                currencyposition: orders[0].currencyposition,
                decimal: orders[0].decimal,
                thousandseparator: orders[0].thousandseparator,
                decimalseparator: orders[0].decimalseparator,
            }
            : {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };

        const decimalPlaces = Number.isFinite(Number(currencyDetails.decimal)) ? Number(currencyDetails.decimal) : 2;
        const roundCurrency = (val) => Number((Number(val) || 0).toFixed(decimalPlaces));

        const employeeById = new Map();
        const employeeIdByName = new Map();
        employees.forEach((emp) => {
            const fullName = `${emp.employeefirstname || ""} ${emp.employeelastname || ""}`.trim();
            const empIdNum = Number(emp.employeeid);
            employeeById.set(empIdNum, {
                employeeId: empIdNum,
                employeeName: fullName || `Employee #${empIdNum}`,
                role: emp.role || "",
                empid: emp.empid || "",
            });
            if (fullName) {
                employeeIdByName.set(fullName.toLowerCase(), empIdNum);
            }
        });

        const ownerFullName = `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim() || "Owner";

        const workedMinutesByEmp = new Map();
        attendanceRows.forEach((row) => {
            const eid = Number(row.employeeid);
            if (!Number.isFinite(eid) || eid <= 0) return;
            workedMinutesByEmp.set(eid, (workedMinutesByEmp.get(eid) || 0) + (Number(row.totalWorkedMinutes) || 0));
        });

        const attributionMode = String(req.query.attribution || req.query.attributionMode || "creator").toLowerCase();
        const isCashierMode = attributionMode === "cashier";
        const roleFilter = String(req.query.role || "all");
        const isDriverRoleFilter = roleFilter.trim().toLowerCase() === "drivers" || roleFilter.trim().toLowerCase() === "delivery driver";

        const staffMap = new Map();

        const resolveKeyAndProfile = (rawId, rawName) => {
            const numericId = rawId !== null && rawId !== undefined && rawId !== "" ? Number(rawId) : null;
            if (numericId !== null && Number.isFinite(numericId) && numericId > 0) {
                const known = employeeById.get(numericId);
                return {
                    key: `emp:${numericId}`,
                    employeeId: numericId,
                    employeeName: known?.employeeName || rawName || `Employee #${numericId}`,
                    role: known?.role || "",
                    empid: known?.empid || "",
                };
            }

            const cleanName = String(rawName || "").trim();
            if (cleanName) {
                const matchedId = employeeIdByName.get(cleanName.toLowerCase());
                if (matchedId) {
                    const known = employeeById.get(matchedId);
                    return {
                        key: `emp:${matchedId}`,
                        employeeId: matchedId,
                        employeeName: known.employeeName,
                        role: known.role,
                        empid: known.empid,
                    };
                }
            }

            if (numericId === 0 || (cleanName && cleanName.toLowerCase() === ownerFullName.toLowerCase()) || cleanName.toLowerCase() === "owner") {
                return {
                    key: "owner:0",
                    employeeId: 0,
                    employeeName: cleanName || ownerFullName,
                    role: "Owner",
                    empid: "",
                };
            }

            if (cleanName) {
                return {
                    key: `name:${cleanName.toLowerCase()}`,
                    employeeId: 0,
                    employeeName: cleanName,
                    role: "",
                    empid: "",
                };
            }

            return {
                key: "unassigned",
                employeeId: 0,
                employeeName: "-",
                role: "",
                empid: "",
            };
        };

        const ensureStaffEntry = (rawId, rawName) => {
            const profile = resolveKeyAndProfile(rawId, rawName);
            if (!staffMap.has(profile.key)) {
                staffMap.set(profile.key, {
                    employeeId: profile.employeeId,
                    employeeName: profile.employeeName,
                    role: profile.role,
                    empid: profile.empid,
                    ordersCreatedCount: 0,
                    ordersSettledCount: 0,
                    totalOrders: 0,
                    totalItems: 0,
                    grossSales: 0,
                    totalDiscountsIssued: 0,
                    totalMembershipDiscount: 0,
                    totalCouponDiscount: 0,
                    totalLoyaltyDiscount: 0,
                    netSales: 0,
                    totalSales: 0,
                    averageTicketValue: 0,
                    avgTicketSize: 0,
                    voidCount: 0,
                    voidAmount: 0,
                    cancelCount: 0,
                    refundCount: 0,
                    refundAmount: 0,
                    voidsAndRefundsCount: 0,
                    workedMinutes: profile.employeeId > 0 ? (workedMinutesByEmp.get(profile.employeeId) || 0) : 0,
                    workedHours: 0,
                    salesPerLaborHour: 0,
                    dineInOrders: 0,
                    takeawayOrders: 0,
                    deliveryOrders: 0,
                    quickOrders: 0,
                });
            }
            return staffMap.get(profile.key);
        };

        orders.forEach((o) => {
            const orderStatusLower = String(o.orderstatus || "").trim().toLowerCase();
            const paymentStatusLower = String(o.paymentstatus || "").trim().toLowerCase();
            const isCancelledOrder = orderStatusLower === "cancelled";
            const isCompletedStatus = ["completed", "complete", "delivered"].includes(orderStatusLower);
            const isPaidSale = isCompletedStatus && (paymentStatusLower === "paid" || paymentStatusLower === "refunded");

            let activeItemsCount = 0;
            if (Array.isArray(o.kotDetails)) {
                o.kotDetails.forEach((k) => {
                    const kotCancelled = String(k.kotStatus || "").toLowerCase() === "cancelled";
                    if (Array.isArray(k.kotItems)) {
                        k.kotItems.forEach((it) => {
                            const itemCancelled = kotCancelled || String(it.itemStatus || "").toLowerCase() === "cancelled";
                            if (!itemCancelled) {
                                activeItemsCount += Number(it.qty ?? it.quantity) || 1;
                            }
                        });
                    }
                });
            }

            if (isPaidSale) {
                const rawCreatorId = o.createdByEmployeeId ?? o.employeeid;
                const rawCreatorName = o.createdByEmployeeName || o.employeename;
                const hasStaffCreator =
                    (rawCreatorId !== null && rawCreatorId !== undefined && rawCreatorId !== "") ||
                    Boolean(String(rawCreatorName || "").trim());
                const hasAssignedDriver =
                    o.assignedDriverId != null || Boolean(String(o.assignedDriverName || "").trim());
                const createdSource = String(o.createdBy || "").trim();

                let creatorEntry = null;
                if (isDriverRoleFilter && hasAssignedDriver) {
                    creatorEntry = ensureStaffEntry(o.assignedDriverId, o.assignedDriverName);
                } else if (hasStaffCreator) {
                    creatorEntry = ensureStaffEntry(rawCreatorId, rawCreatorName);
                } else if (hasAssignedDriver) {
                    creatorEntry = ensureStaffEntry(o.assignedDriverId, o.assignedDriverName);
                } else if (createdSource && createdSource.toLowerCase() !== "customer") {
                    creatorEntry = ensureStaffEntry(null, createdSource);
                }

                if (creatorEntry) {
                    creatorEntry.ordersCreatedCount += 1;
                }

                const settlerName = String(o.settledByEmployeeName || o.paymentconfirmemployee || "").trim();
                const isAutomatedOnlinePayment =
                    o.settledByEmployeeId == null && settlerName.toLowerCase() === "online payment";
                const hasExplicitSettler =
                    o.settledByEmployeeId != null || (Boolean(settlerName) && !isAutomatedOnlinePayment);
                const cashierEntry = hasExplicitSettler
                    ? ensureStaffEntry(o.settledByEmployeeId, settlerName)
                    : null;
                if (cashierEntry) {
                    cashierEntry.ordersSettledCount += 1;
                }

                const targetEntry = isCashierMode ? cashierEntry : creatorEntry;
                if (targetEntry) {
                    const fin = resolveOrderFinancialSummary(o);
                    const computedDiscount = computeOrderTotalDiscount(o, decimalPlaces);
                    const orderDiscount = fin.totalDiscount > 0
                        ? fin.totalDiscount
                        : (Number(o.totalDiscountAmount) > 0 ? Number(o.totalDiscountAmount) : computedDiscount);
                    const totalPrice = Number(o.totalprice) || 0;
                    const refundAmt = Number(o.refundAmount) || 0;
                    const netOrderSales = Math.max(0, totalPrice - refundAmt);
                    const grossOrderSales = totalPrice + orderDiscount;

                    targetEntry.totalOrders += 1;
                    targetEntry.totalItems += activeItemsCount;
                    targetEntry.grossSales += grossOrderSales;
                    targetEntry.totalDiscountsIssued += orderDiscount;
                    targetEntry.totalMembershipDiscount += fin.membershipDiscount;
                    targetEntry.totalCouponDiscount += fin.couponDiscount;
                    targetEntry.totalLoyaltyDiscount += fin.loyaltyDiscount;
                    targetEntry.netSales += netOrderSales;
                    targetEntry.totalSales += netOrderSales;

                    const ordertype = o.ordertype || "Other";
                    if (ordertype === "Dine-in") targetEntry.dineInOrders += 1;
                    else if (ordertype === "Takeaway") targetEntry.takeawayOrders += 1;
                    else if (ordertype === "Delivery") targetEntry.deliveryOrders += 1;
                    else if (ordertype === "Quick Order") targetEntry.quickOrders += 1;
                }
            }

            // Voids, cancellations, and refunds (loss-prevention tracking attributed to acting staff)
            if (isCancelledOrder) {
                const isRefunded = paymentStatusLower === "refunded" || paymentStatusLower === "paid" || Number(o.refundAmount) > 0;
                const actorId = isRefunded ? (o.refundedByEmployeeId ?? o.voidedByEmployeeId) : (o.voidedByEmployeeId ?? o.refundedByEmployeeId);
                const actorName = o.cancelledby || o.refundDetails?.[0]?.refundedBy || o.createdByEmployeeName || o.employeename;
                const cleanActorName = String(actorName || "").trim();
                const isCustomerOnlyCancel = actorId == null && (!cleanActorName || cleanActorName.toLowerCase() === "customer");
                if (!isCustomerOnlyCancel) {
                    const lossEntry = ensureStaffEntry(actorId, actorName);
                    lossEntry.cancelCount += 1;
                    if (isRefunded) {
                        lossEntry.refundCount += 1;
                        lossEntry.refundAmount += (Number(o.refundAmount) || Number(o.totalprice) || 0);
                    } else {
                        lossEntry.voidCount += 1;
                        lossEntry.voidAmount += (Number(o.totalprice) || 0);
                    }
                }
            } else {
                // Non-cancelled order with item/KOT refunds or unpaid item/KOT voids
                const refundEntries = Array.isArray(o.refundDetails) ? o.refundDetails : [];
                if (refundEntries.length > 0) {
                    refundEntries.forEach((rf) => {
                        const rfEntry = ensureStaffEntry(rf.refundedByEmployeeId, rf.refundedBy || o.cancelledby);
                        rfEntry.refundCount += 1;
                        rfEntry.refundAmount += Number(rf.amount || 0);
                    });
                } else if (Array.isArray(o.kotDetails)) {
                    o.kotDetails.forEach((k) => {
                        const kotCancelled = String(k.kotStatus || "").toLowerCase() === "cancelled";
                        (k.kotItems || []).forEach((it) => {
                            if (kotCancelled || String(it.itemStatus || "").toLowerCase() === "cancelled") {
                                const voidActorName = it.cancelledby || k.cancelledby || o.cancelledby || o.createdByEmployeeName || o.employeename;
                                const voidEntry = ensureStaffEntry(o.voidedByEmployeeId, voidActorName);
                                const qty = Number(it.qty ?? it.quantity) || 1;
                                const price = Number(it.price || 0);
                                const addonsTotal = (it.addons || [])
                                    .filter((a) => a.selected === true || a.selected === undefined)
                                    .reduce((sum, a) => sum + ((Number(a.addonprice ?? a.price ?? 0)) * qty), 0);
                                const itemAmt = Number(it.amount) > 0 ? Number(it.amount) : (price * qty + addonsTotal);
                                voidEntry.voidCount += 1;
                                voidEntry.voidAmount += itemAmt;
                            }
                        });
                    });
                }
            }
        });

        // Include employees who logged approved attendance hours in this period even if 0 orders
        workedMinutesByEmp.forEach((mins, empIdNum) => {
            if (mins > 0 && employeeById.has(empIdNum)) {
                ensureStaffEntry(empIdNum, employeeById.get(empIdNum).employeeName);
            }
        });

        const staffSummary = Array.from(staffMap.values())
            .filter((s) => matchesRoleFilter(s.role, roleFilter))
            .map((s) => {
                const netSales = roundCurrency(s.netSales);
                const grossSales = roundCurrency(s.grossSales);
                const totalDiscountsIssued = roundCurrency(s.totalDiscountsIssued);
                const totalMembershipDiscount = roundCurrency(s.totalMembershipDiscount);
                const totalCouponDiscount = roundCurrency(s.totalCouponDiscount);
                const totalLoyaltyDiscount = roundCurrency(s.totalLoyaltyDiscount);
                const voidAmount = roundCurrency(s.voidAmount);
                const refundAmount = roundCurrency(s.refundAmount);
                const workedHours = Number(((Number(s.workedMinutes) || 0) / 60).toFixed(2));
                const avgTicket = s.totalOrders > 0 ? roundCurrency(netSales / s.totalOrders) : 0;
                const salesPerLaborHour = workedHours > 0 ? roundCurrency(netSales / workedHours) : 0;
                const voidsAndRefundsCount = s.voidCount + s.refundCount;

                return {
                    ...s,
                    grossSales,
                    totalDiscountsIssued,
                    totalMembershipDiscount,
                    totalCouponDiscount,
                    totalLoyaltyDiscount,
                    netSales,
                    totalSales: netSales,
                    averageTicketValue: avgTicket,
                    avgTicketSize: avgTicket,
                    voidAmount,
                    refundAmount,
                    voidsAndRefundsCount,
                    workedHours,
                    salesPerLaborHour,
                };
            })
            .sort((a, b) => b.netSales - a.netSales || b.totalOrders - a.totalOrders);

        const totalTeamOrders = staffSummary.reduce((acc, curr) => acc + curr.totalOrders, 0);
        const totalGrossSales = roundCurrency(staffSummary.reduce((acc, curr) => acc + curr.grossSales, 0));
        const totalNetSales = roundCurrency(staffSummary.reduce((acc, curr) => acc + curr.netSales, 0));
        const totalDiscountsIssued = roundCurrency(staffSummary.reduce((acc, curr) => acc + curr.totalDiscountsIssued, 0));
        const totalVoidCount = staffSummary.reduce((acc, curr) => acc + curr.voidCount, 0);
        const totalVoidAmount = roundCurrency(staffSummary.reduce((acc, curr) => acc + curr.voidAmount, 0));
        const totalRefundCount = staffSummary.reduce((acc, curr) => acc + curr.refundCount, 0);
        const totalRefundAmount = roundCurrency(staffSummary.reduce((acc, curr) => acc + curr.refundAmount, 0));
        const totalWorkedMinutes = staffSummary.reduce((acc, curr) => acc + (curr.workedMinutes || 0), 0);
        const totalWorkedHours = Number((totalWorkedMinutes / 60).toFixed(2));
        const teamSalesPerLaborHour = totalWorkedHours > 0 ? roundCurrency(totalNetSales / totalWorkedHours) : 0;
        const teamAvgTicketSize = totalTeamOrders > 0 ? roundCurrency(totalNetSales / totalTeamOrders) : 0;
        const topPerformer = staffSummary.length > 0 && staffSummary[0].netSales > 0 ? staffSummary[0].employeeName : "-";

        const kpis = {
            totalStaffCount: staffSummary.length,
            totalOrders: totalTeamOrders,
            totalSales: totalNetSales,
            totalGrossSales,
            totalNetSales,
            totalDiscountsIssued,
            totalVoidCount,
            totalVoidAmount,
            totalRefundCount,
            totalRefundAmount,
            totalWorkedHours,
            teamSalesPerLaborHour,
            teamAvgTicketSize,
            topPerformer,
        };

        let pagedStaff = [...staffSummary];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedStaff = pagedStaff.filter(
                (s) =>
                    (s.employeeName && s.employeeName.toLowerCase().includes(q)) ||
                    (s.role && s.role.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedStaff.sort((a, b) => {
                const va = sortBy === "voidsAndRefunds" ? (a.voidAmount + a.refundAmount) : a[sortBy];
                const vb = sortBy === "voidsAndRefunds" ? (b.voidAmount + b.refundAmount) : b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page, 10) || 1);
            const pageSize = Math.max(1, parseInt(limit, 10) || 10);
            const totalRecords = pagedStaff.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedStaff.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                currencyDetails,
                attribution: isCashierMode ? "cashier" : "creator",
                role: roleFilter,
                hrmsEnabled,
                kpis,
                staffSummary: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true,
            });
        }

        return res.status(200).json({
            currencyDetails,
            attribution: isCashierMode ? "cashier" : "creator",
            role: roleFilter,
            hrmsEnabled,
            kpis,
            staffSummary: pagedStaff,
        });
    } catch (error) {
        console.error("Error generating Staff Performance report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getStaffPerformanceReport };