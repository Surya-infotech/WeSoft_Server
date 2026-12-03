const moment = require("moment-timezone");
const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getAdditionalChargesReport = async (req, res) => {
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
        const timeZone = generalSettings?.timeZone || 'UTC';

        const matchQuery = {
            orderstatus: { $in: ['Completed', 'Delivered'] },
            paymentstatus: 'Paid',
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
                additionalCharges: 1,
                specialDayCharges: 1,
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

        if (orders.length === 0) {
            return res.status(200).json({
                chargesSummary: [],
                currencyDetails,
                grandTotalCharges: 0,
                ordersWithChargesCount: 0,
                totalCompletedOrders: 0,
            });
        }

        const chargeMap = {};
        let grandTotalCharges = 0;
        let ordersWithChargesCount = 0;

        orders.forEach((order) => {
            let orderHadCharge = false;

            const allCharges = [
                ...(order.additionalCharges || []).map(c => ({ ...c, source: "Additional Charge" })),
                ...(order.specialDayCharges || []).map(c => ({ ...c, source: "Special Day Surcharge" })),
            ];

            allCharges.forEach((charge) => {
                const name = charge.name ? charge.name.trim() : "Custom Charge";
                const amount = Number(charge.amount) || 0;
                if (amount <= 0 && (!charge.name || charge.name === "")) return;

                orderHadCharge = true;
                if (!chargeMap[name]) {
                    chargeMap[name] = {
                        name: name,
                        source: charge.source || "Additional Charge",
                        chargetype: charge.chargetype || "fixed",
                        chargevalue: Number(charge.chargevalue) || 0,
                        ordersCount: 0,
                        totalAmount: 0,
                        percentage: 0,
                    };
                }

                chargeMap[name].ordersCount += 1;
                chargeMap[name].totalAmount += amount;
                grandTotalCharges += amount;
            });

            if (orderHadCharge) {
                ordersWithChargesCount += 1;
            }
        });

        // Compute percentage for each charge
        Object.values(chargeMap).forEach((item) => {
            item.percentage = grandTotalCharges > 0 ? Number(((item.totalAmount / grandTotalCharges) * 100).toFixed(2)) : 0;
            item.totalAmount = Number(item.totalAmount.toFixed(2));
        });

        grandTotalCharges = Number(grandTotalCharges.toFixed(2));

        let chargesSummary = Object.values(chargeMap).sort((a, b) => b.totalAmount - a.totalAmount);

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            chargesSummary = chargesSummary.filter(c =>
                (c.name && c.name.toLowerCase().includes(q)) ||
                (c.source && c.source.toLowerCase().includes(q)) ||
                (c.chargetype && c.chargetype.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            chargesSummary.sort((a, b) => {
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
            const totalRecords = chargesSummary.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const paged = chargesSummary.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                chargesSummary: paged,
                currencyDetails,
                grandTotalCharges,
                ordersWithChargesCount,
                totalCompletedOrders: orders.length,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            chargesSummary,
            currencyDetails,
            grandTotalCharges,
            ordersWithChargesCount,
            totalCompletedOrders: orders.length,
        });
    } catch (error) {
        console.error("Error in getAdditionalChargesReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getAdditionalChargesReport };