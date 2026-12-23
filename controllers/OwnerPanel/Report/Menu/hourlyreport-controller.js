const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getHourlyReport = async (req, res) => {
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

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean();
        const timeZone = generalSettings?.timeZone || "UTC";

        const matchQuery = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };
        if (fromDate && toDate) {
            matchQuery.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf('day').toISOString(),
            };
        } else if (fromDate) {
            matchQuery.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf('day').toISOString() };
        } else if (toDate) {
            matchQuery.createdAt = { $lte: moment.tz(toDate, timeZone).endOf('day').toISOString() };
        }

        const orders = await OrderModel.find(
            matchQuery,
            {
                totalprice: 1,
                subtotalprice: 1,
                totaltax: 1,
                createdAt: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
            }
        ).lean();

        let currencyDetails = {};
        if (orders.length > 0) {
            const firstOrder = orders[0];
            currencyDetails = {
                currencysymbol: firstOrder.currencysymbol,
                currencyposition: firstOrder.currencyposition,
                decimal: firstOrder.decimal,
                thousandseparator: firstOrder.thousandseparator,
                decimalseparator: firstOrder.decimalseparator,
            };
        } else {
            const branch = await BranchModel.findOne({ branchid: parseInt(selectedBranch) }).lean();
            if (branch) {
                currencyDetails = {
                    currencysymbol: branch.currencysymbol || "$",
                    currencyposition: branch.currencyposition || "left",
                    decimal: branch.decimal ?? 2,
                    thousandseparator: branch.thousandseparator || ",",
                    decimalseparator: branch.decimalseparator || ".",
                };
            }
        }

        // Initialize 24-hour slots
        const hourlyMap = {};
        for (let h = 0; h < 24; h++) {
            const startHour = String(h).padStart(2, "0");
            const endHour = String((h + 1) % 24).padStart(2, "0");
            const slotKey = `${startHour}:00 - ${endHour}:00`;
            hourlyMap[h] = {
                hour: h,
                timeSlot: slotKey,
                totalOrders: 0,
                totalSubtotalAmount: 0,
                totalTax: 0,
                totalAmount: 0,
                averageOrderValue: 0,
            };
        }

        orders.forEach(order => {
            if (!order.createdAt) return;
            const parsedTime = moment.tz(order.createdAt, timeZone);
            const hour = parsedTime.isValid() ? parsedTime.hour() : new Date(order.createdAt).getHours();
            const slot = hourlyMap[hour];
            if (slot) {
                const total = Number(order.totalprice) || 0;
                const subtotal = Number(order.subtotalprice) || 0;
                const tax = Number(order.totaltax) || 0;

                slot.totalOrders += 1;
                slot.totalAmount += total;
                slot.totalSubtotalAmount += subtotal;
                slot.totalTax += tax;
            }
        });

        // Compute average ticket value for each hour
        let hourlySummary = Object.values(hourlyMap).map(slot => ({
            ...slot,
            totalAmount: Number(slot.totalAmount.toFixed(2)),
            totalSubtotalAmount: Number(slot.totalSubtotalAmount.toFixed(2)),
            totalTax: Number(slot.totalTax.toFixed(2)),
            averageOrderValue: slot.totalOrders > 0 ? Number((slot.totalAmount / slot.totalOrders).toFixed(2)) : 0,
        }));

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            hourlySummary = hourlySummary.filter(slot =>
                (slot.timeSlot && slot.timeSlot.toLowerCase().includes(q)) ||
                String(slot.totalOrders).includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            hourlySummary.sort((a, b) => {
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
            const totalRecords = hourlySummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = hourlySummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                hourlySummary: paged,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ hourlySummary, currencyDetails });
    } catch (error) {
        console.error("Error in getHourlyReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getHourlyReport };