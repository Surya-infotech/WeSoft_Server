const { S3Client, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const multerS3 = require("multer-s3");
const { getPublicErrorPayload } = require("../middlewares/securityMiddleware");

const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const uploadToS3 = (uploadType) => (req, res, next) => {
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
                const safeType = String(uploadType || "upload").replace(/[^a-zA-Z0-9/_-]/g, "_").replace(/^\/+|\/+$/g, "");
                const mimeExtMap = { "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png" };
                const extFromMime = mimeExtMap[String(file?.mimetype || "").toLowerCase()] || "";
                const rawExt = path.extname(String(file?.originalname || "")).toLowerCase();
                const safeExt = extFromMime || ([".jpg", ".jpeg", ".png"].includes(rawExt) ? rawExt : ".bin");
                const uuid = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
                cb(null, `${safeType}/${Date.now()}_${uuid}${safeExt}`);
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

const deleteImageFromS3 = async (imageUrl, uploadType) => {
    if (!imageUrl) return;

    try {
        let key;
        try {
            const pathname = new URL(imageUrl).pathname.replace(/^\/+/, "");
            if (pathname) key = pathname;
        } catch {
            key = null;
        }
        if (!key) {
            const lastSegment = (imageUrl.split("/").pop() || "").split("?")[0];
            const decodedImageKey = decodeURIComponent(lastSegment);
            if (!uploadType) {
                console.log("deleteImageFromS3: uploadType required when imageUrl is not a full URL");
                return;
            }
            key = `${uploadType}/${decodedImageKey}`;
        }

        await s3.send(
            new DeleteObjectCommand({
                Bucket: process.env.AWS_S3_BUCKET_NAME,
                Key: key
            })
        );
    } catch (error) {
        console.log("Error deleting image from S3:", error);
        throw error;
    }
};

module.exports = { uploadToS3, deleteImageFromS3 };