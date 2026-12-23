const mongoose = require("mongoose");
const moment = require("moment-timezone");
const Order = require("../../../../models/Owner/Home/Order-model");
const Owner = require("../../../../models/UserType/owner-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const OrderCoupon = require("../../../../models/Owner/Marketing/coupon-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const {
    resolveAdminConnection,
    isOwnerModuleEnabled,
} = require("../../../../utils/subscriptionModuleHelper");

const buildOwnerLookup = (ownerIdParam) => {
    const str = String(ownerIdParam || "").trim();
    const numericId = Number(str);
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(str)) {
        clauses.push({ _id: str });
    }
    if (str !== "" && Number.isFinite(numericId)) {
        clauses.push({ ownerid: numericId });
    }
    if (clauses.length === 0) return null;
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
};

const {
    resolveOrderFinancialSummary,
} = require("../../../../utils/orderDiscountSummary");

const getCouponUsageReport = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const {
        fromDate,
        toDate,
        couponId,
        search,
        sortBy,
        order,
        page,
        limit,
        all,
    } = req.query;

    try {
        const adminDb = await resolveAdminConnection(req);
        if (!adminDb) {
            return res.status(500).json({ message: "Admin database connection unavailable" });
        }

        const ownerQuery = buildOwnerLookup(ownerId);
        if (!ownerQuery) {
            return res.status(400).json({ message: "Invalid owner ID" });
        }

        const owner = await Owner(adminDb).findOne(ownerQuery);
        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }
        if (!owner.dbName) {
            return res.status(400).json({ message: "Database not found for this owner" });
        }

        const fiscalYearNum = parseInt(selectedFiscalYear, 10);
        const branchIdNum = parseInt(selectedBranch, 10);
        if (Number.isNaN(fiscalYearNum) || Number.isNaN(branchIdNum)) {
            return res.status(400).json({ message: "Invalid fiscal year or branch" });
        }

        const couponModuleEnabled = await isOwnerModuleEnabled(adminDb, owner.ownerid, "coupon");
        if (!couponModuleEnabled) {
            return res.status(403).json({
                success: false,
                code: "MODULE_LOCKED",
                module: "coupon",
                message: "Coupon module is not included in your active subscription plan",
            });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel =
            ownerDbConnection.models.Order ||
            ownerDbConnection.model("Order", Order);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSetting);
        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", OrderCoupon);

        const [generalSettings, branch, allCoupons] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.findOne({ branchid: branchIdNum }).lean(),
            OrderCouponModel.find({ ownerid: owner.ownerid })
                .select("_id couponid couponcode couponname couponLevel branchids businessid status")
                .sort({ createdAt: -1 })
                .lean(),
        ]);

        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        const baseMatch = {
            ownerid: owner.ownerid,
            fiscalyearid: fiscalYearNum,
            branchid: branchIdNum,
            orderstatus: { $ne: "Cancelled" },
            "coupon.couponcode": { $exists: true, $nin: [null, ""] },
        };

        if (fromDate && toDate) {
            baseMatch.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        } else if (fromDate) {
            baseMatch.createdAt = {
                $gte: moment.tz(fromDate, timeZone).startOf("day").toISOString(),
            };
        } else if (toDate) {
            baseMatch.createdAt = {
                $lte: moment.tz(toDate, timeZone).endOf("day").toISOString(),
            };
        }

        const normalizedCouponFilter = String(couponId || "").trim();
        if (normalizedCouponFilter && normalizedCouponFilter !== "all") {
            let matchedCoupon = null;
            if (mongoose.Types.ObjectId.isValid(normalizedCouponFilter)) {
                matchedCoupon = allCoupons.find(
                    (c) => String(c._id) === normalizedCouponFilter
                );
            }
            if (!matchedCoupon && Number.isFinite(Number(normalizedCouponFilter))) {
                const numericCouponId = Number(normalizedCouponFilter);
                matchedCoupon = allCoupons.find(
                    (c) => Number(c.couponid) === numericCouponId
                );
            }
            if (!matchedCoupon) {
                const upperCode = normalizedCouponFilter.toUpperCase();
                matchedCoupon = allCoupons.find(
                    (c) => String(c.couponcode || "").toUpperCase() === upperCode
                );
            }

            if (matchedCoupon) {
                baseMatch.$or = [
                    { "coupon.couponid": matchedCoupon.couponid },
                    { "coupon.couponcode": matchedCoupon.couponcode },
                ];
            } else if (Number.isFinite(Number(normalizedCouponFilter))) {
                baseMatch["coupon.couponid"] = Number(normalizedCouponFilter);
            } else {
                baseMatch["coupon.couponcode"] = normalizedCouponFilter.toUpperCase();
            }
        }

        const redeemedOrders = await OrderModel.find(baseMatch, {
            orderno: 1,
            branchid: 1,
            branchname: 1,
            businessid: 1,
            ordertype: 1,
            customerid: 1,
            customername: 1,
            subtotalprice: 1,
            discountAmount: 1,
            membershipDiscountAmount: 1,
            membership: 1,
            loyaltyPointsDiscount: 1,
            loyalty: 1,
            totaltax: 1,
            totalprice: 1,
            coupon: 1,
            currency: 1,
            currencysymbol: 1,
            currencyposition: 1,
            decimal: 1,
            thousandseparator: 1,
            decimalseparator: 1,
            orderstatus: 1,
            paymentstatus: 1,
            createdAt: 1,
        })
            .sort({ createdAt: -1 })
            .lean();

        let currencyDetails = {};
        if (redeemedOrders.length > 0) {
            const first = redeemedOrders[0];
            currencyDetails = {
                currencysymbol: first.currencysymbol || branch?.currencysymbol || "$",
                currencyposition: first.currencyposition || branch?.currencyposition || "left",
                decimal: first.decimal ?? branch?.decimal ?? 2,
                thousandseparator: first.thousandseparator || branch?.thousandseparator || ",",
                decimalseparator: first.decimalseparator || branch?.decimalseparator || ".",
            };
        } else {
            currencyDetails = {
                currencysymbol: branch?.currencysymbol || "$",
                currencyposition: branch?.currencyposition || "left",
                decimal: branch?.decimal ?? 2,
                thousandseparator: branch?.thousandseparator || ",",
                decimalseparator: branch?.decimalseparator || ".",
            };
        }

        const decimalPlaces = Number.isInteger(Number(currencyDetails.decimal))
            ? Number(currencyDetails.decimal)
            : 2;

        let totalDiscountGiven = 0;
        let totalOrderRevenue = 0;
        const uniqueCouponCodes = new Set();

        const formattedRows = redeemedOrders.map((o) => {
            const fin = resolveOrderFinancialSummary(o);
            const discountAmt = fin.couponDiscount;
            const membershipDiscountAmt = fin.membershipDiscount;
            const afterMembershipSubtotal = fin.afterMembershipSubtotal;
            const totalAmt = Number(o.totalprice) || 0;
            const subtotalAmt = Number(o.subtotalprice) || 0;
            const taxAmt = Number(o.totaltax) || 0;

            totalDiscountGiven += discountAmt;
            totalOrderRevenue += totalAmt;

            const code = String(o.coupon?.couponcode || "").trim();
            if (code) {
                uniqueCouponCodes.add(code);
            }

            const formattedDate = o.createdAt
                ? moment.tz(o.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "-";

            return {
                _id: o._id,
                orderno: o.orderno,
                customername: o.customername || "Walk-in Customer",
                branchid: o.branchid,
                branchname: o.branchname || branch?.branchname || "",
                ordertype: o.ordertype || "-",
                orderstatus: o.orderstatus || "-",
                paymentstatus: o.paymentstatus || "-",
                subtotalprice: Number(subtotalAmt.toFixed(decimalPlaces)),
                membershipDiscountAmount: Number(membershipDiscountAmt.toFixed(decimalPlaces)),
                membershipDiscount: Number(membershipDiscountAmt.toFixed(decimalPlaces)),
                membershipPlanDiscount: Number(fin.membershipPlanDiscount.toFixed(decimalPlaces)),
                membershipAllowanceSavings: Number(fin.membershipAllowanceSavings.toFixed(decimalPlaces)),
                afterMembershipSubtotal: Number(afterMembershipSubtotal.toFixed(decimalPlaces)),
                membership: o.membership || null,
                discountAmount: Number(discountAmt.toFixed(decimalPlaces)),
                couponDiscount: Number(discountAmt.toFixed(decimalPlaces)),
                loyaltyDiscount: Number(fin.loyaltyDiscount.toFixed(decimalPlaces)),
                loyaltyPointsDiscount: Number(fin.loyaltyDiscount.toFixed(decimalPlaces)),
                loyalty: o.loyalty || null,
                totalDiscount: Number(fin.totalDiscount.toFixed(decimalPlaces)),
                netSubtotal: Number(fin.netSubtotal.toFixed(decimalPlaces)),
                totaltax: Number(taxAmt.toFixed(decimalPlaces)),
                totalprice: Number(totalAmt.toFixed(decimalPlaces)),
                coupon: {
                    ...(o.coupon || {}),
                    discountamount: Number(discountAmt.toFixed(decimalPlaces)),
                },
                couponcode: code,
                couponname: o.coupon?.couponname || "",
                orderdate: formattedDate,
                createdAt: formattedDate,
                rawCreatedAt: o.createdAt || null,
                rawDate: o.createdAt ? new Date(o.createdAt).getTime() : 0,
            };
        });

        const totalRedemptions = formattedRows.length;
        const kpisObj = {
            totalRedemptions,
            totalDiscountGiven: Number(totalDiscountGiven.toFixed(decimalPlaces)),
            totalOrderRevenue: Number(totalOrderRevenue.toFixed(decimalPlaces)),
            averageDiscount:
                totalRedemptions > 0
                    ? Number((totalDiscountGiven / totalRedemptions).toFixed(decimalPlaces))
                    : 0,
            uniqueCouponsUsed: uniqueCouponCodes.size,
        };

        const branchAvailableCoupons = allCoupons
            .filter((c) => {
                if (branch && Number(c.businessid) !== Number(branch.businessid)) {
                    return false;
                }
                if (c.couponLevel === "business" || !Array.isArray(c.branchids) || c.branchids.length === 0) {
                    return true;
                }
                return c.branchids.map(Number).includes(branchIdNum);
            })
            .map((c) => ({
                _id: c._id,
                couponid: c.couponid,
                couponcode: c.couponcode,
                couponname: c.couponname,
                status: c.status,
            }));

        // Apply search filter
        let filteredList = formattedRows;
        if (search && String(search).trim() !== "") {
            const q = String(search).trim().toLowerCase();
            filteredList = formattedRows.filter(
                (item) =>
                    (item.orderno && String(item.orderno).toLowerCase().includes(q)) ||
                    (item.couponcode && item.couponcode.toLowerCase().includes(q)) ||
                    (item.couponname && item.couponname.toLowerCase().includes(q)) ||
                    (item.customername && item.customername.toLowerCase().includes(q)) ||
                    (item.ordertype && item.ordertype.toLowerCase().includes(q)) ||
                    (item.orderstatus && item.orderstatus.toLowerCase().includes(q))
            );
        }

        // Apply server-side sorting
        const sortField = sortBy || "rawDate";
        const isAsc = order === "asc";
        filteredList.sort((a, b) => {
            let valA = a[sortField];
            let valB = b[sortField];

            if (sortField === "orderdate" || sortField === "createdAt" || sortField === "rawDate") {
                valA = a.rawDate || 0;
                valB = b.rawDate || 0;
                return isAsc ? valA - valB : valB - valA;
            }
            if (["orderno", "subtotalprice", "discountAmount", "totalDiscount", "totalprice"].includes(sortField)) {
                valA = Number(valA) || 0;
                valB = Number(valB) || 0;
                return isAsc ? valA - valB : valB - valA;
            }
            return isAsc
                ? String(valA || "").localeCompare(String(valB || ""))
                : String(valB || "").localeCompare(String(valA || ""));
        });

        const totalRecords = filteredList.length;
        const isAll = all === "true";

        if (!isAll) {
            const currentPage = Math.max(1, parseInt(page, 10) || 1);
            const pageSize = Math.max(1, Math.min(100, parseInt(limit, 10) || 10));
            const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
            const startIndex = (currentPage - 1) * pageSize;
            const paged = filteredList.slice(startIndex, startIndex + pageSize);

            return res.status(200).json({
                success: true,
                kpis: kpisObj,
                summary: kpisObj,
                orders: paged,
                availableCoupons: branchAvailableCoupons,
                currencyDetails,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true,
            });
        }

        return res.status(200).json({
            success: true,
            kpis: kpisObj,
            summary: kpisObj,
            orders: filteredList,
            availableCoupons: branchAvailableCoupons,
            currencyDetails,
            totalRecords,
            totalPages: 1,
            currentPage: 1,
            pageSize: totalRecords,
            isPaginated: false,
        });
    } catch (error) {
        console.error("Error in getCouponUsageReport:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    getCouponUsageReport,
};
