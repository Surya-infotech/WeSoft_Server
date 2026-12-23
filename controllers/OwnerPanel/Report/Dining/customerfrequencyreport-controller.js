const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const OwnerCustomerSchema = require("../../../../models/Owner/Main/customer-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getCustomerFrequencyReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const OwnerCustomerModel = ownerDbConnection.models.OwnerCustomer || ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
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

        const orders = await OrderModel.find(
            matchQuery,
            {
                customerid: 1,
                customername: 1,
                totalprice: 1,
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

        // Fetch registered customers from Owner DB
        const registeredCustomers = await OwnerCustomerModel.find({}).lean();
        const customerProfileMap = new Map();
        const customerNameMap = new Map();

        (registeredCustomers || []).forEach((c) => {
            const fullName = `${c.customerfirstname || ""} ${c.customerlastname || ""}`.trim() || c.customerfirstname || "Walk-In";
            const profile = {
                _id: c._id ? String(c._id) : null,
                customerid: c.customerid,
                phone: c.phone || "—",
                email: c.email || "—",
                fullname: fullName,
            };
            if (c.customerid != null) {
                customerProfileMap.set(Number(c.customerid), profile);
            }
            if (c.customerfirstname) {
                customerNameMap.set(c.customerfirstname.trim().toLowerCase(), profile);
            }
            if (fullName) {
                customerNameMap.set(fullName.toLowerCase(), profile);
            }
        });

        const customerMap = {};
        orders.forEach((order) => {
            const cId = order.customerid != null ? Number(order.customerid) : null;
            const cName = (order.customername || "Walk-In").trim();

            // Match profile by ID or by name
            let profile = null;
            if (cId != null && customerProfileMap.has(cId)) {
                profile = customerProfileMap.get(cId);
            } else if (customerNameMap.has(cName.toLowerCase())) {
                profile = customerNameMap.get(cName.toLowerCase());
            }

            const resolvedId = profile?.customerid ?? cId ?? 0;
            const resolvedName = profile?.fullname || cName;
            const resolvedPhone = profile?.phone || "—";
            const resolvedEmail = profile?.email || "—";

            // Group key: if customer has an ID, group by that ID, otherwise by lowercase name
            const key = resolvedId > 0 ? `id_${resolvedId}` : `name_${cName.toLowerCase()}`;

            if (!customerMap[key]) {
                customerMap[key] = {
                    customerid: resolvedId,
                    customerMongoId: profile?._id || null,
                    customername: resolvedName,
                    phone: resolvedPhone,
                    email: resolvedEmail,
                    totalOrders: 0,
                    totalSpend: 0,
                    firstOrderRaw: order.createdAt,
                    lastOrderRaw: order.createdAt,
                };
            }

            const rec = customerMap[key];
            if ((!rec.phone || rec.phone === "—") && resolvedPhone !== "—") {
                rec.phone = resolvedPhone;
            }
            if ((!rec.email || rec.email === "—") && resolvedEmail !== "—") {
                rec.email = resolvedEmail;
            }

            rec.totalOrders += 1;
            rec.totalSpend += Number(order.totalprice) || 0;

            if (moment(order.createdAt).isBefore(moment(rec.firstOrderRaw))) {
                rec.firstOrderRaw = order.createdAt;
            }
            if (moment(order.createdAt).isAfter(moment(rec.lastOrderRaw))) {
                rec.lastOrderRaw = order.createdAt;
            }
        });

        const now = moment();
        const customerList = Object.values(customerMap).map((c) => {
            const aov = c.totalOrders > 0 ? Number((c.totalSpend / c.totalOrders).toFixed(2)) : 0;
            const daysSinceLastOrder = now.diff(moment(c.lastOrderRaw), "days");
            const firstOrderFormatted = moment.tz(c.firstOrderRaw, timeZone).format(dateFormat);
            const lastOrderFormatted = moment.tz(c.lastOrderRaw, timeZone).format(dateFormat);

            let segment = "New";
            if (c.totalOrders >= 5 && daysSinceLastOrder <= 45) {
                segment = "VIP";
            } else if (daysSinceLastOrder > 120) {
                segment = "Churned";
            } else if (daysSinceLastOrder > 60) {
                segment = "At Risk";
            } else if (c.totalOrders >= 2) {
                segment = "Regular";
            }

            return {
                customerid: c.customerid,
                customerMongoId: c.customerMongoId || null,
                customername: c.customername,
                phone: c.phone,
                email: c.email,
                totalOrders: c.totalOrders,
                totalSpend: Number(c.totalSpend.toFixed(2)),
                averageOrderValue: aov,
                firstOrderDate: firstOrderFormatted,
                lastOrderDate: lastOrderFormatted,
                daysSinceLastOrder: daysSinceLastOrder,
                segment: segment,
            };
        }).sort((a, b) => b.totalSpend - a.totalSpend);

        const totalCustomers = customerList.length;
        const repeatCount = customerList.filter((c) => c.totalOrders > 1).length;
        const vipCount = customerList.filter((c) => c.segment === "VIP").length;
        const atRiskCount = customerList.filter((c) => c.segment === "At Risk").length;
        const churnedCount = customerList.filter((c) => c.segment === "Churned").length;
        const regularCount = customerList.filter((c) => c.segment === "Regular").length;
        const newCount = customerList.filter((c) => c.segment === "New").length;
        const repeatRate = totalCustomers > 0 ? Number(((repeatCount / totalCustomers) * 100).toFixed(1)) : 0;
        const totalRevenue = customerList.reduce((sum, c) => sum + c.totalSpend, 0);
        const avgLTV = totalCustomers > 0 ? Number((totalRevenue / totalCustomers).toFixed(2)) : 0;

        let pagedList = [...customerList];
        const { search, sortBy, order, page, limit, all, segment } = req.query;

        if (segment && segment !== "All") {
            pagedList = pagedList.filter(c => c.segment === segment);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedList = pagedList.filter(c =>
                (c.customername && c.customername.toLowerCase().includes(q)) ||
                (c.phone && c.phone.toLowerCase().includes(q)) ||
                (c.email && c.email.toLowerCase().includes(q)) ||
                (c.segment && c.segment.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedList.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (segment && segment !== "All"))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedList.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedList.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                customerFrequencySummary: sliced,
                kpis: {
                    totalCustomers,
                    repeatCount,
                    repeatRate,
                    vipCount,
                    atRiskCount,
                    churnedCount,
                    avgLTV,
                },
                segmentsBreakdown: [
                    { segment: "VIP", count: vipCount },
                    { segment: "Regular", count: regularCount },
                    { segment: "New", count: newCount },
                    { segment: "At Risk", count: atRiskCount },
                    { segment: "Churned", count: churnedCount },
                ],
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            customerFrequencySummary: pagedList,
            kpis: {
                totalCustomers,
                repeatCount,
                repeatRate,
                vipCount,
                atRiskCount,
                churnedCount,
                avgLTV,
            },
            segmentsBreakdown: [
                { segment: "VIP", count: vipCount },
                { segment: "Regular", count: regularCount },
                { segment: "New", count: newCount },
                { segment: "At Risk", count: atRiskCount },
                { segment: "Churned", count: churnedCount },
            ],
            currencyDetails,
        });
    } catch (error) {
        console.error("Error in getCustomerFrequencyReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getCustomerFrequencyReport };
