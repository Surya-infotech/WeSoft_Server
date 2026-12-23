const moment = require("moment-timezone");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const orderCouponSchema = require("../../../models/Owner/Marketing/coupon-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const {
    resolveAdminConnection,
    isOwnerModuleEnabled,
} = require("../../../utils/subscriptionModuleHelper");
const {
    normalizeCouponCode,
    normalizeChannelName,
    getCouponActivationBlocker,
    deactivateExpiredOrExhaustedCoupons,
    validateAndComputeCoupon,
    getAvailableCouponsForContext,
} = require("../../../utils/couponValidator");

const VALID_CHANNELS = new Set(["website", "user_app", "pos", "employee_app"]);
const isValidObjectIdString = (val) => /^[0-9a-fA-F]{24}$/.test(String(val || "").trim());

const buildIdOrNumericQuery = (idParam, numericField) => {
    if (isValidObjectIdString(idParam)) {
        return { _id: String(idParam).trim() };
    }
    const numVal = Number(idParam);
    if (Number.isFinite(numVal)) {
        return { [numericField]: numVal };
    }
    return null;
};

/**
 * Resolves Owner record, verifies `modules.coupon` entitlement, and opens tenant DB connection.
 */
const resolveOwnerContext = async (req, ownerIdParam, requireModule = true) => {
    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }

    const ownerQuery = buildIdOrNumericQuery(ownerIdParam, "ownerid");
    if (!ownerQuery) {
        return { errorStatus: 400, errorMessage: "Invalid owner ID." };
    }

    const OwnerModel = Owner(adminDb);
    const owner = await OwnerModel.findOne(ownerQuery);
    if (!owner) {
        return { errorStatus: 404, errorMessage: "Owner not found." };
    }
    if (!owner.dbName) {
        return { errorStatus: 400, errorMessage: "Database not found for this owner." };
    }

    if (requireModule) {
        const hasModule = await isOwnerModuleEnabled(adminDb, owner.ownerid, "coupon");
        if (!hasModule) {
            return {
                errorStatus: 403,
                errorMessage: "Coupon module is not enabled in your active subscription plan.",
            };
        }
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    return { adminDb, owner, ownerDbConnection };
};

/**
 * Resolves a manager's assigned branchid when authenticated as a branch Manager.
 */
const resolveManagerBranchScope = (req) => {
    if (!req.user) return null;
    const role = String(req.user.role || req.userType || "").toLowerCase();
    const isOwner = Boolean(req.user.ownerfirstname != null) || (req.user.employeeid == null && (role === "owner" || role === "admin"));
    if (!isOwner && role.includes("manager") && req.user.branchid != null) {
        return Number(req.user.branchid);
    }
    return null;
};

/**
 * Resolves the owner's configured IANA timezone from MiscSetting (defaults to "UTC").
 */
const getOwnerTimeZone = async (ownerDbConnection, ownerId) => {
    const MiscSettingModel =
        ownerDbConnection.models.MiscSetting ||
        ownerDbConnection.model("MiscSetting", MiscSetting);
    const miscSetting = await MiscSettingModel.findOne({ ownerid: ownerId }).lean();
    const rawTz = String(miscSetting?.timeZone || "UTC").trim();
    return {
        miscSetting,
        timeZone: moment.tz.zone(rawTz) ? rawTz : "UTC",
    };
};

/**
 * Validates business, branches, dates, and numeric bounds for coupon payloads.
 */
