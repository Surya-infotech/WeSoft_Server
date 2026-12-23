const Banner = require("../../../models/Owner/Marketing/banner-model");
const Business = require("../../../models/Owner/Main/business-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { uploadToS3, deleteImageFromS3 } = require("../../../utils/S3uiploader");
const { getPublicErrorPayload } = require("../../../middlewares/securityMiddleware");

// 1. Get all banners
const get_banners = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.model("Banner", Banner);

        const banners = await BannerModel.find({ ownerid: owner.ownerid }).sort({ order: 1, bannerid: 1 });

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedBanners = [...banners];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedBanners = pagedBanners.filter(b => {
                const headline = `${b.titlePrefix || ''} ${b.titleHighlight || ''}`.toLowerCase();
                return headline.includes(q) ||
                    (b.description && b.description.toLowerCase().includes(q)) ||
                    (b.tag && b.tag.toLowerCase().includes(q)) ||
                    (b.branchname && b.branchname.toLowerCase().includes(q)) ||
                    (b.businessname && b.businessname.toLowerCase().includes(q));
            });
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedBanners.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (sortBy === 'titlePrefix') {
                    va = `${a.titlePrefix || ''} ${a.titleHighlight || ''}`.trim().toLowerCase();
                    vb = `${b.titlePrefix || ''} ${b.titleHighlight || ''}`.trim().toLowerCase();
                } else if (typeof va === "string" && typeof vb === "string") {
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
            const totalRecords = pagedBanners.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedBanners.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                banners: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json(banners);
    } catch (error) {
        console.log("Error fetching Banners:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// 2. Add Banner
const add_banner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        uploadToS3("banners")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BannerModel = ownerDbConnection.model("Banner", Banner);
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const BranchModel = ownerDbConnection.model("Branches", Branch);

            const {
                bannerLevel = "business",
                branchid,
                branchname,
                tag,
                highlightBadge,
                titlePrefix,
                titleHighlight,
                description,
                primaryBtnText,
                primaryBtnLink,
                secondaryBtnText,
                secondaryBtnLink,
                featureBadge1,
                featureBadge2,
                featureBadge3,
                order
            } = req.body;

            let businessid = req.body.businessid ? Number(req.body.businessid) : null;
            let businessname = req.body.businessname ? req.body.businessname.trim() : "";

            let resolvedBranchId = null;
            let resolvedBranchName = "";

            if (bannerLevel === "branch" && branchid) {
                resolvedBranchId = Number(branchid);
                const branchDoc = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: resolvedBranchId });
                if (branchDoc) {
                    resolvedBranchName = branchname || branchDoc.branchname || "";
                    businessid = branchDoc.businessid;
                    businessname = branchDoc.businessname || "";
                } else {
                    resolvedBranchName = branchname || "";
                }
            } else {
                // When banner scope is business: get businessname through req.body
                if (!businessname && businessid) {
                    const bizDoc = await BusinessModel.findOne({ ownerid: owner.ownerid, businessid });
                    if (bizDoc) {
                        businessname = bizDoc.businessname || "";
                    }
                } else if (!businessid) {
                    const firstBiz = await BusinessModel.findOne({ ownerid: owner.ownerid, status: true });
                    if (firstBiz) {
                        businessid = firstBiz.businessid;
                        if (!businessname) {
                            businessname = firstBiz.businessname || "";
                        }
                    }
                }
            }

            const maxBanner = await BannerModel.findOne({ ownerid: owner.ownerid }).sort({ bannerid: -1 });
            const nextBannerId = maxBanner ? parseInt(maxBanner.bannerid, 10) + 1 : 1;
            const imageUrl = req.file ? req.file.location : (req.body.image || "");

            const newBanner = new BannerModel({
                ownerid: owner.ownerid,
                businessid,
                businessname,
                bannerid: nextBannerId,
                bannerLevel: bannerLevel === "branch" ? "branch" : "business",
                branchid: resolvedBranchId,
                branchname: resolvedBranchName,
                image: imageUrl,
                tag: tag || "",
                highlightBadge: highlightBadge || "",
                titlePrefix: titlePrefix || "",
                titleHighlight: titleHighlight || "",
                description: description || "",
                primaryBtnText: primaryBtnText || "",
                primaryBtnLink: primaryBtnLink || "",
                secondaryBtnText: secondaryBtnText || "",
                secondaryBtnLink: secondaryBtnLink || "",
                featureBadge1: featureBadge1 || "",
                featureBadge2: featureBadge2 || "",
                featureBadge3: featureBadge3 || "",
                order: order !== undefined ? Number(order) : nextBannerId,
                status: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            });

            await newBanner.save();
            return res.status(201).json({ message: "Banner added successfully", banner: newBanner });
        });
    } catch (error) {
        console.log("Error adding Banner:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// 3. Edit Banner (Get single banner by ID)
const edit_banner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.model("Banner", Banner);

        const banner = await BannerModel.findOne({ ownerid: owner.ownerid, _id: req.params.bannerId });

        if (!banner) return res.status(404).json({ message: "Banner not found" });
        return res.status(200).json(banner);
    } catch (error) {
        console.log("Error fetching Banner by ID:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// 4. Update Banner
const update_banner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        req.params.ownerDbName = owner.dbName;

        uploadToS3("banners")(req, res, async function (err) {
            if (err) return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));

            const ownerDbConnection = await getDatabaseConnection(owner.dbName);
            const BannerModel = ownerDbConnection.model("Banner", Banner);
            const BusinessModel = ownerDbConnection.model("Business", Business);
            const BranchModel = ownerDbConnection.model("Branches", Branch);

            const banner = await BannerModel.findOne({ ownerid: owner.ownerid, _id: req.params.bannerId });

            if (!banner) return res.status(404).json({ message: "Banner not found" });

            if (req.file && banner.image) {
                try {
                    await deleteImageFromS3(banner.image, owner.dbName, "banners");
                } catch (s3Err) {
                    console.log("Error deleting old image from S3:", s3Err);
                }
                banner.image = req.file.location;
            } else if (req.body.image !== undefined) {
                banner.image = req.body.image;
            }

            const {
                bannerLevel,
                branchid,
                branchname,
                tag,
                highlightBadge,
                titlePrefix,
                titleHighlight,
                description,
                primaryBtnText,
                primaryBtnLink,
                secondaryBtnText,
                secondaryBtnLink,
                featureBadge1,
                featureBadge2,
                featureBadge3,
                order,
                status
            } = req.body;

            const effectiveLevel = bannerLevel !== undefined ? (bannerLevel === "branch" ? "branch" : "business") : banner.bannerLevel;
            banner.bannerLevel = effectiveLevel;

            if (effectiveLevel === "branch") {
                const targetBranchId = branchid !== undefined ? (branchid ? Number(branchid) : null) : banner.branchid;
                banner.branchid = targetBranchId;
                if (targetBranchId) {
                    const branchDoc = await BranchModel.findOne({ ownerid: owner.ownerid, branchid: targetBranchId });
                    if (branchDoc) {
                        banner.branchname = branchname || branchDoc.branchname || "";
                        banner.businessid = branchDoc.businessid;
                        banner.businessname = branchDoc.businessname || "";
                    } else if (branchname !== undefined) {
                        banner.branchname = branchname;
                    }
                } else {
                    banner.branchname = "";
                }
            } else {
                // When banner scope is business: get businessname through req.body
                banner.branchid = null;
                banner.branchname = "";

                if (req.body.businessid !== undefined && req.body.businessid) {
                    banner.businessid = Number(req.body.businessid);
                }

                if (req.body.businessname !== undefined && req.body.businessname) {
                    banner.businessname = req.body.businessname.trim();
                } else if (banner.businessid) {
                    const bizDoc = await BusinessModel.findOne({ ownerid: owner.ownerid, businessid: banner.businessid });
                    if (bizDoc) {
                        banner.businessname = bizDoc.businessname || "";
                    }
                }
            }

            if (tag !== undefined) banner.tag = tag;
            if (highlightBadge !== undefined) banner.highlightBadge = highlightBadge;
            if (titlePrefix !== undefined) banner.titlePrefix = titlePrefix;
            if (titleHighlight !== undefined) banner.titleHighlight = titleHighlight;
            if (description !== undefined) banner.description = description;
            if (primaryBtnText !== undefined) banner.primaryBtnText = primaryBtnText;
            if (primaryBtnLink !== undefined) banner.primaryBtnLink = primaryBtnLink;
            if (secondaryBtnText !== undefined) banner.secondaryBtnText = secondaryBtnText;
            if (secondaryBtnLink !== undefined) banner.secondaryBtnLink = secondaryBtnLink;
            if (featureBadge1 !== undefined) banner.featureBadge1 = featureBadge1;
            if (featureBadge2 !== undefined) banner.featureBadge2 = featureBadge2;
            if (featureBadge3 !== undefined) banner.featureBadge3 = featureBadge3;
            if (order !== undefined) banner.order = Number(order);
            if (status !== undefined) banner.status = (status === true || status === "true");

            banner.updatedAt = new Date().toISOString();

            const updatedBanner = await banner.save();
            return res.status(200).json({ message: "Banner updated successfully", banner: updatedBanner });
        });
    } catch (error) {
        console.log("Error updating Banner:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// 5. Update Banner Status
const update_banner_status = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.model("Banner", Banner);

        const banner = await BannerModel.findOne({ ownerid: owner.ownerid, _id: req.params.bannerId });

        if (!banner) return res.status(404).json({ message: "Banner not found" });

        const newStatus = req.body.status !== undefined ? (req.body.status === true || req.body.status === "true") : !banner.status;
        banner.status = newStatus;
        banner.updatedAt = new Date().toISOString();
        await banner.save();

        return res.status(200).json({ message: "Banner status updated successfully", status: banner.status, banner });
    } catch (error) {
        console.log("Error updating Banner status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

// 6. Delete Banner
const delete_banner = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const BannerModel = ownerDbConnection.model("Banner", Banner);

        const banner = await BannerModel.findOne({ ownerid: owner.ownerid, _id: req.params.bannerId });

        if (!banner) return res.status(404).json({ message: "Banner not found" });

        if (banner.image) {
            try {
                await deleteImageFromS3(banner.image, owner.dbName, "banners");
            } catch (s3Err) {
                console.log("Error deleting image from S3:", s3Err);
            }
        }

        await BannerModel.deleteOne({ _id: banner._id });

        return res.status(200).json({ message: "Banner deleted successfully" });
    } catch (error) {
        console.log("Error deleting Banner:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_banners,
    add_banner,
    edit_banner,
    update_banner,
    update_banner_status,
    delete_banner,
};