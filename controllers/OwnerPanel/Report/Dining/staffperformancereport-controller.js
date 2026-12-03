const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getStaffPerformanceReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch),
        };

        if (fromDate && toDate) {
            matchQuery.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            matchQuery.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            matchQuery.createdAt = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        const orders = await OrderModel.find(matchQuery, {
            employeeid: 1,
            employeename: 1,
            totalprice: 1,
            subtotalprice: 1,
            ordertype: 1,
            kotDetails: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
        }).lean();

        let currencyDetails = {};
        if (orders.length > 0) {
            const first = orders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol,
                currencyposition: first.currencyposition,
                decimal: first.decimal,
                thousandseparator: first.thousandseparator,
                decimalseparator: first.decimalseparator,
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        const staffMap = {};

        orders.forEach((o) => {
            const empId = o.employeeid || 0;
            const empName = o.employeename || "-";
            const sales = Number(o.totalprice) || 0;
            const ordertype = o.ordertype || "Other";

            let itemsCount = 0;
            if (Array.isArray(o.kotDetails)) {
                o.kotDetails.forEach((k) => {
                    if (Array.isArray(k.kotItems)) {
                        k.kotItems.forEach((it) => {
                            itemsCount += Number(it.qty) || 1;
                        });
                    }
                });
            }

            if (!staffMap[empId]) {
                staffMap[empId] = {
                    employeeId: empId,
                    employeeName: empName,
                    totalOrders: 0,
                    totalSales: 0,
                    totalItems: 0,
                    dineInOrders: 0,
                    takeawayOrders: 0,
                    deliveryOrders: 0,
                    quickOrders: 0,
                };
            }

            staffMap[empId].totalOrders += 1;
            staffMap[empId].totalSales += sales;
            staffMap[empId].totalItems += itemsCount;

            if (ordertype === "Dine-in") staffMap[empId].dineInOrders += 1;
            else if (ordertype === "Takeaway") staffMap[empId].takeawayOrders += 1;
            else if (ordertype === "Delivery") staffMap[empId].deliveryOrders += 1;
            else if (ordertype === "Quick Order") staffMap[empId].quickOrders += 1;
        });

        const staffSummary = Object.values(staffMap).map((s) => ({
            ...s,
            avgTicketSize: s.totalOrders > 0 ? Number((s.totalSales / s.totalOrders).toFixed(2)) : 0,
        })).sort((a, b) => b.totalSales - a.totalSales);

        const totalTeamOrders = staffSummary.reduce((acc, curr) => acc + curr.totalOrders, 0);
        const totalTeamSales = staffSummary.reduce((acc, curr) => acc + curr.totalSales, 0);
        const teamAvgTicketSize = totalTeamOrders > 0 ? Number((totalTeamSales / totalTeamOrders).toFixed(2)) : 0;
        const topPerformer = staffSummary.length > 0 ? staffSummary[0].employeeName : "-";

        let pagedStaff = [...staffSummary];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedStaff = pagedStaff.filter((s) => s.employeeName && s.employeeName.toLowerCase().includes(q));
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedStaff.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedStaff.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedStaff.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                currencyDetails,
                kpis: {
                    totalStaffCount: staffSummary.length,
                    totalOrders: totalTeamOrders,
                    totalSales: totalTeamSales,
                    teamAvgTicketSize,
                    topPerformer,
                },
                staffSummary: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            currencyDetails,
            kpis: {
                totalStaffCount: staffSummary.length,
                totalOrders: totalTeamOrders,
                totalSales: totalTeamSales,
                teamAvgTicketSize,
                topPerformer,
            },
            staffSummary: pagedStaff,
        });
    } catch (error) {
        console.error("Error generating Staff Performance report:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getStaffPerformanceReport };