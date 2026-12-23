const moment = require("moment-timezone");
const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Item = require("../../../../models/Owner/Menu/item-model");
const ItemCategory = require("../../../../models/Owner/Menu/itemcategory-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const getCategoryWiseReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.models.Order || ownerDbConnection.model("Order", Order);
        const ItemModel = ownerDbConnection.models.Item || ownerDbConnection.model("Item", Item);
        const ItemCategoryModel = ownerDbConnection.models.ItemCategory || ownerDbConnection.model("ItemCategory", ItemCategory);
        const BranchModel = ownerDbConnection.models.Branch || ownerDbConnection.model("Branch", Branch);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const timeZone = generalSettings?.timeZone || "UTC";

        // Fetch all categories defined by owner
        const allCategories = await ItemCategoryModel.find({}).lean();
        const allItems = await ItemModel.find({}, { itemname: 1, itemcategoryname: 1 }).lean();

        const itemCategoryByName = new Map();
        (allItems || []).forEach((it) => {
            if (it.itemname) {
                itemCategoryByName.set(it.itemname.trim().toLowerCase(), it.itemcategoryname || "—");
            }
        });

        // Initialize category map so categories appear
        const categoryMap = {};
        (allCategories || []).forEach((cat) => {
            if (cat.itemcategoryname) {
                categoryMap[cat.itemcategoryname] = {
                    itemcategoryname: cat.itemcategoryname,
                    totalQty: 0,
                    totalAmount: 0,
                };
            }
        });

        const matchStage = {
            orderstatus: { $in: ["Completed", "Delivered"] },
            paymentstatus: "Paid",
            fiscalyearid: parseInt(selectedFiscalYear),
            branchid: parseInt(selectedBranch)
        };

        if (fromDate && toDate) {
            matchStage.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            matchStage.createdAt = { $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString() };
        } else if (toDate) {
            matchStage.createdAt = { $lte: moment.tz(toDate, timeZone).endOf("day").toISOString() };
        }

        const orders = await OrderModel.find(matchStage, {
            kotDetails: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
        }).lean();

        let currencyDetails = {};
        if (orders.length > 0) {
            const firstOrder = orders[0];
            currencyDetails = {
                currencysymbol: firstOrder.currencysymbol || "$",
                currencyposition: firstOrder.currencyposition || "left",
                decimal: firstOrder.decimal ?? 2,
                thousandseparator: firstOrder.thousandseparator || ",",
                decimalseparator: firstOrder.decimalseparator || ".",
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

        orders.forEach((order) => {
            (order.kotDetails || []).forEach((kot) => {
                (kot.kotItems || []).forEach((item) => {
                    const itemName = (item.itemname || "").trim().toLowerCase();
                    const catName =
                        item.itemcategoryname ||
                        itemCategoryByName.get(itemName) ||
                        "Uncategorized";

                    if (!categoryMap[catName]) {
                        categoryMap[catName] = {
                            itemcategoryname: catName,
                            totalQty: 0,
                            totalAmount: 0,
                        };
                    }
                    categoryMap[catName].totalQty += Number(item.qty) || 0;
                    categoryMap[catName].totalAmount += Number(item.amount) || 0;
                });
            });
        });

        // Filter to categories with sales or keep active categories
        const categoryWiseSummary = Object.values(categoryMap)
            .filter((c) => c.totalQty > 0 || c.totalAmount > 0 || Object.keys(categoryMap).length === 1)
            .sort((a, b) => {
                if (b.totalAmount !== a.totalAmount) {
                    return b.totalAmount - a.totalAmount;
                }
                if (b.totalQty !== a.totalQty) {
                    return b.totalQty - a.totalQty;
                }
                return (a.itemcategoryname || "").localeCompare(b.itemcategoryname || "");
            });

        let totalRevenue = 0;
        let totalQty = 0;
        let topCategory = "-";
        let maxQty = -1;
        categoryWiseSummary.forEach((r) => {
            totalRevenue += r.totalAmount;
            totalQty += r.totalQty;
            if (r.totalQty > maxQty) {
                maxQty = r.totalQty;
                topCategory = r.itemcategoryname;
            }
        });

        const kpis = {
            totalCategories: categoryWiseSummary.length,
            topCategory,
            totalQty,
            totalRevenue: Number(totalRevenue.toFixed(2)),
        };

        let pagedCategories = [...categoryWiseSummary];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedCategories = pagedCategories.filter(
                (c) => c.itemcategoryname && c.itemcategoryname.toLowerCase().includes(q)
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedCategories.sort((a, b) => {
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
            const totalRecords = pagedCategories.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedCategories.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                categoryWiseSummary: sliced,
                currencyDetails,
                kpis,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            categoryWiseSummary: pagedCategories,
            currencyDetails,
            kpis,
        });
    } catch (error) {
        console.error("Error in getCategoryWiseReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getCategoryWiseReport };