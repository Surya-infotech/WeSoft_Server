const Coupon = require("../../../models/AdminPanel/Subscription/coupon-model");
const Plan = require("../../../models/AdminPanel/Subscription/plan-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");

const get_coupons = async (req, res) => {
    try {
        const CouponModel = Coupon(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);

        const result = await paginateQuery(CouponModel, req.query, {
            searchFields: ['couponcode', 'couponname', 'coupontype', 'description'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting?.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        return res.status(200).json({
            coupons: result.data || [],
            totalRecords: result.isPaginated ? result.totalRecords : undefined,
            totalPages: result.isPaginated ? result.totalPages : undefined,
            currentPage: result.isPaginated ? result.currentPage : undefined,
            pageSize: result.isPaginated ? result.pageSize : undefined,
            currency: currencyDetails ? {
                currencyid: currencyDetails.currencyid,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                decimal: currencyDetails.decimal,
            } : null,
        });
    } catch (error) {
        console.log("Error fetching coupons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_coupon = async (req, res) => {
    try {
        const { couponcode, couponname, coupontype, couponamount, description, plans, showonfrontend, couponlimittype, couponlimit } = req.body;

        if (!couponcode || !couponname || !coupontype || couponamount == null || !description) {
            return res.status(400).json({ message: "All fields are required" });
        }

        if (!Array.isArray(plans) || plans.length === 0) {
            return res.status(400).json({ message: "At least one plan is required" });
        }

        const normalizedType = coupontype.toLowerCase();
        if (!["fixed", "percentage"].includes(normalizedType)) {
            return res.status(400).json({ message: "All fields are required" });
        }

        const amount = Number(couponamount);
        if (Number.isNaN(amount) || amount < 0) {
            return res.status(400).json({ message: "All fields are required" });
        }

        if (normalizedType === "percentage" && amount > 99) {
            return res.status(400).json({ message: "Coupon amount cannot be greater than 99%" });
        }

        const limitType = (couponlimittype || "unlimited").toLowerCase();
        if (!["limited", "unlimited"].includes(limitType)) {
            return res.status(400).json({ message: "All fields are required" });
        }

        let parsedLimit = null;
        if (limitType === "limited") {
            parsedLimit = Number(couponlimit);
            if (couponlimit == null || couponlimit === "" || Number.isNaN(parsedLimit) || parsedLimit <= 0) {
                return res.status(400).json({ message: "Coupon limit is required" });
            }
        }

        const CouponModel = Coupon(req.db);
        const existingCoupon = await CouponModel.findOne({
            couponcode: { $regex: new RegExp(`^${couponcode.trim()}$`, "i") },
        });

        if (existingCoupon) {
            return res.status(400).json({ message: "Coupon code already exists" });
        }

        const maxCouponId = await CouponModel.findOne().sort({ couponid: -1 });
        const nextCouponId = maxCouponId ? parseInt(maxCouponId.couponid, 10) + 1 : 1;

        const formattedPlans = plans.map((plan) => ({
            planid: plan.planid,
            planname: plan.planname,
        }));

        const newCoupon = new CouponModel({
            couponid: nextCouponId,
            couponcode: couponcode.trim(),
            couponname: couponname.trim(),
            coupontype: normalizedType,
            couponamount: amount,
            description: description.trim(),
            plans: formattedPlans,
            couponlimittype: limitType,
            couponlimit: parsedLimit,
            status: true,
            showonfrontend: typeof showonfrontend === "boolean" ? showonfrontend : false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newCoupon.save();

        await logAuditEvent(req, {
            action: "Coupon Created",
            category: "Subscriptions",
            description: `Created coupon "${newCoupon.couponname}" (${newCoupon.couponcode}) with amount ${newCoupon.couponamount} (${newCoupon.coupontype})`,
            targetResource: {
                resourceType: "Coupon",
                resourceId: newCoupon.couponid,
                resourceName: newCoupon.couponname,
            },
            changes: {
                after: {
                    code: newCoupon.couponcode,
                    amount: newCoupon.couponamount,
                    type: newCoupon.coupontype,
                },
            },
        });

        return res.status(201).json({ message: "Coupon added successfully", coupon: newCoupon });
    } catch (error) {
        console.log("Error adding coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const findCouponById = async (CouponModel, couponId) => {
    let coupon = await CouponModel.findOne({ _id: couponId });
    if (!coupon) coupon = await CouponModel.findOne({ couponid: couponId });
    return coupon;
};

const getPlanDiscountedPrice = (plan) => {
    const basePrice = Number(plan?.price) || 0;
    if (!plan?.isdiscount) return basePrice;

    const discountValue = Number(plan.discount) || 0;
    const discountType = String(plan.discounttype || "").toLowerCase();

    if (discountType === "percentage") {
        return Math.max(0, basePrice - (basePrice * discountValue) / 100);
    }
    if (discountType === "fixed") {
        return Math.max(0, basePrice - discountValue);
    }
    return basePrice;
};

const validateCouponPayload = (body) => {
    const { couponcode, couponname, coupontype, couponamount, description, plans, showonfrontend, couponlimittype, couponlimit } = body;

    if (!couponcode || !couponname || !coupontype || couponamount == null || !description) {
        return { valid: false, message: "All fields are required" };
    }

    if (!Array.isArray(plans) || plans.length === 0) {
        return { valid: false, message: "At least one plan is required" };
    }

    const normalizedType = coupontype.toLowerCase();
    if (!["fixed", "percentage"].includes(normalizedType)) {
        return { valid: false, message: "All fields are required" };
    }

    const amount = Number(couponamount);
    if (Number.isNaN(amount) || amount < 0) {
        return { valid: false, message: "All fields are required" };
    }

    if (normalizedType === "percentage" && amount > 99) {
        return { valid: false, message: "Coupon amount cannot be greater than 99%" };
    }

    const limitType = (couponlimittype || "unlimited").toLowerCase();
    if (!["limited", "unlimited"].includes(limitType)) {
        return { valid: false, message: "All fields are required" };
    }

    let parsedLimit = null;
    if (limitType === "limited") {
        parsedLimit = Number(couponlimit);
        if (couponlimit == null || couponlimit === "" || Number.isNaN(parsedLimit) || parsedLimit <= 0) {
            return { valid: false, message: "Coupon limit is required" };
        }
    }

    return {
        valid: true,
        data: {
            couponcode: couponcode.trim(),
            couponname: couponname.trim(),
            coupontype: normalizedType,
            couponamount: amount,
            description: description.trim(),
            plans: plans.map((plan) => ({
                planid: plan.planid,
                planname: plan.planname,
            })),
            couponlimittype: limitType,
            couponlimit: parsedLimit,
            showonfrontend: typeof showonfrontend === "boolean" ? showonfrontend : false,
        },
    };
};

const edit_coupon = async (req, res) => {
    try {
        const { couponId } = req.params;
        const CouponModel = Coupon(req.db);
        const coupon = await findCouponById(CouponModel, couponId);

        if (!coupon) return res.status(404).json({ message: "Coupon not found" });

        return res.status(200).json(coupon);
    } catch (error) {
        console.log("Error fetching coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_coupon = async (req, res) => {
    try {
        const { couponId } = req.params;
        const validation = validateCouponPayload(req.body);

        if (!validation.valid) {
            return res.status(400).json({ message: validation.message });
        }

        const CouponModel = Coupon(req.db);
        const coupon = await findCouponById(CouponModel, couponId);

        if (!coupon) return res.status(404).json({ message: "Coupon not found" });

        const existingCoupon = await CouponModel.findOne({
            couponcode: { $regex: new RegExp(`^${validation.data.couponcode}$`, "i") },
            _id: { $ne: coupon._id },
        });

        if (existingCoupon) {
            return res.status(400).json({ message: "Coupon code already exists" });
        }

        coupon.couponcode = validation.data.couponcode;
        coupon.couponname = validation.data.couponname;
        coupon.coupontype = validation.data.coupontype;
        coupon.couponamount = validation.data.couponamount;
        coupon.description = validation.data.description;
        coupon.plans = validation.data.plans;
        coupon.couponlimittype = validation.data.couponlimittype;
        coupon.couponlimit = validation.data.couponlimit;
        if (typeof req.body.status === "boolean") {
            coupon.status = req.body.status;
        }
        if (typeof req.body.showonfrontend === "boolean") {
            coupon.showonfrontend = req.body.showonfrontend;
        } else if (typeof validation.data.showonfrontend === "boolean") {
            coupon.showonfrontend = validation.data.showonfrontend;
        }
        coupon.updatedAt = new Date().toISOString();

        await coupon.save();

        await logAuditEvent(req, {
            action: "Coupon Updated",
            category: "Subscriptions",
            description: `Updated details for coupon "${coupon.couponname}" (${coupon.couponcode})`,
            targetResource: {
                resourceType: "Coupon",
                resourceId: coupon.couponid,
                resourceName: coupon.couponname,
            },
            changes: {
                after: {
                    code: coupon.couponcode,
                    amount: coupon.couponamount,
                    type: coupon.coupontype,
                    status: coupon.status,
                },
            },
        });

        return res.status(200).json(coupon);
    } catch (error) {
        console.log("Error updating coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_coupon_status = async (req, res) => {
    try {
        const { couponId } = req.params;
        const { status } = req.body;

        const CouponModel = Coupon(req.db);
        const coupon = await findCouponById(CouponModel, couponId);

        if (!coupon) return res.status(404).json({ message: "Coupon not found" });

        const oldStatus = coupon.status;
        coupon.status = status;
        coupon.updatedAt = new Date().toISOString();
        await coupon.save();

        await logAuditEvent(req, {
            action: "Coupon Status Changed",
            category: "Subscriptions",
            description: `Toggled status of coupon "${coupon.couponname}" (${coupon.couponcode}) to ${status ? "Active" : "Inactive"}`,
            targetResource: {
                resourceType: "Coupon",
                resourceId: coupon.couponid,
                resourceName: coupon.couponname,
            },
            changes: {
                before: { status: Boolean(oldStatus) },
                after: { status: Boolean(status) },
            },
        });

        return res.status(200).json(coupon);
    } catch (error) {
        console.log("Error updating coupon status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_coupon = async (req, res) => {
    const { couponId } = req.params;
    try {
        const CouponModel = Coupon(req.db);
        const coupon = await CouponModel.findOne({ _id: couponId });

        if (!coupon) return res.status(404).json({ message: "Coupon not found" });

        await CouponModel.deleteOne({ _id: coupon._id });

        await logAuditEvent(req, {
            action: "Coupon Deleted",
            category: "Subscriptions",
            description: `Deleted coupon "${coupon.couponname}" (${coupon.couponcode})`,
            targetResource: {
                resourceType: "Coupon",
                resourceId: coupon.couponid,
                resourceName: coupon.couponname,
            },
        });

        return res.status(200).json({ message: "Coupon deleted successfully" });
    } catch (error) {
        console.log("Error deleting coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * GET /GetCouponsByPlan/:planId
 * planId can be Plan `_id` (ObjectId string) or numeric `planid`.
 * Returns all active coupons for that plan, excluding any coupon where
 * `coupontype === "fixed"` and `couponamount` is greater than the
 * plan's discounted price.
 */
const get_coupons_by_plan = async (req, res) => {
    try {
        const { planId } = req.params;

        const PlanModel = Plan(req.db);
        let plan = null;

        if (!plan) {
            const numericId = Number(planId);
            if (!Number.isNaN(numericId)) {
                plan = await PlanModel.findOne({ planid: numericId });
            }
        }

        if (!plan) {
            return res.status(404).json({ message: "Plan not found" });
        }

        const numericPlanId = plan.planid;
        const planDiscountedPrice = getPlanDiscountedPrice(plan);

        const CouponModel = Coupon(req.db);
        const rawCoupons = await CouponModel.find({
            status: true,
            "plans.planid": numericPlanId,
        }).sort({ updatedAt: -1 });

        const coupons = rawCoupons.filter((c) => {
            if (
                c.couponlimittype === "limited" &&
                Number(c.couponlimit) > 0 &&
                Number(c.usedcount || 0) >= Number(c.couponlimit)
            ) {
                return false;
            }
            if (String(c.coupontype).toLowerCase() !== "fixed") return true;
            const amount = Number(c.couponamount) || 0;
            return amount < planDiscountedPrice;
        });

        return res.status(200).json({ coupons });
    } catch (error) {
        console.log("Error fetching coupons by plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_coupons, add_coupon, edit_coupon, update_coupon, update_coupon_status, delete_coupon, get_coupons_by_plan };