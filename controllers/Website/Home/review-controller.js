const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Owner = require("../../../models/UserType/owner-model");
const ReviewSchema = require("../../../models/Owner/Home/review-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

const AVATAR_GRADIENTS = [
    "linear-gradient(135deg, #FF6B6B 0%, #FFE66D 100%)",
    "linear-gradient(135deg, #4E65FF 0%, #92EFFD 100%)",
    "linear-gradient(135deg, #F093FB 0%, #F5576C 100%)",
    "linear-gradient(135deg, #11998E 0%, #38EF7D 100%)",
    "linear-gradient(135deg, #FC466B 0%, #3F5EFB 100%)",
    "linear-gradient(135deg, #FA709A 0%, #FEE140 100%)",
    "linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)",
    "linear-gradient(135deg, #667EEA 0%, #764BA2 100%)"
];

/**
 * Fetch all reviews for a business based on website subdomain (x-subdomain header).
 * Returns only the fields required for the review cards:
 * customerName, avatarInitials, avatarBg, branch, rating, review
 */
const get_business_reviews = async (req, res) => {
    try {
        const subdomainHeader = req.headers["x-subdomain"];
        if (!subdomainHeader) {
            return res.status(400).json({
                success: false,
                message: "Subdomain is required (x-subdomain header)",
                reviews: []
            });
        }

        const subdomain = String(subdomainHeader).trim().toLowerCase();

        // 1. Find business in Admin database by subdomain
        const business = await Business_Admin(req.db).findOne({ subdomain });
        if (!business) {
            return res.status(404).json({
                success: false,
                message: "Business not found for this subdomain",
                reviews: []
            });
        }

        // 2. Find owner in Admin database
        const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
        if (!owner || !owner.dbName) {
            return res.status(404).json({
                success: false,
                message: "Owner database not found",
                reviews: []
            });
        }

        // 3. Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const ReviewModel = ownerDbConnection.models.OwnerReview || ownerDbConnection.model("OwnerReview", ReviewSchema);

        // 4. Query all reviews for this business (NO branch filter)
        const reviews = await ReviewModel.find({
            businessid: Number(business.businessid)
        }).sort({ createdAt: -1 }).lean();

        if (!reviews || reviews.length === 0) {
            return res.status(200).json({
                success: true,
                reviews: [],
                total: 0
            });
        }

        // 5. Format only the review card data
        const formattedReviews = reviews.map((rev, idx) => {
            const rawName = (rev.customername || "Guest").trim();
            const initials = rawName
                .split(/\s+/)
                .filter(Boolean)
                .map((p) => p[0])
                .slice(0, 2)
                .join("")
                .toUpperCase() || "G";

            const ratingNum = Math.min(5, Math.max(1, Number(rev.rating) || 5));
            const avatarBg = AVATAR_GRADIENTS[idx % AVATAR_GRADIENTS.length];

            return {
                id: rev._id.toString(),
                _id: rev._id,
                customerName: rawName,
                avatarInitials: initials,
                avatarBg,
                branch: rev.branchname || business.businessname,
                rating: ratingNum,
                review: rev.review || ""
            };
        });

        return res.status(200).json({
            success: true,
            reviews: formattedReviews,
            total: formattedReviews.length
        });
    } catch (error) {
        console.error("Error in get_business_reviews:", error);
        return res.status(500).json({
            success: false,
            ...getPublicErrorPayload(error, "Server error fetching website reviews"),
            reviews: []
        });
    }
};

module.exports = {
    get_business_reviews
};