const Owner = require("../../../../models/UserType/owner-model");
const ReviewSchema = require("../../../../models/Owner/Home/review-model");
const MiscSetting = require("../../../../models/Owner/System/Setting/miscsetting-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");
const moment = require("moment-timezone");

const getReviewData = async (req, res) => {
    const { ownerId, selectedFiscalYear, selectedBranch } = req.params;
    const { fromDate, toDate } = req.query;

    try {
        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }
        if (!owner.dbName) {
            return res.status(400).json({ message: "Database not found for this owner" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ReviewModel = ownerDbConnection.models.OwnerReview || ownerDbConnection.model("OwnerReview", ReviewSchema);
        const MiscSettingModel = ownerDbConnection.models.MiscSetting || ownerDbConnection.model("MiscSetting", MiscSetting);

        const generalSettings = await MiscSettingModel.findOne({ ownerid: owner.ownerid });
        const dateFormat = generalSettings?.dateFormat || "YYYY-MM-DD";
        const timeFormat = generalSettings?.timeFormat || "hh:mm A";
        const timeZone = generalSettings?.timeZone || "UTC";

        const fy = parseInt(selectedFiscalYear);
        const br = parseInt(selectedBranch);

        const matchQuery = {
            fiscalyearid: isNaN(fy) ? selectedFiscalYear : { $in: [fy, String(selectedFiscalYear)] },
            branchid: isNaN(br) ? selectedBranch : { $in: [br, String(selectedBranch)] },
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

        const reviews = await ReviewModel.find(
            matchQuery,
            {
                orderno: 1,
                customername: 1,
                review: 1,
                rating: 1,
                createdAt: 1,
            }
        ).sort({ createdAt: -1 });

        if (reviews.length === 0) {
            return res.status(200).json({
                reviews: [],
                kpis: {
                    totalReviews: 0,
                    avgRating: '0.0',
                    fiveStarCount: 0,
                    positivePercent: '0%',
                },
                totalRecords: 0,
                totalPages: 1,
                currentPage: 1,
                pageSize: 10,
                isPaginated: true
            });
        }

        const formattedReviews = reviews.map((review) => {
            const formattedDate = review.createdAt
                ? moment.tz(review.createdAt, timeZone).format(`${dateFormat} ${timeFormat}`)
                : "-";
            const reviewObj = review.toObject ? review.toObject() : review;
            return {
                ...reviewObj,
                createdAtFormatted: formattedDate,
            };
        });

        let ratingSum = 0;
        let fiveStarCount = 0;
        let positiveCount = 0;
        formattedReviews.forEach((r) => {
            const rating = Number(r.rating) || 0;
            ratingSum += rating;
            if (rating === 5) fiveStarCount++;
            if (rating >= 4) positiveCount++;
        });
        const totalReviewsCount = formattedReviews.length;
        const avgRating = totalReviewsCount > 0 ? (ratingSum / totalReviewsCount).toFixed(1) : '0.0';
        const positivePercent = totalReviewsCount > 0 ? `${((positiveCount / totalReviewsCount) * 100).toFixed(0)}%` : '0%';

        const kpis = {
            totalReviews: totalReviewsCount,
            avgRating,
            fiveStarCount,
            positivePercent
        };

        let pagedReviews = [...formattedReviews];
        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedReviews = pagedReviews.filter(r =>
                String(r.orderno).toLowerCase().includes(q) ||
                (r.customername && r.customername.toLowerCase().includes(q)) ||
                (r.review && r.review.toLowerCase().includes(q)) ||
                (r.createdAtFormatted && r.createdAtFormatted.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedReviews.sort((a, b) => {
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
            const totalRecords = pagedReviews.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedReviews.slice((currentPage - 1) * pageSize, currentPage * pageSize);

            return res.status(200).json({
                reviews: sliced,
                kpis,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({ reviews: pagedReviews, kpis });
    } catch (error) {
        console.log("Error fetching review data:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { getReviewData };
