const Branch_Admin = require("../../../models/AdminPanel/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Review = require("../../../models/Owner/Home/review-model");
const BranchHours = require("../../../models/Owner/Main/branchours-model");
const { getDatabaseConnection } = require("../../../src/dbManager");

const get_branch = async (req, res) => {
    try {
        const branches = await Branch_Admin(req.db).find({ status: true });
        if (!branches || branches.length === 0) return res.status(404).json({ message: 'Branch not found' });

        const ownerIds = [...new Set(branches.map(b => b.ownerid))];
        const owners = await Owner(req.db).find({ ownerid: { $in: ownerIds } });
        const ownerDbMap = {};
        for (const o of owners) {
            if (o.dbName) ownerDbMap[o.ownerid] = o.dbName;
        }

        const hiddenBranchKeys = new Set();
        for (const ownerid of ownerIds) {
            const dbName = ownerDbMap[ownerid];
            if (!dbName) continue;
            try {
                const ownerDbConnection = await getDatabaseConnection(dbName);
                const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
                const hiddenSettings = await BranchSettingModel.find({ showbranchonuserside: false }).select('branchid businessid').lean();
                for (const s of hiddenSettings) {
                    hiddenBranchKeys.add(`${ownerid}_${s.branchid}`);
                }
            } catch (err) {
                console.log('Error checking hidden branch settings for owner:', ownerid, err);
            }
        }

        const filteredBranches = branches.filter(b => !hiddenBranchKeys.has(`${b.ownerid}_${b.branchid}`));
        return res.status(200).json(filteredBranches);
    } catch (error) {
        console.log('Error fetching Branch details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
}

const get_branch_details = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;

        if (!ownerId || !branchId) {
            return res.status(400).json({ message: 'Owner ID and Branch ID are required' });
        }

        // Get owner details to access database name
        const owner = await Owner(req.db).findOne({ ownerid: ownerId });

        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        // Connect to owner database
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);
        const ReviewModel = ownerDbConnection.model("OwnerReview", Review);
        const BranchHoursModel = ownerDbConnection.model("BranchHours", BranchHours);

        // Get branch details with only required fields
        const branch = await BranchModel.findOne({
            ownerid: owner.ownerid,
            branchid: branchId,
            status: true
        }).select('ownerid branchid businessid businessname imageUrl branchname phone address cityname statename countryname postalcode galleryimages currency currencysymbol currencyposition decimal thousandseparator decimalseparator');

        if (!branch) {
            return res.status(404).json({ message: 'Branch not found' });
        }

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid
        }).lean();

        if (branchSetting?.showbranchonuserside === false) {
            return res.status(404).json({ message: 'Branch not found' });
        }

        // Get reviews for the branch
        const allReviews = await ReviewModel.find({
            ownerid: owner.ownerid,
            branchid: branchId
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
            branchid: branchId
        })
            .select('customername rating review createdAt')
            .sort({ createdAt: -1 })
            .limit(10);

        // Get branch hours using branchid
        const branchHours = await BranchHoursModel.findOne({
            ownerid: owner.ownerid,
            branchid: branchId
        }).select('timezone workinghours');

        const { getOwnerActiveModules, resolveAdminConnection } = require("../../../utils/subscriptionModuleHelper");
        const { isGiftCardProgramActive } = require("../../../utils/giftCardHelpers");
        const resolvedAdminDb = await resolveAdminConnection(req);
        const { modules } = await getOwnerActiveModules(resolvedAdminDb, owner.ownerid);
        const giftCardsEnabled = await isGiftCardProgramActive(
            ownerDbConnection,
            branch.businessid,
            modules?.giftcards === true
        );

        // Combine branch details into one object with only required fields
        const branchDetails = {
            ownerid: branch.ownerid,
            branchid: branch.branchid,
            businessid: branch.businessid,
            businessname: branch.businessname,
            branchname: branch.branchname,
            imageUrl: branch.imageUrl,
            phone: branch.phone,
            address: branch.address,
            cityname: branch.cityname,
            statename: branch.statename,
            countryname: branch.countryname,
            currency: branch.currency || "",
            currencysymbol: branch.currencysymbol || "",
            currencyposition: branch.currencyposition || "left",
            decimal: branch.decimal ?? 2,
            thousandseparator: branch.thousandseparator || ",",
            decimalseparator: branch.decimalseparator || ".",
            modules: modules || {},
            couponEnabled: modules?.coupon === true,
            membershipEnabled: modules?.membership === true,
            rewardsEnabled: modules?.rewards === true,
            giftCardsEnabled,
            cashbackEnabled: modules?.cashback === true,
            aiAssistantEnabled: modules?.aiassistant === true,
            ordertypes: branchSetting?.ordertypes || [],
            orderTypeDetails: (branchSetting?.ordertypes || branch.ordertypes || [])
                .filter((ot) => ot.isEnabled === true)
                .map((ot) => ({
                    ordertypeid: ot.ordertypeid,
                    ordertypename: ot.ordertypename,
                    taxes: ot.taxes || [],
                })),
            taxes: branchSetting?.taxes || branch.taxes || [],
            branchTaxes: branchSetting?.taxes || branch.taxes || [],
            taxApplicationMode: branchSetting?.taxApplicationMode || "apply_all",
            itemTaxOverridesBranch: branchSetting?.itemTaxOverridesBranch ?? false,
            itemTaxOverridesOrderType: branchSetting?.itemTaxOverridesOrderType ?? false,
            orderTypeTaxOverridesBranch: branchSetting?.orderTypeTaxOverridesBranch ?? false,
            inclusiveTaxIncreasesPrice: branchSetting?.inclusiveTaxIncreasesPrice ?? false,
            additionalCharges: branchSetting?.additionalCharges || [],
            specialDayCharges: branchSetting?.specialDayCharges || [],
            roundoff: branchSetting?.roundoff || { status: false },
            afterHoursOrdering: branchSetting?.afterHoursOrdering || { status: false, allowedOrderTypes: [] },
            branchSetting: branchSetting || null,
            galleryimages: branch.galleryimages || [],
            branchHours: branchHours ? {
                timezone: branchHours.timezone,
                workinghours: branchHours.workinghours || []
            } : null,
            reviews: {
                totalCount: totalReviewCount,
                ratingCounts: ratingCounts,
                latestReviews: latestReviews.map(review => ({
                    customername: review.customername,
                    rating: review.rating,
                    review: review.review,
                    createdAt: review.createdAt
                }))
            }
        };

        return res.status(200).json(branchDetails);
    } catch (error) {
        console.log('Error fetching Branch details:', error);
        return res.status(500).json({ message: 'Server error' });
    }
}

module.exports = { get_branch, get_branch_details };