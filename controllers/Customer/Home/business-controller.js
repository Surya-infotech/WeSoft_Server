const Business_Admin = require("../../../models/AdminPanel/Main/business-model");
const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Business = require("../../../models/Owner/Main/business-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Review = require("../../../models/Owner/Home/review-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_business = async (req, res) => {
    try {
        const businesses = await Business_Admin(req.db).find({ status: true });

        const BranchAdminModel = Branch_Admin(req.db);

        // Filter businesses that have at least one branch with status: true and showbranchonuserside !== false
        const businessesWithBranches = await Promise.all(
            businesses.map(async (business) => {
                const branches = await BranchAdminModel.find({
                    ownerid: business.ownerid,
                    businessid: business.businessid,
                    status: true
                });
                if (branches.length === 0) return null;

                const owner = await Owner(req.db).findOne({ ownerid: business.ownerid });
                if (owner && owner.dbName) {
                    try {
                        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
                        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
                        const hiddenSettings = await BranchSettingModel.find({
                            businessid: business.businessid,
                            showbranchonuserside: false
                        }).select('branchid').lean();
                        const hiddenBranchIds = new Set(hiddenSettings.map(s => Number(s.branchid)));
                        const visibleBranches = branches.filter(b => !hiddenBranchIds.has(Number(b.branchid)));
                        return visibleBranches.length > 0 ? business : null;
                    } catch (err) {
                        console.log("Error checking branch settings in get_business:", err);
                    }
                }

                return branches.length > 0 ? business : null;
            })
        );

        // Filter out null values (businesses without visible branches)
        const filteredBusinesses = businessesWithBranches.filter(business => business !== null);

        return res.status(200).json(filteredBusinesses);
    } catch (error) {
        console.error("Error fetching businesses:", error);
        return res.status(500).json({ message: 'Server error' });
    }
}

const get_business_details = async (req, res) => {
    try {
        const { ownerId, businessId } = req.params;

        if (!ownerId || !businessId) {
            return res.status(400).json({ message: 'Owner ID and Business ID are required' });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });

        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BusinessModel = ownerDbConnection.model("Business", Business);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const ReviewModel = ownerDbConnection.model("OwnerReview", Review);

        // Get business details with only required fields
        const business = await BusinessModel.findOne({
            ownerid: owner.ownerid,
            businessid: businessId,
            status: true
        }).select('businessname email imageUrl aboutus socialmedia galleryimages');

        if (!business) {
            return res.status(404).json({ message: 'Business not found' });
        }

        // Get all branches for the specified business with only required fields
        const allBranches = await BranchModel.find({
            ownerid: owner.ownerid,
            businessid: businessId,
            status: true
        }).select('ownerid branchid imageUrl branchname phone address cityname statename countryname postalcode')
            .sort({ branchname: 1 });

        // Filter out branches where showbranchonuserside is explicitly false
        const hiddenSettings = await BranchSettingModel.find({
            businessid: businessId,
            showbranchonuserside: false
        }).select('branchid');
        const hiddenBranchIds = new Set(hiddenSettings.map(s => s.branchid));
        const branches = allBranches.filter(b => !hiddenBranchIds.has(b.branchid));

        // Get reviews for the business
        const allReviews = await ReviewModel.find({
            ownerid: owner.ownerid,
            businessid: businessId
        });

        // Calculate total review count
        const totalReviewCount = allReviews.length;

        // Calculate rating star-wise counts (1-5 stars)
        const ratingCounts = {
            1: 0,
            2: 0,
            3: 0,
            4: 0,
            5: 0
        };

        allReviews.forEach(review => {
            const rating = review.rating;
            if (rating >= 1 && rating <= 5) {
                ratingCounts[rating] = (ratingCounts[rating] || 0) + 1;
            }
        });

        // Get latest 10 reviews sorted by createdAt descending
        const latestReviews = await ReviewModel.find({
            ownerid: owner.ownerid,
            businessid: businessId
        })
            .select('customername rating review createdAt branchname')
            .sort({ createdAt: -1 })
            .limit(10);

        const { getOwnerActiveModules, resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const resolvedAdminDb = await resolveAdminConnection(req);
        const { modules } = await getOwnerActiveModules(resolvedAdminDb, owner.ownerid);

        // Combine business and branch details into one object with only required fields
        const businessDetails = {
            ownerid: owner.ownerid,
            businessid: Number(businessId),
            businessname: business.businessname,
            email: business.email,
            imageUrl: business.imageUrl,
            aboutus: business.aboutus || '',
            socialmedia: business.socialmedia || {},
            galleryimages: business.galleryimages || [],
            modules: modules || {},
            membershipEnabled: modules?.membership === true,
            branches: branches.map(branch => ({
                ownerid: branch.ownerid,
                branchid: branch.branchid,
                imageUrl: branch.imageUrl,
                branchname: branch.branchname,
                phone: branch.phone,
                address: branch.address,
                cityname: branch.cityname,
                statename: branch.statename,
                countryname: branch.countryname,
                postalcode: branch.postalcode
            })),
            reviews: {
                totalCount: totalReviewCount,
                ratingCounts: ratingCounts,
                latestReviews: latestReviews.map(review => ({
                    customername: review.customername,
                    rating: review.rating,
                    review: review.review,
                    branchname: review.branchname,
                    createdAt: review.createdAt
                }))
            }
        };

        return res.status(200).json(businessDetails);
    } catch (error) {
        console.log('Error fetching Business details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
}

module.exports = { get_business, get_business_details };