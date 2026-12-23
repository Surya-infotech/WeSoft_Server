const Plan = require("../../../models/AdminPanel/Subscription/plan-model");
const Coupon = require("../../../models/AdminPanel/Subscription/coupon-model");
const Addon = require("../../../models/AdminPanel/Subscription/addon-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const Currency = require("../../../models/AdminPanel/System/Setting/currency-model");
const PaymentGateway = require("../../../models/AdminPanel/System/Setting/paymentgateway-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");
const { decryptSecret } = require("../../../utils/cryptoSecretHelper");

const get_plans = async (req, res) => {
    try {
        const PlanModel = Plan(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);
        const PaymentGatewayModel = PaymentGateway(req.db);

        // Get paginated plans with backward compatibility
        const result = await paginateQuery(PlanModel, req.query, {
            searchFields: ['planname', 'plantype', 'description'],
            defaultSort: { sortorder: 1, updatedAt: -1 },
        });

        // Get misc setting for currencyid
        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        const gatewayDoc = await PaymentGatewayModel.findOne();
        const razorpayActive = Boolean(
            gatewayDoc?.razorpay?.status &&
            gatewayDoc?.razorpay?.razorpay_key_id &&
            gatewayDoc?.razorpay?.razorpay_key_id.trim()
        );
        const paypalActive = Boolean(
            gatewayDoc?.paypal?.status &&
            gatewayDoc?.paypal?.paypal_client_id &&
            gatewayDoc?.paypal?.paypal_client_id.trim()
        );
        const stripeSecretPlain = decryptSecret(gatewayDoc?.stripe?.stripe_secret_key || "");
        const stripeActive = Boolean(
            gatewayDoc?.stripe?.status &&
            ((gatewayDoc?.stripe?.stripe_publishable_key && gatewayDoc?.stripe?.stripe_publishable_key.trim()) ||
             stripeSecretPlain)
        );

        const response = {
            plans: result.data || [],
            totalRecords: result.isPaginated ? result.totalRecords : undefined,
            totalPages: result.isPaginated ? result.totalPages : undefined,
            currentPage: result.isPaginated ? result.currentPage : undefined,
            pageSize: result.isPaginated ? result.pageSize : undefined,
            yearlydiscount: miscSetting ? (miscSetting.yearlydiscount || "") : "",
            yearlydiscounttype: miscSetting ? (miscSetting.yearlydiscounttype || "percentage") : "percentage",
            paymentGateways: {
                razorpay: razorpayActive,
                paypal: paypalActive,
                stripe: stripeActive,
            },
            currency: currencyDetails ? {
                currencyid: currencyDetails.currencyid,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                decimal: currencyDetails.decimal
            } : null
        };

        return res.status(200).json(response);
    } catch (error) {
        console.log("Error fetching plans:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_plans_landingpage = async (req, res) => {
    try {
        const PlanModel = Plan(req.db);
        const AddonModel = Addon(req.db);
        const MiscSettingModel = MiscSetting(req.db);
        const CurrencyModel = Currency(req.db);

        // Get plans and addons
        const plans = await PlanModel.find({ status: true }).sort({ sortorder: 1, updatedAt: -1 });
        const addons = await AddonModel.find({ status: true }).sort({ updatedAt: -1 });

        // Get misc setting for currencyid
        const miscSetting = await MiscSettingModel.findOne();
        let currencyDetails = null;

        if (miscSetting && miscSetting.currencyid) {
            // Get currency details using currencyid
            currencyDetails = await CurrencyModel.findOne({ currencyid: miscSetting.currencyid });
        }

        // Prepare response with currency details
        const response = {
            plans: plans,
            addons: addons,
            yearlydiscount: miscSetting ? (miscSetting.yearlydiscount || "") : "",
            yearlydiscounttype: miscSetting ? (miscSetting.yearlydiscounttype || "percentage") : "percentage",
            currency: currencyDetails ? {
                currencyid: currencyDetails.currencyid,
                currency: currencyDetails.currency,
                currencysymbol: currencyDetails.currencysymbol,
                currencyposition: currencyDetails.currencyposition,
                thousandseparator: currencyDetails.thousandseparator,
                decimalseparator: currencyDetails.decimalseparator,
                decimal: currencyDetails.decimal
            } : null
        };

        return res.status(200).json(response);
    } catch (error) {
        console.log("Error fetching plans:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_plan = async (req, res) => {
    try {
        const { planname, plantype, duration, durationvalue, price, discountEnabled, discountType, discount, planLimits, taxdetails, planaccess, ismostpopular, modules, sortorder } = req.body;

        if (!plantype) return res.status(400).json({ message: "Plan type is required" });

        // Duration and durationvalue are required only when plantype is Paid
        if (plantype.toLowerCase() === "paid") {
            if (!duration) return res.status(400).json({ message: "Duration Type is required for paid plans" });
            if (durationvalue == null) return res.status(400).json({ message: "Duration value is required for paid plans" });
        }

        const PlanModel = Plan(req.db);

        // Check if plan name with same duration already exists (if provided)
        if (planname) {
            const existingPlan = await PlanModel.findOne({ planname, duration });
            if (existingPlan) return res.status(400).json({ message: "Plan name with same duration already exists" });
        }

        // Check if free plan already exists
        if (plantype.toLowerCase() === "free") {
            const existingFreePlan = await PlanModel.findOne({ plantype: { $regex: /^free$/i } });
            if (existingFreePlan) return res.status(400).json({ message: "Free plan already exists. Only one free plan is allowed" });
        }

        // Check if limited plan already exists
        if (plantype.toLowerCase() === "limited") {
            const existingLimitedPlan = await PlanModel.findOne({ plantype: { $regex: /^limited$/i } });
            if (existingLimitedPlan) return res.status(400).json({ message: "Limited plan already exists. Only one limited plan is allowed" });
        }

        // Get the next plan ID
        const maxPlanId = await PlanModel.findOne().sort({ planid: -1 });
        const nextPlanId = maxPlanId ? parseInt(maxPlanId.planid) + 1 : 1;

        // Validate discount if discount is enabled
        if (discountEnabled && (!discountType || discount == null)) return res.status(400).json({ message: "Discount type and discount value are required when discount is enabled" });

        const newPlan = new PlanModel({
            planid: nextPlanId,
            planname: planname || null,
            plantype,
            duration,
            durationvalue,
            price: price || null,
            isdiscount: discountEnabled || false,
            discounttype: discountEnabled ? discountType : null,
            discount: discountEnabled ? discount : null,
            planlimits: planLimits || [],
            taxes: taxdetails || [],
            planaccess: planaccess.toLowerCase(),
            ismostpopular: ismostpopular || false,
            modules: modules || {},
            sortorder: sortorder != null && sortorder !== "" ? Number(sortorder) : 0,
            status: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        await newPlan.save();

        await logAuditEvent(req, {
            action: "Plan Created",
            category: "Subscriptions",
            description: `Created new ${newPlan.plantype} plan "${newPlan.planname || 'Unnamed'}" with price ${newPlan.price ?? 0}`,
            targetResource: {
                resourceType: "Plan",
                resourceId: newPlan.planid,
                resourceName: newPlan.planname || `Plan #${newPlan.planid}`,
            },
            changes: {
                after: {
                    planname: newPlan.planname,
                    plantype: newPlan.plantype,
                    price: newPlan.price,
                    duration: newPlan.duration,
                    planaccess: newPlan.planaccess,
                },
            },
        });

        return res.status(201).json({ message: "Plan added successfully", plan: newPlan });
    } catch (error) {
        console.log("Error adding plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_plan = async (req, res) => {
    const { planId } = req.params;
    try {
        const PlanModel = Plan(req.db);

        // Try to find plan by _id first, then by planid
        let plan = await PlanModel.findOne({ _id: planId });

        if (!plan) plan = await PlanModel.findOne({ planid: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        return res.status(200).json(plan);
    } catch (error) {
        console.log("Error fetching Plan by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_plan_status = async (req, res) => {
    try {
        const { planId } = req.params;
        const { status } = req.body;

        const PlanModel = Plan(req.db);

        // Try to find plan by _id first, then by planid
        let plan = await PlanModel.findOne({ _id: planId });

        if (!plan) plan = await PlanModel.findOne({ planid: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        const oldStatus = plan.status;
        plan.status = status;
        plan.updatedAt = new Date().toISOString();
        await plan.save();

        await logAuditEvent(req, {
            action: "Plan Status Changed",
            category: "Subscriptions",
            description: `Toggled status of plan "${plan.planname || plan.planid}" to ${status ? "Active" : "Inactive"}`,
            targetResource: {
                resourceType: "Plan",
                resourceId: plan.planid,
                resourceName: plan.planname || `Plan #${plan.planid}`,
            },
            changes: {
                before: { status: Boolean(oldStatus) },
                after: { status: Boolean(status) },
            },
        });

        return res.status(200).json(plan);
    } catch (error) {
        console.log("Error updating Plan status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_plan = async (req, res) => {
    try {
        const { planId } = req.params;
        const { planname, plantype, duration, durationvalue, price, discountEnabled, discountType, discount, planLimits, taxdetails, status, planaccess, ismostpopular, modules, sortorder } = req.body;

        if (!plantype) return res.status(400).json({ message: "Plan type is required" });

        // Duration and durationvalue are required only when plantype is Paid
        if (plantype.toLowerCase() === "paid") {
            if (!duration) return res.status(400).json({ message: "Duration Type is required for paid plans" });
            if (durationvalue == null) return res.status(400).json({ message: "Duration value is required for paid plans" });
        }

        const PlanModel = Plan(req.db);

        // Check if plan exists
        let plan = await PlanModel.findOne({ _id: planId });

        if (!plan) plan = await PlanModel.findOne({ planid: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        // Check if plan name with same duration already exists for another plan
        if (planname) {
            const existingPlan = await PlanModel.findOne({ planname, duration, _id: { $ne: plan._id } });
            if (existingPlan) return res.status(400).json({ message: "Plan name with same duration already exists" });
        }

        // Check if updating to free plan and another free plan already exists
        const updatedPlantype = plantype || plan.plantype;

        // Check if updating to free plan and another free plan already exists
        if (updatedPlantype.toLowerCase() === "free") {
            const existingFreePlan = await PlanModel.findOne({
                plantype: { $regex: /^free$/i },
                _id: { $ne: plan._id }
            });
            if (existingFreePlan) return res.status(400).json({ message: "Free plan already exists. Only one free plan is allowed" });
        }

        // Check if updating to limited plan and another limited plan already exists
        if (updatedPlantype.toLowerCase() === "limited") {
            const existingLimitedPlan = await PlanModel.findOne({
                plantype: { $regex: /^limited$/i },
                _id: { $ne: plan._id }
            });
            if (existingLimitedPlan) return res.status(400).json({ message: "Limited plan already exists. Only one limited plan is allowed" });
        }

        // Validate discount if discount is enabled
        if (discountEnabled && (!discountType || discount == null)) return res.status(400).json({ message: "Discount type and discount value are required when discount is enabled" });

        const oldPrice = plan.price;
        const isPriceChanged = price !== undefined && Number(price) !== Number(oldPrice);

        // Update plan
        plan.planname = planname !== undefined ? planname : plan.planname;
        plan.plantype = plantype;
        plan.duration = duration;
        plan.durationvalue = durationvalue;
        plan.price = price !== undefined ? price : plan.price;
        plan.isdiscount = discountEnabled !== undefined ? discountEnabled : plan.isdiscount;
        plan.discounttype = discountEnabled ? discountType : null;
        plan.discount = discountEnabled ? discount : null;
        plan.planlimits = planLimits !== undefined ? planLimits : plan.planlimits;
        plan.taxes = taxdetails !== undefined ? taxdetails : plan.taxes;
        plan.planaccess = planaccess !== undefined ? planaccess.toLowerCase() : plan.planaccess;
        plan.ismostpopular = ismostpopular !== undefined ? ismostpopular : plan.ismostpopular;
        plan.modules = modules !== undefined ? modules : plan.modules;
        plan.sortorder = sortorder !== undefined ? (sortorder !== "" ? Number(sortorder) : 0) : plan.sortorder;
        plan.status = status !== undefined ? status : plan.status;
        plan.updatedAt = new Date().toISOString();

        await plan.save();

        await logAuditEvent(req, {
            action: isPriceChanged ? "Plan Price Changed" : "Plan Updated",
            category: "Subscriptions",
            description: isPriceChanged
                ? `Updated price of plan "${plan.planname || plan.planid}" from ${oldPrice} to ${plan.price}`
                : `Updated configuration of plan "${plan.planname || plan.planid}"`,
            targetResource: {
                resourceType: "Plan",
                resourceId: plan.planid,
                resourceName: plan.planname || `Plan #${plan.planid}`,
            },
            changes: {
                before: { price: oldPrice },
                after: { price: plan.price, plantype: plan.plantype, status: plan.status },
            },
        });

        return res.status(200).json(plan);
    } catch (error) {
        console.log("Error updating Plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_plan = async (req, res) => {
    const { planId } = req.params;
    try {
        const PlanModel = Plan(req.db);

        let plan = await PlanModel.findOne({ _id: planId });
        if (!plan) plan = await PlanModel.findOne({ planid: planId });
        if (!plan) return res.status(404).json({ message: "Plan not found" });

        const deletedPlanId = plan.planid;
        const nowIso = new Date().toISOString();
        const CouponModel = Coupon(req.db);

        await CouponModel.updateMany(
            { "plans.planid": deletedPlanId },
            { $pull: { plans: { planid: deletedPlanId } }, $set: { updatedAt: nowIso } }
        );

        await CouponModel.deleteMany({ plans: { $size: 0 } });

        await PlanModel.deleteOne({ _id: plan._id });

        await logAuditEvent(req, {
            action: "Plan Deleted",
            category: "Subscriptions",
            description: `Permanently deleted plan "${plan.planname || deletedPlanId}" (#${deletedPlanId})`,
            targetResource: {
                resourceType: "Plan",
                resourceId: deletedPlanId,
                resourceName: plan.planname || `Plan #${deletedPlanId}`,
            },
        });

        return res.status(200).json({ message: "Plan deleted successfully" });
    } catch (error) {
        console.log("Error deleting Plan:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_plans, get_plans_landingpage, add_plan, edit_plan, update_plan_status, update_plan, delete_plan };