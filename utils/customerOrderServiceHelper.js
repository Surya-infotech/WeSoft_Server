const { getDatabaseConnection } = require("../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../src/customerDB");
const { resolveAdminConnection } = require("./subscriptionModuleHelper");
const BranchHours = require("../models/Owner/Main/branchours-model");
const Branch = require("../models/Owner/Main/branch-model");
const Branch_Admin = require("../models/AdminPanel/Main/branch-model");
const Owner = require("../models/UserType/owner-model");
const Customer = require("../models/UserType/customer-model");
const ManageAddress = require("../models/Customer/Profile/manageaddress-model");
const MiscSetting = require("../models/Owner/System/Setting/miscsetting-model");
const { createLogger } = require("./logger");

const logger = createLogger("customerOrderServiceHelper");

/**
 * Merges duplicate split-deal lines (matched by `dealsbundlesid` or normalized deal name)
 * into consolidated bundle items and recalculates each deal's line amount.
 */
function consolidateDealItems(items, dec = 2) {
    if (!Array.isArray(items) || items.length <= 1) return items || [];

    const hasSplitDeals = items.some(
        (it, idx) =>
            (it.isDeal || it.dealsbundlesid || (Array.isArray(it.bundleItems) && it.bundleItems.length > 0)) &&
            items.slice(idx + 1).some(
                (other) =>
                    (other.isDeal ||
                        other.dealsbundlesid ||
                        (Array.isArray(other.bundleItems) && other.bundleItems.length > 0)) &&
                    ((it.dealsbundlesid != null &&
                        other.dealsbundlesid != null &&
                        String(it.dealsbundlesid) === String(other.dealsbundlesid)) ||
                        String(it.itemname || it.name || it.productname || "").trim().toLowerCase() ===
                            String(other.itemname || other.name || other.productname || "")
                                .trim()
                                .toLowerCase())
            )
    );

    if (!hasSplitDeals) return items;

    const result = [];
    const dealMap = new Map();

    items.forEach((item) => {
        const isDeal = Boolean(
            item.isDeal ||
                item.isdeal ||
                item.dealsbundlesid ||
                item.bundletype ||
                (Array.isArray(item.bundleItems) && item.bundleItems.length > 0) ||
                (Array.isArray(item.bundleitems) && item.bundleitems.length > 0)
        );

        if (!isDeal) {
            result.push(item);
            return;
        }

        const dId = item.dealsbundlesid != null ? String(item.dealsbundlesid) : null;
        const dName = String(item.itemname || item.name || item.productname || "").trim().toLowerCase();
        const groupKey = dId ? `deal_id_${dId}` : `deal_name_${dName}`;

        if (!dealMap.has(groupKey)) {
            const rawObj = item.toObject ? item.toObject() : item;
            const cloned = {
                ...rawObj,
                bundleItems: Array.isArray(rawObj.bundleItems)
                    ? [...rawObj.bundleItems]
                    : Array.isArray(rawObj.bundleitems)
                        ? [...rawObj.bundleitems]
                        : [],
                addons: Array.isArray(rawObj.addons) ? [...rawObj.addons] : [],
            };
            dealMap.set(groupKey, cloned);
            result.push(cloned);
        } else {
            const existing = dealMap.get(groupKey);

            const incomingBundleItems = Array.isArray(item.bundleItems)
                ? item.bundleItems
                : Array.isArray(item.bundleitems)
                    ? item.bundleitems
                    : [];
            incomingBundleItems.forEach((bi) => {
                const biName = String(bi.itemname || bi.name || "").trim().toLowerCase();
                const biId = bi.itemid != null ? String(bi.itemid) : null;
                const exists = existing.bundleItems.some((eBi) => {
                    const eBiName = String(eBi.itemname || eBi.name || "").trim().toLowerCase();
                    const eBiId = eBi.itemid != null ? String(eBi.itemid) : null;
                    return (biId && eBiId && biId === eBiId) || (biName && eBiName && biName === eBiName);
                });
                if (!exists) {
                    existing.bundleItems.push(bi);
                }
            });

            const incomingAddons = Array.isArray(item.addons) ? item.addons : [];
            incomingAddons.forEach((addon) => {
                const aName = String(addon.addonname || addon.name || "").trim().toLowerCase();
                const aId =
                    addon.addonid != null
                        ? String(addon.addonid)
                        : addon.id != null
                            ? String(addon.id)
                            : null;
                const exists = existing.addons.some((eAddon) => {
                    const eAName = String(eAddon.addonname || eAddon.name || "").trim().toLowerCase();
                    const eAId =
                        eAddon.addonid != null
                            ? String(eAddon.addonid)
                            : eAddon.id != null
                                ? String(eAddon.id)
                                : null;
                    return (aId && eAId && aId === eAId) || (aName && eAName && aName === eAName);
                });
                if (!exists) {
                    existing.addons.push(addon);
                }
            });

            if ((!existing.price || Number(existing.price) === 0) && Number(item.price) > 0) {
                existing.price = item.price;
            }

            if (item.itemStatus === "Cancelled") {
                existing.itemStatus = "Cancelled";
                existing.cancelreason = existing.cancelreason || item.cancelreason;
                existing.cancelledby = existing.cancelledby || item.cancelledby;
                existing.cancelledat = existing.cancelledat || item.cancelledat;
            }
        }
    });

    result.forEach((it) => {
        const isDeal = Boolean(it.isDeal || it.isdeal || it.dealsbundlesid || it.bundletype);
        if (isDeal) {
            const qty = Number(it.qty ?? it.quantity) || 1;
            const price = parseFloat(it.price || 0);
            const addonsTotal = (it.addons || [])
                .filter((a) => a.selected === true || a.selected === undefined)
                .reduce((sum, a) => sum + parseFloat(a.addonprice ?? a.price ?? 0) * qty, 0);
            it.amount = parseFloat((price * qty + addonsTotal).toFixed(dec));
        }
    });

    return result;
}