const validateCouponPayload = async ({ ownerDbConnection, body, existingCoupon = null, managerBranchId = null }) => {
    const businessid = Number(body.businessid ?? existingCoupon?.businessid);
    if (!Number.isFinite(businessid)) {
        return { error: "Valid businessid is required." };
    }

    const BusinessModel =
        ownerDbConnection.models.Business ||
        ownerDbConnection.model("Business", Business);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branches", Branch);

    const business = await BusinessModel.findOne({ businessid }).lean();
    if (!business) {
        return { error: "Selected business was not found." };
    }

    const couponcode = normalizeCouponCode(body.couponcode ?? existingCoupon?.couponcode);
    if (!couponcode || couponcode.length < 2) {
        return { error: "Coupon code is required (minimum 2 characters)." };
    }
    if (!/^[A-Z0-9_-]+$/.test(couponcode)) {
        return { error: "Coupon code can only contain letters, numbers, hyphens (-), and underscores (_)." };
    }

    const couponname = String(body.couponname ?? existingCoupon?.couponname ?? "").trim();
    if (!couponname) {
        return { error: "Coupon name is required." };
    }

    const couponLevel = String(body.couponLevel ?? existingCoupon?.couponLevel ?? "business").toLowerCase();
    if (!["business", "branch"].includes(couponLevel)) {
        return { error: "couponLevel must be 'business' or 'branch'." };
    }

    const businessBranches = await BranchModel.find({ businessid }).lean();
    let branchids = [];

    if (couponLevel === "branch") {
        const rawBranchIds = Array.isArray(body.branchids)
            ? body.branchids
            : (existingCoupon?.branchids || []);
        branchids = [...new Set(rawBranchIds.map((id) => Number(id)).filter(Number.isFinite))];
        if (branchids.length === 0) {
            return { error: "Please select at least one branch for a branch-level coupon." };
        }
        const businessBranchMap = new Map(businessBranches.map((b) => [Number(b.branchid), b]));
        const missingBranch = branchids.find((id) => !businessBranchMap.has(id));
        if (missingBranch !== undefined) {
            return { error: `Branch ID ${missingBranch} does not belong to the selected business.` };
        }
        if (managerBranchId !== null && branchids.some((id) => Number(id) !== managerBranchId)) {
            return { error: "Managers can only create or modify coupons targeting their assigned branch." };
        }
    } else if (managerBranchId !== null) {
        return { error: "Managers can only manage branch-level coupons for their assigned branch." };
    }

    const discounttype = String(body.discounttype ?? existingCoupon?.discounttype ?? "percentage").toLowerCase();
    if (!["percentage", "fixed"].includes(discounttype)) {
        return { error: "discounttype must be 'percentage' or 'fixed'." };
    }

    const discountvalue = Number(body.discountvalue ?? existingCoupon?.discountvalue);
    if (!Number.isFinite(discountvalue) || discountvalue <= 0) {
        return { error: "Discount value must be greater than 0." };
    }
    if (discounttype === "percentage" && discountvalue > 100) {
        return { error: "Percentage discount cannot exceed 100%." };
    }

    const maxdiscountamount = Number(body.maxdiscountamount ?? existingCoupon?.maxdiscountamount ?? 0);
    if (!Number.isFinite(maxdiscountamount) || maxdiscountamount < 0) {
        return { error: "Maximum discount amount cannot be negative." };
    }

    const minorderamount = Number(body.minorderamount ?? existingCoupon?.minorderamount ?? 0);
    if (!Number.isFinite(minorderamount) || minorderamount < 0) {
        return { error: "Minimum order amount cannot be negative." };
    }

    const startDate = String(body.startDate ?? existingCoupon?.startDate ?? "").trim();
    const endDate = String(body.endDate ?? existingCoupon?.endDate ?? "").trim();
    if (!startDate || !endDate) {
        return { error: "Start date and end date are required." };
    }
    const startMoment = moment(startDate);
    const endMoment = moment(endDate);
    if (!startMoment.isValid() || !endMoment.isValid()) {
        return { error: "Invalid start date or end date format." };
    }
    if (endMoment.isBefore(startMoment)) {
        return { error: "End date must be on or after start date." };
    }

    const usageLimitType = String(body.usageLimitType ?? existingCoupon?.usageLimitType ?? "unlimited").toLowerCase();
    if (!["unlimited", "limited"].includes(usageLimitType)) {
        return { error: "usageLimitType must be 'unlimited' or 'limited'." };
    }
    const usageLimit = usageLimitType === "limited"
        ? Number(body.usageLimit ?? existingCoupon?.usageLimit ?? 0)
        : 0;
    if (usageLimitType === "limited" && (!Number.isInteger(usageLimit) || usageLimit < 1)) {
        return { error: "Total usage limit must be a whole integer of at least 1 when limited." };
    }

    const perCustomerLimit = Number(body.perCustomerLimit ?? existingCoupon?.perCustomerLimit ?? 1);
    if (!Number.isInteger(perCustomerLimit) || perCustomerLimit < 0) {
        return { error: "Per-customer usage limit must be a non-negative whole integer." };
    }

    const rawChannels = Array.isArray(body.channels)
        ? body.channels
        : (existingCoupon?.channels || []);
    const channels = [...new Set(rawChannels.map(normalizeChannelName).filter((c) => VALID_CHANNELS.has(c)))];

    const rawOrderTypes = Array.isArray(body.ordertypes)
        ? body.ordertypes
        : (existingCoupon?.ordertypes || []);
    const ordertypes = [...new Set(rawOrderTypes.map((ot) => String(ot || "").trim()).filter(Boolean))];

    const eligibility = String(body.eligibility ?? existingCoupon?.eligibility ?? "all").trim().toLowerCase();
    if (!["all", "members_only"].includes(eligibility)) {
        return { error: "eligibility must be 'all' or 'members_only'." };
    }
    const rawPlanIds = Array.isArray(body.allowedMembershipPlanIds)
        ? body.allowedMembershipPlanIds
        : (existingCoupon?.allowedMembershipPlanIds || []);
    const allowedMembershipPlanIds = eligibility === "members_only"
        ? [...new Set(rawPlanIds.map((id) => Number(id)).filter(Number.isFinite))]
        : [];

    return {
        data: {
            businessid,
            businessname: business.businessname || "",
            couponcode,
            couponname,
            description: String(body.description ?? existingCoupon?.description ?? "").trim(),
            couponLevel,
            branchids,
            ordertypes,
            channels,
            discounttype,
            discountvalue,
            maxdiscountamount: discounttype === "percentage" ? maxdiscountamount : 0,
            minorderamount,
            startDate,
            endDate,
            usageLimitType,
            usageLimit,
            perCustomerLimit,
            eligibility,
            allowedMembershipPlanIds,
            showOnFrontend:
                body.showOnFrontend !== undefined
                    ? Boolean(body.showOnFrontend)
                    : (existingCoupon?.showOnFrontend ?? true),
            status:
                body.status !== undefined
                    ? Boolean(body.status)
                    : (existingCoupon?.status ?? true),
        },
    };
};

