const Owner = require("../../../models/UserType/owner-model");
const ReferralHistory = require("../../../models/AdminPanel/Subscription/referralhistory-model");
const Referral = require("../../../models/AdminPanel/System/Setting/referral-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const moment = require("moment-timezone");

const formatReferralCreatedAt = (createdAt, dateFormat, timezone) => {
    if (!createdAt) return "";
    return moment(createdAt).tz(timezone).format(dateFormat);
};

/** Admin list: one object per ReferralHistory document, shape aligned with `referralhistory-model`, plus referrer profile and misc date format. */
const get_all_referral_history = async (req, res) => {
    try {
        const ReferralHistoryModel = ReferralHistory(req.db);
        const OwnerModel = Owner(req.db);
        const docs = await ReferralHistoryModel.find().sort({ ownerid: 1 }).lean();

        const ownerIds = new Set();
        for (const doc of docs) {
            if (doc.ownerid != null) ownerIds.add(doc.ownerid);
            for (const row of doc.referraldetails || []) {
                if (row.referralownerid != null) ownerIds.add(row.referralownerid);
            }
        }

        const owners = ownerIds.size
            ? await OwnerModel.find({ ownerid: { $in: [...ownerIds] } })
                .select("ownerid ownerfirstname ownerlastname email profileimage")
                .lean()
            : [];

        const ownerByOwnerId = owners.reduce((map, o) => {
            map[o.ownerid] = o;
            return map;
        }, {});

        const referralHistory = docs.map((doc) => {
            const referrer = ownerByOwnerId[doc.ownerid];
            const ownername = referrer
                ? `${referrer.ownerfirstname || ""} ${referrer.ownerlastname || ""}`.trim()
                : "";

            return {
                _id: doc._id,
                ownerdocid: referrer?._id || null,
                ownerid: doc.ownerid,
                ownername,
                profileurl: referrer?.profileimage || "",
                email: referrer?.email || "",
                totalreferralpoint: doc.totalreferralpoint ?? 0,
                redeemedpoint: doc.redeemedpoint ?? 0,
                referralpoint: doc.referralpoint ?? 0,
                referralcount: doc.referralcount ?? 0,
            };
        });

        let records = referralHistory;
        const hasPaginationParam = (req.query.page !== undefined || req.query.limit !== undefined) && req.query.all !== 'true' && req.query.all !== true;

        if (req.query.search) {
            const s = String(req.query.search).trim().toLowerCase();
            if (s) {
                records = records.filter((r) =>
                    (r.ownername || '').toLowerCase().includes(s) ||
                    (r.email || '').toLowerCase().includes(s) ||
                    (r.owneremail || '').toLowerCase().includes(s) ||
                    (r.referralcode || '').toLowerCase().includes(s)
                );
            }
        }

        if (req.query.sortBy) {
            const field = req.query.sortBy;
            const order = req.query.order === 'asc' ? 1 : -1;
            records = [...records].sort((a, b) => {
                const valA = a[field] ?? '';
                const valB = b[field] ?? '';
                if (valA < valB) return -1 * order;
                if (valA > valB) return 1 * order;
                return 0;
            });
        }

        const totalRecords = records.length;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.max(1, parseInt(req.query.limit, 10) || 10);
        const totalPages = Math.ceil(totalRecords / limit) || 1;
        const paginatedRecords = hasPaginationParam ? records.slice((page - 1) * limit, page * limit) : records;

        return res.status(200).json({
            message: "Referral history fetched successfully",
            referralHistory: paginatedRecords,
            totalRecords: hasPaginationParam ? totalRecords : undefined,
            totalPages: hasPaginationParam ? totalPages : undefined,
            currentPage: hasPaginationParam ? page : undefined,
            pageSize: hasPaginationParam ? limit : undefined,
        });
    } catch (error) {
        console.log("Error fetching referral history:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Referral dashboard payload for an owner (by Mongo owner document id). */
const get_owner_referral_details = async (req, res) => {
    try {
        const ownerDocId = req.params.ownerId;
        const owner = await Owner(req.db).findOne({ _id: ownerDocId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateFormat = miscSetting?.dateFormat ? miscSetting.dateFormat : "DD/MM/YYYY";

        const referralSetting = await Referral(req.db).findOne();
        const history = await ReferralHistory(req.db).findOne({ ownerid: owner.ownerid });

        const referraldetails = [];
        if (history?.referraldetails?.length) {
            const OwnerModel = Owner(req.db);
            for (const row of history.referraldetails) {
                const referred = await OwnerModel.findOne({ ownerid: row.referralownerid });
                const referredOwnerName = referred
                    ? `${referred.ownerfirstname || ""} ${referred.ownerlastname || ""}`.trim()
                    : "";
                referraldetails.push({
                    referralownerid: row.referralownerid,
                    referralpoint: row.referralpoint,
                    createdAt: formatReferralCreatedAt(row.createdAt, adminDateFormat, adminTimezone),
                    status: row.status,
                    referredOwnerName,
                    referredOwnerEmail: referred?.email || "",
                });
            }
            referraldetails.reverse();
        }

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedReferralDetails = [...referraldetails];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedReferralDetails = pagedReferralDetails.filter(r =>
                (r.referredOwnerName && r.referredOwnerName.toLowerCase().includes(q)) ||
                (r.referredOwnerEmail && r.referredOwnerEmail.toLowerCase().includes(q)) ||
                (r.status && r.status.toLowerCase().includes(q)) ||
                (r.createdAt && r.createdAt.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedReferralDetails.sort((a, b) => {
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

        const totalRecords = pagedReferralDetails.length;
        let responseDetails = pagedReferralDetails;
        let isPaginated = false;
        let currentPage, pageSize, totalPages;

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            currentPage = Math.max(1, parseInt(page) || 1);
            pageSize = Math.max(1, parseInt(limit) || 10);
            totalPages = Math.ceil(totalRecords / pageSize) || 1;
            responseDetails = pagedReferralDetails.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            isPaginated = true;
        }

        return res.status(200).json({
            message: "Referral details fetched successfully",
            ownername: `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim(),
            email: owner.email || "",
            profileurl: owner.profileimage || "",
            referralcode: owner.referralcode || "",
            pointsPerReferral: Number(referralSetting?.referralpoint) || 0,
            conversionRate: Number(referralSetting?.conversionrate) || 0,
            conversionrate: Number(referralSetting?.conversionrate) || 0,
            totalreferralpoint: history?.totalreferralpoint ?? 0,
            redeemedpoint: history?.redeemedpoint ?? 0,
            referralpoint: history?.referralpoint ?? 0,
            referraldetails: responseDetails,
            totalRecords: isPaginated ? totalRecords : undefined,
            totalPages: isPaginated ? totalPages : undefined,
            currentPage: isPaginated ? currentPage : undefined,
            pageSize: isPaginated ? pageSize : undefined,
            isPaginated: isPaginated ? true : undefined,
        });
    } catch (error) {
        console.log("Error fetching owner referral details:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_all_referral_history,
    get_owner_referral_details,
};