const mongoose = require("mongoose");
const Owner = require("../../../models/UserType/owner-model");
const OwnerCustomerSchema = require("../../../models/Owner/Main/customer-model");
const CentralCustomer = require("../../../models/UserType/customer-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const Order = require("../../../models/Owner/Home/Order-model");
const TableReservation = require("../../../models/Owner/Home/tablereservation-model");
const CustomerMembership = require("../../../models/Owner/Marketing/customer-membership-model");
const Review = require("../../../models/Owner/Home/review-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { connectCustomerDB, getCustomerDBConnection } = require("../../../src/customerDB");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { findOwnerSafely } = require("../../../utils/attendanceHelper");
const { resolveOrderActorIdentity } = require("../../../utils/orderAttributionHelper");
const {
    normalizePhoneDigits,
    sanitizeStringArray,
    validateOptionalDateStr,
    buildCustomer360Analytics,
} = require("../../../utils/customer360Helper");
const { getRewardModels } = require("../../../utils/rewardHelpers");
const { getCashbackModels, reconcileRefundedWalletAccounts } = require("../../../utils/cashbackHelpers");
const { getGiftCardModels } = require("../../../utils/giftCardHelpers");

const get_customers = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerCustomerModel = ownerDbConnection.models.OwnerCustomer || ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

        const result = await paginateQuery(OwnerCustomerModel, req.query, {
            searchFields: ['customerfirstname', 'customerlastname', 'email', 'phone'],
            defaultSort: { updatedAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json({
                data: result.data,
                totalRecords: result.totalRecords,
                totalPages: result.totalPages,
                currentPage: result.currentPage,
                pageSize: result.pageSize
            });
        }

        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching customers for owner:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Resolve an OwnerCustomer record by numeric customerid or MongoDB _id,
 * falling back cleanly to Central CustomerDB when only central ID exists.
 */
const resolveCustomerRecord = async (OwnerCustomerModel, rawCustomerId) => {
    const cleanId = String(rawCustomerId || "").trim();
    if (!cleanId) return { customerDoc: null, centralDoc: null, numericCustomerId: null };

    let customerDoc = null;
    if (mongoose.Types.ObjectId.isValid(cleanId)) {
        customerDoc = await OwnerCustomerModel.findById(cleanId);
    }
    if (!customerDoc && /^\d+$/.test(cleanId)) {
        customerDoc = await OwnerCustomerModel.findOne({ customerid: Number(cleanId) });
    }

    let centralDoc = null;
    if (!customerDoc) {
        try {
            await connectCustomerDB();
            const cdb = getCustomerDBConnection();
            if (cdb) {
                const CentralCustModel = CentralCustomer(cdb);
                if (/^\d+$/.test(cleanId)) {
                    centralDoc = await CentralCustModel.findOne({ customerid: Number(cleanId) }).lean();
                } else if (mongoose.Types.ObjectId.isValid(cleanId)) {
                    centralDoc = await CentralCustModel.findById(cleanId).lean();
                }
            }
        } catch (err) {
            console.log("Central customerDB lookup skipped:", err?.message || err);
        }
    }

    const numericCustomerId =
        customerDoc?.customerid != null
            ? Number(customerDoc.customerid)
            : centralDoc?.customerid != null
                ? Number(centralDoc.customerid)
                : /^\d+$/.test(cleanId)
                    ? Number(cleanId)
                    : null;

    return { customerDoc, centralDoc, numericCustomerId };
};

const get_customer_360_profile = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerCustomerModel =
            ownerDbConnection.models.OwnerCustomer ||
            ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);
        const BranchModel =
            ownerDbConnection.models.Branches ||
            ownerDbConnection.models.Branch ||
            ownerDbConnection.model("Branches", Branch);
        const MiscSettingModel =
            ownerDbConnection.models.MiscSetting ||
            ownerDbConnection.model("MiscSetting", MiscSetting);
        const OrderModel =
            ownerDbConnection.models.Order ||
            ownerDbConnection.model("Order", Order);
        const ReservationModel =
            ownerDbConnection.models.TableReservation ||
            ownerDbConnection.model("TableReservation", TableReservation);
        const MembershipModel =
            ownerDbConnection.models.CustomerMembership ||
            ownerDbConnection.model("CustomerMembership", CustomerMembership);
        const ReviewModel =
            ownerDbConnection.models.Review ||
            ownerDbConnection.models.ownerreviews ||
            ownerDbConnection.model("Review", Review);

        const { customerDoc, centralDoc, numericCustomerId: rawNumericId } = await resolveCustomerRecord(
            OwnerCustomerModel,
            req.params.customerId
        );

        const queryPhone = String(req.query?.phone || "").trim();
        let resolvedCustomerDoc = customerDoc;
        let resolvedCentralDoc = centralDoc;
        let numericCustomerId = rawNumericId;

        if (!resolvedCustomerDoc && (!numericCustomerId || numericCustomerId <= 0) && queryPhone) {
            const digits = normalizePhoneDigits(queryPhone);
            if (digits) {
                resolvedCustomerDoc = await OwnerCustomerModel.findOne({ phone: queryPhone });
                if (!resolvedCustomerDoc && digits.length >= 6) {
                    const tailRegex = new RegExp(`${digits.slice(-8)}$`);
                    resolvedCustomerDoc = await OwnerCustomerModel.findOne({ phone: tailRegex });
                }
                if (resolvedCustomerDoc?.customerid != null) {
                    numericCustomerId = Number(resolvedCustomerDoc.customerid);
                }
            }
        }

        const activeCustomerProfile = resolvedCustomerDoc
            ? {
                ...(resolvedCustomerDoc.toObject ? resolvedCustomerDoc.toObject() : resolvedCustomerDoc),
                birthday: resolvedCustomerDoc.birthday || resolvedCentralDoc?.birthday || "",
            }
            : resolvedCentralDoc;

        if (!activeCustomerProfile && (!Number.isFinite(numericCustomerId) || numericCustomerId <= 0) && !queryPhone) {
            return res.status(404).json({ message: "Customer not found" });
        }

        const phone = activeCustomerProfile?.phone || queryPhone || "";
        const phoneDigits = normalizePhoneDigits(phone);

        const hasValidCustomerId = Number.isFinite(numericCustomerId) && numericCustomerId > 0;
        const [miscSetting, branches] = await Promise.all([
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
            BranchModel.find({ ownerid: owner.ownerid }).lean(),
        ]);

        const requestedBranchRaw = req.params?.branchId ?? req.query?.branchId;
        const parsedRequestedBranch =
            requestedBranchRaw != null &&
                String(requestedBranchRaw).trim() !== "" &&
                String(requestedBranchRaw).trim().toLowerCase() !== "all"
                ? Number(requestedBranchRaw)
                : null;
        const firstActiveBranch =
            (branches || []).find((b) => b.status === true || b.status === "Active") || (branches || [])[0];
        const effectiveBranchId =
            Number.isFinite(parsedRequestedBranch) && parsedRequestedBranch > 0
                ? parsedRequestedBranch
                : firstActiveBranch?.branchid != null
                    ? Number(firstActiveBranch.branchid)
                    : null;
        const branchScope = Number.isFinite(effectiveBranchId) && effectiveBranchId > 0
            ? { branchid: effectiveBranchId }
            : {};

        const tailDigits = phoneDigits.length >= 6 ? phoneDigits.slice(-8) : "";
        const phoneTailRegex = tailDigits
            ? new RegExp(`${tailDigits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)
            : null;

        const orderOrClauses = [];
        if (hasValidCustomerId) orderOrClauses.push({ customerid: numericCustomerId });
        if (phone) orderOrClauses.push({ customerphone: phone }, { phone });
        if (phoneTailRegex) {
            orderOrClauses.push({ customerphone: { $regex: phoneTailRegex } }, { phone: { $regex: phoneTailRegex } });
        }
        const orderQuery =
            orderOrClauses.length > 1
                ? { ...branchScope, $or: orderOrClauses }
                : orderOrClauses[0]
                    ? { ...branchScope, ...orderOrClauses[0] }
                    : { _id: null };

        const reservationOrClauses = [];
        if (hasValidCustomerId) reservationOrClauses.push({ customerid: numericCustomerId });
        if (phone) reservationOrClauses.push({ phone }, { customerphone: phone });
        if (phoneTailRegex) {
            reservationOrClauses.push({ phone: { $regex: phoneTailRegex } }, { customerphone: { $regex: phoneTailRegex } });
        }
        const reservationQuery =
            reservationOrClauses.length > 1
                ? { ...branchScope, $or: reservationOrClauses }
                : reservationOrClauses[0]
                    ? { ...branchScope, ...reservationOrClauses[0] }
                    : { _id: null };

        const membershipOrClauses = [];
        if (hasValidCustomerId) membershipOrClauses.push({ customerid: numericCustomerId });
        if (phone) membershipOrClauses.push({ customerphone: phone });
        if (phoneTailRegex) membershipOrClauses.push({ customerphone: { $regex: phoneTailRegex } });
        const membershipQuery =
            membershipOrClauses.length > 1
                ? { ownerid: owner.ownerid, $or: membershipOrClauses }
                : membershipOrClauses[0]
                    ? { ownerid: owner.ownerid, ...membershipOrClauses[0] }
                    : { _id: null };

        const reviewQuery = hasValidCustomerId
            ? { ...branchScope, customerid: numericCustomerId }
            : { _id: null };

        const { CustomerRewardAccountModel, RewardLedgerModel } = getRewardModels(ownerDbConnection);
        const { CustomerWalletAccountModel, WalletLedgerModel } = getCashbackModels(ownerDbConnection);
        const { GiftCardModel } = getGiftCardModels(ownerDbConnection);
        const rewardOrClauses = [];
        if (hasValidCustomerId) rewardOrClauses.push({ customerid: numericCustomerId });
        if (phoneDigits) rewardOrClauses.push({ customerphone: phoneDigits });
        if (phoneTailRegex) rewardOrClauses.push({ customerphone: { $regex: phoneTailRegex } });
        const rewardQuery =
            rewardOrClauses.length > 1
                ? { ownerid: owner.ownerid, $or: rewardOrClauses }
                : rewardOrClauses[0]
                    ? { ownerid: owner.ownerid, ...rewardOrClauses[0] }
                    : { _id: null };

        const giftCardClauses = [];
        if (hasValidCustomerId) {
            giftCardClauses.push({ claimedByCustomerId: numericCustomerId }, { purchaserCustomerId: numericCustomerId });
        }
        if (phoneTailRegex) {
            giftCardClauses.push({ purchaserPhone: { $regex: phoneTailRegex } });
        }
        const giftCardQuery = giftCardClauses.length > 0
            ? { ownerid: owner.ownerid, status: { $ne: "pending_payment" }, $or: giftCardClauses }
            : { _id: null };

        await reconcileRefundedWalletAccounts(ownerDbConnection, rewardQuery).catch(() => {});

        const [orders, reservationsRaw, membershipsRaw, reviews, rewardAccounts, rewardLedger, walletAccounts, walletLedger, giftCards] = await Promise.all([
            OrderModel.find(orderQuery, {
                orderno: 1,
                orderstatus: 1,
                paymentstatus: 1,
                kotDetails: 1,
                totalprice: 1,
                refundAmount: 1,
                totalDiscountAmount: 1,
                discountAmount: 1,
                ordertype: 1,
                branchid: 1,
                branchname: 1,
                customerid: 1,
                customername: 1,
                customerphone: 1,
                currency: 1,
                currencysymbol: 1,
                currencyposition: 1,
                decimal: 1,
                thousandseparator: 1,
                decimalseparator: 1,
                createdAt: 1,
            })
                .sort({ createdAt: -1 })
                .lean(),
            ReservationModel.find(reservationQuery, {
                reservationid: 1,
                reservationdate: 1,
                reservationtime: 1,
                timezone: 1,
                slotStartUtc: 1,
                guest: 1,
                assignedTables: 1,
                tableno: 1,
                status: 1,
                specialnotes: 1,
                linkedOrderNo: 1,
                branchid: 1,
                branchname: 1,
                customerid: 1,
                customername: 1,
                customerphone: 1,
                phone: 1,
                createdAt: 1,
            })
                .sort({ reservationdate: -1, createdAt: -1 })
                .lean(),
            MembershipModel.find(membershipQuery, {
                membershipid: 1,
                memberCode: 1,
                planname: 1,
                planLevel: 1,
                badgeText: 1,
                badgeColor: 1,
                branchid: 1,
                branchname: 1,
                branchids: 1,
                status: 1,
                price: 1,
                startDate: 1,
                endDate: 1,
                enrollmentChannel: 1,
                totalSavedAmount: 1,
                memberOrdersCount: 1,
                redemptionLogs: 1,
                allowanceUsage: 1,
                customerid: 1,
                customerphone: 1,
                createdAt: 1,
            })
                .sort({ createdAt: -1 })
                .lean(),
            ReviewModel.find(reviewQuery, {
                rating: 1,
                review: 1,
                orderno: 1,
                branchid: 1,
                branchname: 1,
                createdAt: 1,
            })
                .sort({ createdAt: -1 })
                .lean(),
            CustomerRewardAccountModel.find(rewardQuery).lean(),
            RewardLedgerModel.find(rewardQuery).sort({ createdAt: -1, ledgerId: -1 }).lean(),
            CustomerWalletAccountModel.find(rewardQuery).lean(),
            WalletLedgerModel.find(rewardQuery).sort({ createdAt: -1, ledgerId: -1 }).lean(),
            GiftCardModel.find(giftCardQuery).select("-cardCodeHash -pinHash").sort({ createdAt: -1 }).lean(),
        ]);

        // Also match fallback normalized phone digits across memberships/reservations if exact format differed
        const reservations = reservationsRaw || [];
        let memberships = membershipsRaw || [];
        if (phoneDigits && memberships.length === 0 && !hasValidCustomerId) {
            const candidateMemberships = await MembershipModel.find({ ownerid: owner.ownerid }).lean();
            memberships = candidateMemberships.filter(
                (m) => normalizePhoneDigits(m.customerphone) === phoneDigits
            );
        }

        if (
            !activeCustomerProfile &&
            orders.length === 0 &&
            reservations.length === 0 &&
            memberships.length === 0 &&
            reviews.length === 0 &&
            rewardAccounts.length === 0 &&
            rewardLedger.length === 0 &&
            walletAccounts.length === 0 &&
            walletLedger.length === 0 &&
            giftCards.length === 0
        ) {
            return res.status(404).json({ message: "Customer not found" });
        }

        const fallbackGuestName =
            orders.find((o) => o.customername)?.customername ||
            reservations.find((r) => r.customername)?.customername ||
            "Guest";

        const {
            fromDate = null,
            toDate = null,
            timelineType = "all",
            page = 1,
            limit = 20,
        } = req.query || {};

        const analytics = buildCustomer360Analytics({
            customerRecord: activeCustomerProfile || {
                customerid: hasValidCustomerId ? numericCustomerId : 0,
                customerfirstname: fallbackGuestName,
                phone,
            },
            orders,
            reservations,
            memberships,
            reviews,
            rewardLedger,
            rewardAccounts,
            walletLedger,
            walletAccounts,
            giftCards,
            branches,
            timeZone: miscSetting?.timeZone || "UTC",
            dateFormat: miscSetting?.dateFormat || "DD/MM/YYYY",
            timeFormat: miscSetting?.timeFormat || "HH:mm",
            branchIdFilter: effectiveBranchId,
            fromDate,
            toDate,
            timelineType,
            page,
            limit,
        });

        return res.status(200).json(analytics);
    } catch (error) {
        console.log("Error fetching Customer 360 profile:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_customer_notes = async (req, res) => {
    try {
        const owner = await findOwnerSafely(Owner(req.db), req.params.ownerId);
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const {
            internalNotes,
            tags,
            dietaryPreferences,
            birthday,
            anniversary,
        } = req.body || {};

        const birthdayCheck = validateOptionalDateStr(birthday);
        if (!birthdayCheck.valid) {
            return res.status(400).json({ message: "Birthday must be YYYY-MM-DD" });
        }
        const anniversaryCheck = validateOptionalDateStr(anniversary);
        if (!anniversaryCheck.valid) {
            return res.status(400).json({ message: "Anniversary must be YYYY-MM-DD" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OwnerCustomerModel =
            ownerDbConnection.models.OwnerCustomer ||
            ownerDbConnection.model("OwnerCustomer", OwnerCustomerSchema);

        let { customerDoc, centralDoc, numericCustomerId } = await resolveCustomerRecord(
            OwnerCustomerModel,
            req.params.customerId
        );

        const bodyPhone = String(req.body?.phone || req.query?.phone || "").trim();
        if (!customerDoc && (!numericCustomerId || numericCustomerId <= 0) && bodyPhone) {
            const digits = normalizePhoneDigits(bodyPhone);
            customerDoc = await OwnerCustomerModel.findOne({ phone: bodyPhone });
            if (!customerDoc && digits.length >= 6) {
                customerDoc = await OwnerCustomerModel.findOne({ phone: new RegExp(`${digits.slice(-8)}$`) });
            }
        }

        const nowIso = new Date().toISOString();
        const { actorName } = resolveOrderActorIdentity(req, owner);

        if (!customerDoc) {
            if (!centralDoc && (!Number.isFinite(numericCustomerId) || numericCustomerId <= 0) && !bodyPhone) {
                return res.status(404).json({ message: "Customer not found" });
            }
            const source = centralDoc || {};
            customerDoc = new OwnerCustomerModel({
                customerid: source.customerid ?? (Number.isFinite(numericCustomerId) ? numericCustomerId : 0),
                profileurl: source.profileurl || "",
                customerfirstname: source.customerfirstname || String(req.body?.customername || "Guest").trim(),
                customerlastname: source.customerlastname || "",
                email: source.email || "",
                phone: source.phone || bodyPhone || "",
                gender: source.gender || "Other",
                address: source.address || "",
                cityname: source.cityname || "",
                statename: source.statename || "",
                countryname: source.countryname || "",
                createdAt: nowIso,
                updatedAt: nowIso,
            });
        }

        if (internalNotes !== undefined) {
            customerDoc.internalNotes = String(internalNotes ?? "").trim().slice(0, 2000);
        }
        if (tags !== undefined) {
            customerDoc.tags = sanitizeStringArray(tags, 25, 40);
        }
        if (dietaryPreferences !== undefined) {
            customerDoc.dietaryPreferences = sanitizeStringArray(dietaryPreferences, 25, 40);
        }
        if (birthday !== undefined) {
            customerDoc.birthday = birthdayCheck.value;
        }
        if (anniversary !== undefined) {
            customerDoc.anniversary = anniversaryCheck.value;
        }

        customerDoc.lastUpdatedByName = actorName || "Owner";
        customerDoc.updatedAt = nowIso;
        await customerDoc.save();

        return res.status(200).json({
            message: "Customer CRM notes updated successfully",
            profile: {
                customerid: customerDoc.customerid,
                internalNotes: customerDoc.internalNotes || "",
                tags: customerDoc.tags || [],
                dietaryPreferences: customerDoc.dietaryPreferences || [],
                birthday: customerDoc.birthday || "",
                anniversary: customerDoc.anniversary || "",
                lastUpdatedByName: customerDoc.lastUpdatedByName || "",
                updatedAt: customerDoc.updatedAt,
            },
        });
    } catch (error) {
        console.log("Error updating Customer CRM notes:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_customers,
    get_customer_360_profile,
    update_customer_notes,
};