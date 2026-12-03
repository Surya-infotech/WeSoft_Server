const { S3Client, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const multer = require("multer");
const multerS3 = require("multer-s3");

const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const multiuploadToS3 = (uploadType) => (req, res, next) => {
    const { ownerDbName } = req.params;

    if (!ownerDbName) return res.status(400).json({ message: "Owner database name is required" });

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
                cb(null, `${ownerDbName}/${uploadType}/${Date.now()}_${file.originalname}`);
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
            return res.status(500).json({ message: "Error uploading images", error: err.message });
        }

        if (err) {
            if (err.message.includes("Invalid file type")) {
                return res.status(400).json({ message: "Error uploading images", error: err.message });
            }
            return res.status(500).json({ message: "Error uploading images", error: err.message });
        }
        next();
    });
};

const uploadToS3 = (uploadType) => (req, res, next) => {
    const { ownerDbName } = req.params;

    if (!ownerDbName) return res.status(400).json({ message: "Owner database name is required" });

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
                cb(null, `${ownerDbName}/${uploadType}/${Date.now()}_${file.originalname}`);
            }
        })
    }).single("image");

    upload(req, res, function (err) {
        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ message: "File size exceeds the 10MB limit." });
            }
            return res.status(500).json({ message: "Error uploading image", error: err.message });
        }

        if (err) {
            if (err.message.includes("Invalid file type")) {
                return res.status(400).json({ message: "Error uploading image", error: err.message });
            }
            return res.status(500).json({ message: "Error uploading image", error: err.message });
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