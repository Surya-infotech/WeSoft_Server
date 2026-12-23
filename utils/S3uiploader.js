const { S3Client, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const crypto = require("crypto");
const path = require("path");
const mongoose = require("mongoose");
const multer = require("multer");
const multerS3 = require("multer-s3");
const Owner = require("../models/UserType/owner-model");
const { getPublicErrorPayload } = require("../middlewares/securityMiddleware");

const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const isSafeSegment = (val) =>
    Boolean(val) && /^[a-zA-Z0-9_-]+$/.test(String(val));

const buildSafeS3Key = (ownerDbName, uploadType, file) => {
    const safeTenant = String(ownerDbName || "").replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeType = String(uploadType || "upload")
        .replace(/[^a-zA-Z0-9/_-]/g, "_")
        .replace(/^\/+|\/+$/g, "");
    const mimeExtMap = {
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/png": ".png",
    };
    const extFromMime = mimeExtMap[String(file?.mimetype || "").toLowerCase()] || "";
    const rawExt = path.extname(String(file?.originalname || "")).toLowerCase();
    const safeExt = extFromMime || ([".jpg", ".jpeg", ".png"].includes(rawExt) ? rawExt : ".bin");
    const uuid = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
    return `${safeTenant}/${safeType}/${Date.now()}_${uuid}${safeExt}`;
};

const authorizeTenantUpload = async (req, ownerDbName, uploadType) => {
    if (!isSafeSegment(ownerDbName)) {
        return { ok: false, status: 400, message: "Invalid owner database name." };
    }
    if (!req.user) {
        return { ok: false, status: 401, message: "Unauthorized upload request." };
    }
    if (req.userType === "Admin") {
        return { ok: true };
    }
    if (
        ownerDbName === "employee_profiles" &&
        uploadType === "profileimage" &&
        (req.userType === "Manager" || req.userType === "Employee" || req.userType === "Owner")
    ) {
        return { ok: true };
    }
    if (req.user.dbName && String(req.user.dbName) === String(ownerDbName)) {
        return { ok: true };
    }
    if (req.userType === "Manager" && req.user.ownerid != null && req.db) {
        const ownerIdVal = req.user.ownerid;
        const orClauses = [];
        if (Number.isFinite(Number(ownerIdVal))) {
            orClauses.push({ ownerid: Number(ownerIdVal) });
        }
        if (mongoose.Types.ObjectId.isValid(String(ownerIdVal))) {
            orClauses.push({ _id: ownerIdVal });
        }
        if (orClauses.length > 0) {
            const ownerDoc = await Owner(req.db).findOne({ $or: orClauses }).select("dbName").lean();
            if (ownerDoc?.dbName && String(ownerDoc.dbName) === String(ownerDbName)) {
                return { ok: true };
            }
        }
    }
    return { ok: false, status: 403, message: "Forbidden: cannot upload assets for another tenant." };
};

const multiuploadToS3 = (uploadType) => async (req, res, next) => {
    const { ownerDbName } = req.params;

    if (!ownerDbName) return res.status(400).json({ message: "Owner database name is required" });

    try {
        const authCheck = await authorizeTenantUpload(req, ownerDbName, uploadType);
        if (!authCheck.ok) {
            return res.status(authCheck.status).json({ message: authCheck.message });
        }
    } catch (authErr) {
        return res.status(500).json(getPublicErrorPayload(authErr, "Failed to authorize S3 upload."));
    }

    const upload = multer({
        limits: { fileSize: 10 * 1024 * 1024 },
        fileFilter: (req, file, cb) => {
            if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg' || file.mimetype === 'image/png') {
                cb(null, true);
            } else {
                cb(new Error("Invalid file type. Only JPG, JPEG, and PNG are allowed."), false);
            }
        },
        storage: multerS3({
            s3: s3,
            bucket: process.env.AWS_S3_BUCKET_NAME,
            contentType: multerS3.AUTO_CONTENT_TYPE,
            cacheControl: 'max-age=31536000',
            key: (req, file, cb) => {
                cb(null, buildSafeS3Key(ownerDbName, uploadType, file));
            }
        })
    }).array("images", 10);

    upload(req, res, function (err) {
        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ message: "File size exceeds the 10MB limit." });
            }
            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({ message: "Too many files. Maximum 10 files allowed." });
            }
            return res.status(500).json(getPublicErrorPayload(err, "Error uploading images"));
        }

        if (err) {
            if (err.message.includes("Invalid file type")) {
                return res.status(400).json(getPublicErrorPayload(err, "Invalid file type. Only JPG, JPEG, and PNG are allowed."));
            }
            return res.status(500).json(getPublicErrorPayload(err, "Error uploading images"));
        }
        next();
    });
};

const uploadToS3 = (uploadType) => async (req, res, next) => {
    const { ownerDbName } = req.params;

    if (!ownerDbName) return res.status(400).json({ message: "Owner database name is required" });

    try {
        const authCheck = await authorizeTenantUpload(req, ownerDbName, uploadType);
        if (!authCheck.ok) {
            return res.status(authCheck.status).json({ message: authCheck.message });
        }
    } catch (authErr) {
        return res.status(500).json(getPublicErrorPayload(authErr, "Failed to authorize S3 upload."));
    }

    const upload = multer({
        limits: { fileSize: 10 * 1024 * 1024 },
        fileFilter: (req, file, cb) => {
            if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg' || file.mimetype === 'image/png') {
                cb(null, true);
            } else {
                cb(new Error("Invalid file type. Only JPG, JPEG, and PNG are allowed."), false);
            }
        },
        storage: multerS3({
            s3: s3,
            bucket: process.env.AWS_S3_BUCKET_NAME,
            contentType: multerS3.AUTO_CONTENT_TYPE,
            cacheControl: 'max-age=31536000',
            key: (req, file, cb) => {
                cb(null, buildSafeS3Key(ownerDbName, uploadType, file));
            }
        })
    }).single("image");

    upload(req, res, function (err) {
        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ message: "File size exceeds the 10MB limit." });
            }
            return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));
        }

        if (err) {
            if (err.message.includes("Invalid file type")) {
                return res.status(400).json(getPublicErrorPayload(err, "Invalid file type. Only JPG, JPEG, and PNG are allowed."));
            }
            return res.status(500).json(getPublicErrorPayload(err, "Error uploading image"));
        }
        next();
    });
};

const deleteImageFromS3 = async (imageUrl, ownerDbName, uploadType) => {
    if (!imageUrl || !ownerDbName) return;

    try {
        const bucketName = process.env.AWS_S3_BUCKET_NAME;
        const region = process.env.AWS_REGION;
        const urlPrefix = `https://${bucketName}.s3.${region}.amazonaws.com/`;
        if (!imageUrl.startsWith(urlPrefix)) {
            console.warn("Image URL does not match expected S3 URL format:", imageUrl);
            return;
        }
        let imageKey = decodeURIComponent(imageUrl.substring(urlPrefix.length));
        if (!imageKey.startsWith(`${ownerDbName}/${uploadType}/`)) {
            console.warn("Extracted S3 key does not start with expected prefix:", imageKey);
        }
        const deleteParams = {
            Bucket: bucketName,
            Key: imageKey
        };

        await s3.send(new DeleteObjectCommand(deleteParams));
    } catch (error) {
        console.log("Error deleting image from S3:", error);
        throw error;
    }
};

module.exports = { multiuploadToS3, uploadToS3, deleteImageFromS3 };