/**
 * Resolves a customer's saved delivery address (by ObjectId or numeric `addressid`).
 */
const resolveDeliveryLocation = async (customerDbConnection, customer, locationid) => {
    if (locationid === undefined || locationid === null || locationid === "") {
        return { error: "Location is required for Delivery orders." };
    }

    const ManageAddressModel = ManageAddress(customerDbConnection);
    let manageAddress = null;

    if (typeof locationid === "string" && /^[0-9a-fA-F]{24}$/.test(locationid)) {
        manageAddress = await ManageAddressModel.findOne({
            _id: locationid,
            customerid: customer.customerid,
        });
    }

    if (!manageAddress) {
        const parsedAddressId = parseInt(locationid, 10);
        if (!isNaN(parsedAddressId)) {
            manageAddress = await ManageAddressModel.findOne({
                addressid: parsedAddressId,
                customerid: customer.customerid,
            });
        }
    }

    if (!manageAddress) {
        return { error: "Delivery location not found." };
    }

    return {
        locationid: manageAddress.addressid,
        locationdetails: {
            addressid: manageAddress.addressid,
            address: manageAddress.address,
            addresstype: manageAddress.addresstype,
            city: manageAddress.city,
            state: manageAddress.state,
            country: manageAddress.country,
            postalcode: manageAddress.postalcode,
        },
    };
};

/**
 * Resolves branch, owner, customer, timezone, and channel for Customer App / Website coupon endpoints.
 */
const resolveCustomerCouponRequestContext = async (req) => {
    const branchParam = req.params.branchid || req.query.branchid || req.body?.branchid;
    const customerParam = req.params.customerid || req.query.customerid || req.body?.customerid || null;
    const phoneParam = req.query.phone || req.body?.phone || "";
    const defaultChannel = String(req.originalUrl || "").startsWith("/Website") ? "website" : "user_app";

    const adminDb = await resolveAdminConnection(req);
    if (!adminDb) {
        return { errorStatus: 500, errorMessage: "Admin database connection unavailable." };
    }

    const branchQuery = /^[0-9a-fA-F]{24}$/.test(String(branchParam || "").trim())
        ? { _id: String(branchParam).trim() }
        : Number.isFinite(Number(branchParam))
            ? { branchid: Number(branchParam) }
            : null;

    if (!branchQuery) {
        return { errorStatus: 400, errorMessage: "Valid branchid is required." };
    }

    const branchAdmin = await Branch_Admin(adminDb).findOne(branchQuery).lean();
    if (!branchAdmin) {
        return { errorStatus: 404, errorMessage: "Branch not found in admin database." };
    }

    const owner = await Owner(adminDb).findOne({ ownerid: branchAdmin.ownerid }).lean();
    if (!owner || !owner.dbName) {
        return { errorStatus: 404, errorMessage: "Owner database not found." };
    }

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.models.Branch ||
        ownerDbConnection.model("Branch", Branch);
    const MiscSettingModel =
        ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);
    const BranchHoursModel =
        ownerDbConnection.models.BranchHours || ownerDbConnection.model("BranchHours", BranchHours);

    const [branchData, miscSetting, branchHoursDoc] = await Promise.all([
        BranchModel.findOne({ branchid: branchAdmin.branchid }).lean(),
        MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        BranchHoursModel.findOne({ branchid: branchAdmin.branchid }).lean(),
    ]);

    if (!branchData) {
        return { errorStatus: 404, errorMessage: "Branch not found." };
    }

    let resolvedCustomerId = null;
    let resolvedCustomerPhone = String(phoneParam || "").trim();

    if (customerParam || resolvedCustomerPhone) {
        try {
            await connectCustomerDB();
            const customerDbConnection = getCustomerDBConnection();
            if (customerDbConnection) {
                const CustomerCol = Customer(customerDbConnection);
                let customer = null;
                if (customerParam && /^[0-9a-fA-F]{24}$/.test(String(customerParam).trim())) {
                    customer = await CustomerCol.findOne({ _id: String(customerParam).trim() }).lean();
                } else if (customerParam && Number.isFinite(Number(customerParam))) {
                    customer = await CustomerCol.findOne({ customerid: Number(customerParam) }).lean();
                }
                if (!customer && resolvedCustomerPhone) {
                    customer = await CustomerCol.findOne({ phone: resolvedCustomerPhone }).lean();
                }
                if (customer) {
                    resolvedCustomerId = customer.customerid;
                    if (!resolvedCustomerPhone && customer.phone) {
                        resolvedCustomerPhone = customer.phone;
                    }
                }
            }
        } catch (custErr) {
            logger.warn("Customer lookup warning in coupon context", custErr.message || custErr);
        }
    }

    return {
        adminDb,
        owner,
        ownerDbConnection,
        branchData,
        defaultChannel,
        resolvedCustomerId,
        resolvedCustomerPhone,
        timeZone: miscSetting?.timeZone || branchHoursDoc?.timezone || "UTC",
        decimalPlaces: branchData.decimal ?? 2,
    };
};

module.exports = {
    consolidateDealItems,
    resolveDeliveryLocation,
    resolveCustomerCouponRequestContext,
};