/**
 * GET /Owner/Marketing/GetAllCoupons/:ownerId
 */
const get_all_coupons = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { businessid, branchid, status, search } = req.query;

        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { owner, ownerDbConnection } = ctx;

        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", orderCouponSchema);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const BusinessModel =
            ownerDbConnection.models.Business ||
            ownerDbConnection.model("Business", Business);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSetting);

        const [miscSetting, branches, businesses] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.find({}).select("branchid branchname businessid").lean(),
            BusinessModel.find({}).select("businessid businessname").lean(),
        ]);

        const rawTz = String(miscSetting?.timeZone || "UTC").trim();
        const timeZone = moment.tz.zone(rawTz) ? rawTz : "UTC";
        const dateFormat = miscSetting?.dateFormat || "YYYY-MM-DD";
        const timeFormat = miscSetting?.timeFormat || "hh:mm A";
        const managerBranchId = resolveManagerBranchScope(req);

        await deactivateExpiredOrExhaustedCoupons(OrderCouponModel, timeZone);

        const filter = {};
        if (businessid !== undefined && businessid !== "" && businessid !== "all") {
            filter.businessid = Number(businessid);
        }
        if (status !== undefined && status !== "" && status !== "all") {
            filter.status = status === "true" || status === true;
        }
        if (search && String(search).trim()) {
            const regex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            filter.$or = [{ couponcode: regex }, { couponname: regex }, { description: regex }];
        }

        const effectiveBranchFilter = managerBranchId !== null
            ? managerBranchId
            : (branchid !== undefined && branchid !== "" && branchid !== "all" ? Number(branchid) : null);

        if (effectiveBranchFilter !== null && Number.isFinite(effectiveBranchFilter)) {
            filter.$and = [
                ...(filter.$and || []),
                {
                    $or: [
                        { couponLevel: "business" },
                        { couponLevel: "branch", branchids: effectiveBranchFilter },
                    ],
                },
            ];
        }

        const coupons = await OrderCouponModel.find(filter)
            .select("-redemptionLogs")
            .sort({ createdAt: -1 })
            .lean();

        const branchMap = new Map(branches.map((b) => [Number(b.branchid), b]));
        const businessMap = new Map(businesses.map((b) => [Number(b.businessid), b]));

        const formatDateOnly = (dateStr) => {
            if (!dateStr) return "";
            const trimmed = String(dateStr).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
                const m = moment.tz(trimmed, "YYYY-MM-DD", true, timeZone);
                return m.isValid() ? m.format(dateFormat) : trimmed;
            }
            const m = moment(trimmed);
            return m.isValid() ? m.tz(timeZone).format(dateFormat) : trimmed;
        };

        const formatDateTime = (dateStr) => {
            if (!dateStr) return "";
            const m = moment(dateStr);
            return m.isValid() ? m.tz(timeZone).format(`${dateFormat} ${timeFormat}`) : String(dateStr);
        };

        const enriched = coupons.map((c) => {
            const biz = businessMap.get(Number(c.businessid));
            const branchDetails = (c.branchids || [])
                .map((id) => branchMap.get(Number(id)))
                .filter(Boolean)
                .map((b) => ({
                    branchid: b.branchid,
                    branchname: b.branchname,
                }));

            return {
                ...c,
                businessname: c.businessname || biz?.businessname || "",
                branchDetails,
                startDateFormatted: formatDateOnly(c.startDate),
                endDateFormatted: formatDateOnly(c.endDate),
                createdAtFormatted: formatDateTime(c.createdAt),
                updatedAtFormatted: formatDateTime(c.updatedAt),
            };
        });

        return res.status(200).json({
            coupons: enriched,
            totalCount: enriched.length,
            timeZone,
        });
    } catch (error) {
        console.error("Error fetching coupons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * POST /Owner/Marketing/AddCoupon/:ownerId
 */
const add_coupon = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { owner, ownerDbConnection } = ctx;

        const managerBranchId = resolveManagerBranchScope(req);
        const validation = await validateCouponPayload({
            ownerDbConnection,
            body: req.body,
            managerBranchId,
        });
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", orderCouponSchema);

        const duplicate = await OrderCouponModel.findOne({
            couponcode: validation.data.couponcode,
        }).lean();
        if (duplicate) {
            return res.status(400).json({ message: `Coupon code "${validation.data.couponcode}" already exists.` });
        }

        const lastCoupon = await OrderCouponModel.findOne({}).sort({ couponid: -1 }).select("couponid").lean();
        const nextCouponId = lastCoupon?.couponid ? Number(lastCoupon.couponid) + 1 : 1;
        const nowIso = new Date().toISOString();

        const { timeZone } = await getOwnerTimeZone(ownerDbConnection, owner.ownerid);
        const blocker = getCouponActivationBlocker(validation.data, timeZone);

        const createdCoupon = await new OrderCouponModel({
            ownerid: owner.ownerid,
            couponid: nextCouponId,
            ...validation.data,
            status: blocker.blocked ? false : validation.data.status,
            usedCount: 0,
            redemptionLogs: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        }).save();

        return res.status(201).json({
            message: "Coupon created successfully.",
            coupon: createdCoupon,
        });
    } catch (error) {
        console.error("Error adding coupon:", error);
        if (error?.code === 11000) {
            return res.status(400).json({ message: "Coupon code already exists." });
        }
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * PUT /Owner/Marketing/UpdateCoupon/:ownerId/:couponId
 */
const update_coupon = async (req, res) => {
    try {
        const { ownerId, couponId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { ownerDbConnection } = ctx;

        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", orderCouponSchema);

        const couponQuery = buildIdOrNumericQuery(couponId, "couponid");
        if (!couponQuery) {
            return res.status(400).json({ message: "Invalid coupon ID." });
        }

        const existingCoupon = await OrderCouponModel.findOne(couponQuery);
        if (!existingCoupon) {
            return res.status(404).json({ message: "Coupon not found." });
        }

        const managerBranchId = resolveManagerBranchScope(req);
        if (
            managerBranchId !== null &&
            (existingCoupon.couponLevel !== "branch" ||
                !(existingCoupon.branchids || []).map(Number).includes(managerBranchId))
        ) {
            return res.status(403).json({ message: "You do not have permission to edit this coupon." });
        }

        const validation = await validateCouponPayload({
            ownerDbConnection,
            body: req.body,
            existingCoupon,
            managerBranchId,
        });
        if (validation.error) {
            return res.status(400).json({ message: validation.error });
        }

        const duplicate = await OrderCouponModel.findOne({
            _id: { $ne: existingCoupon._id },
            couponcode: validation.data.couponcode,
        }).lean();
        if (duplicate) {
            return res.status(400).json({ message: `Coupon code "${validation.data.couponcode}" already exists.` });
        }

        if (validation.data.status === true) {
            const { timeZone } = await getOwnerTimeZone(ownerDbConnection, ctx.owner.ownerid);
            const blocker = getCouponActivationBlocker(
                {
                    startDate: validation.data.startDate,
                    endDate: validation.data.endDate,
                    usageLimitType: validation.data.usageLimitType,
                    usageLimit: validation.data.usageLimit,
                    usedCount: existingCoupon.usedCount || 0,
                },
                timeZone
            );
            if (blocker.blocked) {
                return res.status(400).json({
                    message: blocker.message,
                    code: blocker.reason,
                });
            }
        }

        Object.assign(existingCoupon, validation.data, {
            updatedAt: new Date().toISOString(),
        });

        await existingCoupon.save();

        return res.status(200).json({
            message: "Coupon updated successfully.",
            coupon: existingCoupon,
        });
    } catch (error) {
        console.error("Error updating coupon:", error);
        if (error?.code === 11000) {
            return res.status(400).json({ message: "Coupon code already exists." });
        }
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * PATCH /Owner/Marketing/ToggleCouponStatus/:ownerId/:couponId
 */
const toggle_coupon_status = async (req, res) => {
    try {
        const { ownerId, couponId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { ownerDbConnection } = ctx;

        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", orderCouponSchema);

        const couponQuery = buildIdOrNumericQuery(couponId, "couponid");
        if (!couponQuery) {
            return res.status(400).json({ message: "Invalid coupon ID." });
        }

        const coupon = await OrderCouponModel.findOne(couponQuery);
        if (!coupon) {
            return res.status(404).json({ message: "Coupon not found." });
        }

        const managerBranchId = resolveManagerBranchScope(req);
        if (
            managerBranchId !== null &&
            (coupon.couponLevel !== "branch" ||
                !(coupon.branchids || []).map(Number).includes(managerBranchId))
        ) {
            return res.status(403).json({ message: "You do not have permission to update this coupon." });
        }

        const nextStatus = req.body?.status !== undefined ? Boolean(req.body.status) : !coupon.status;
        if (nextStatus === true) {
            const { timeZone } = await getOwnerTimeZone(ownerDbConnection, ctx.owner.ownerid);
            const blocker = getCouponActivationBlocker(coupon, timeZone);
            if (blocker.blocked) {
                if (coupon.status !== false) {
                    coupon.status = false;
                    coupon.updatedAt = new Date().toISOString();
                    await coupon.save();
                }
                return res.status(400).json({
                    message: blocker.message,
                    code: blocker.reason,
                });
            }
        }

        coupon.status = nextStatus;
        coupon.updatedAt = new Date().toISOString();
        await coupon.save();

        return res.status(200).json({
            message: `Coupon ${coupon.status ? "activated" : "deactivated"} successfully.`,
            coupon,
        });
    } catch (error) {
        console.error("Error toggling coupon status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * DELETE /Owner/Marketing/DeleteCoupon/:ownerId/:couponId
 */
const delete_coupon = async (req, res) => {
    try {
        const { ownerId, couponId } = req.params;
        const ctx = await resolveOwnerContext(req, ownerId, true);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { ownerDbConnection } = ctx;

        const OrderCouponModel =
            ownerDbConnection.models.OrderCoupon ||
            ownerDbConnection.model("OrderCoupon", orderCouponSchema);

        const couponQuery = buildIdOrNumericQuery(couponId, "couponid");
        if (!couponQuery) {
            return res.status(400).json({ message: "Invalid coupon ID." });
        }

        const existingCoupon = await OrderCouponModel.findOne(couponQuery);
        if (!existingCoupon) {
            return res.status(404).json({ message: "Coupon not found." });
        }

        const managerBranchId = resolveManagerBranchScope(req);
        if (
            managerBranchId !== null &&
            (existingCoupon.couponLevel !== "branch" ||
                !(existingCoupon.branchids || []).map(Number).includes(managerBranchId))
        ) {
            return res.status(403).json({ message: "You do not have permission to delete this coupon." });
        }

        await OrderCouponModel.deleteOne({ _id: existingCoupon._id });
        return res.status(200).json({ message: "Coupon deleted successfully." });
    } catch (error) {
        console.error("Error deleting coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Shared handler for listing/validating coupons on POS / Owner routes.
 */
const get_branch_coupons_pos = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const defaultChannel = String(req.originalUrl || "").startsWith("/Employee") ? "employee_app" : "pos";
        const { ordertype = "", customerid = null, phone = "", channel = defaultChannel } = req.query;
        const subtotalprice = req.query.subtotalprice ?? req.query.subtotal ?? req.query.subTotal ?? 0;

        const ctx = await resolveOwnerContext(req, ownerId, false);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { adminDb, owner, ownerDbConnection } = ctx;

        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSetting);

        const branchQuery = buildIdOrNumericQuery(branchId, "branchid");
        if (!branchQuery) {
            return res.status(400).json({ message: "Invalid branch ID." });
        }
        const [branchData, miscSetting] = await Promise.all([
            BranchModel.findOne(branchQuery).lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);

        if (!branchData) {
            return res.status(404).json({ message: "Branch not found." });
        }

        const result = await getAvailableCouponsForContext({
            ownerDbConnection,
            adminDb,
            ownerId: owner.ownerid,
            businessId: branchData.businessid,
            branchId: branchData.branchid,
            branchCurrency: branchData.currency || "",
            branchCurrencySymbol: branchData.currencysymbol || "",
            currencyConfig: branchData,
            orderType: ordertype,
            channel,
            subtotalprice: Number(subtotalprice) || 0,
            customerId: customerid,
            customerPhone: phone,
            timeZone: miscSetting?.timeZone || "UTC",
            decimalPlaces: branchData.decimal ?? 2,
        });

        return res.status(200).json({
            enabled: result.enabled,
            coupons: result.coupons,
        });
    } catch (error) {
        console.error("Error fetching POS branch coupons:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const validate_coupon_pos = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const defaultChannel = String(req.originalUrl || "").startsWith("/Employee") ? "employee_app" : "pos";
        const {
            couponcode,
            couponCode,
            ordertype = "",
            customerid = null,
            phone = "",
            channel = defaultChannel,
            excludeOrderId = null,
        } = req.body;
        const subtotalprice = req.body.subtotalprice ?? req.body.subtotal ?? req.body.subTotal ?? 0;

        const ctx = await resolveOwnerContext(req, ownerId, false);
        if (ctx.errorStatus) {
            return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });
        }
        const { adminDb, owner, ownerDbConnection } = ctx;

        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSetting);

        const branchQuery = buildIdOrNumericQuery(branchId, "branchid");
        if (!branchQuery) {
            return res.status(400).json({ message: "Invalid branch ID." });
        }
        const [branchData, miscSetting] = await Promise.all([
            BranchModel.findOne(branchQuery).lean(),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);

        if (!branchData) {
            return res.status(404).json({ message: "Branch not found." });
        }

        const validation = await validateAndComputeCoupon({
            ownerDbConnection,
            adminDb,
            ownerId: owner.ownerid,
            couponCode: couponcode ?? couponCode,
            businessId: branchData.businessid,
            branchId: branchData.branchid,
            branchCurrency: branchData.currency || "",
            branchCurrencySymbol: branchData.currencysymbol || "",
            currencyConfig: branchData,
            orderType: ordertype,
            channel,
            subtotalprice: Number(subtotalprice) || 0,
            customerId: customerid,
            customerPhone: phone,
            timeZone: miscSetting?.timeZone || "UTC",
            decimalPlaces: branchData.decimal ?? 2,
            excludeOrderId,
        });

        if (!validation.valid) {
            return res.status(validation.statusCode || 400).json({
                valid: false,
                message: validation.message,
            });
        }

        return res.status(200).json({
            valid: true,
            message: validation.message,
            discountAmount: validation.discountAmount,
            coupon: validation.couponSnapshot,
        });
    } catch (error) {
        console.error("Error validating POS coupon:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_all_coupons,
    add_coupon,
    update_coupon,
    toggle_coupon_status,
    delete_coupon,
    get_branch_coupons_pos,
    validate_coupon_pos,
};