const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const adminSchema = new mongoose.Schema({
    adminid: {
        type: Number,
        default: 1
    },
    profileimage: {
        type: String,
        require: true,
    },
    adminfirstname: {
        type: String,
        require: true,
    },
    adminlastname: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        require: true,
    },
    password: {
        type: String,
        require: true,
    },
    phone: {
        type: String,
        require: true,
    },
    gender: {
        type: String,
        enum: ["Male", "Female", "Intersex"],
        require: true,
    },
    address: {
        type: String,
        require: true,
    },
    cityname: {
        type: String,
        require: true,
    },
    statename: {
        type: String,
        require: true,
    },
    countryname: {
        type: String,
        require: true,
    },
    countryid: {
        type: String,
        required: false,
    },
    stateid: {
        type: String,
        required: false,
    },
    cityid: {
        type: String,
        required: false,
    },
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    },
    tokens: [
        {
            token: {
                type: String,
                required: true,
            },
            device: {
                type: String,
                default: "Unknown",
            },
            browser: {
                type: String,
                default: "Unknown",
            },
            ipaddress: {
                type: String,
                default: "Unknown",
            },
            createdAt: {
                type: String,
            }
        }
    ],
    fcmTokens: [
        {
            token: {
                type: String,
                required: true,
            },
            authToken: {
                type: String,
                default: "",
            },
            device: {
                type: String,
                default: "Web",
            },
            createdAt: {
                type: String,
                default: () => new Date().toISOString(),
            }
        }
    ]
});

adminSchema.methods.generateToken = function () {
    try {
        return jwt.sign(
            { adminId: this._id.toString() },
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );
    } catch (error) {
        console.log(error);
    }
};

// Filter out and remove expired tokens from tokens array and their associated FCM tokens
adminSchema.methods.removeExpiredTokens = function () {
    if (!Array.isArray(this.tokens)) this.tokens = [];
    const nowInSeconds = Math.floor(Date.now() / 1000);
    const validTokens = [];
    const expiredTokenStrings = [];

    this.tokens.forEach((item) => {
        try {
            const decoded = jwt.decode(item.token);
            if (decoded && decoded.exp && decoded.exp > nowInSeconds) {
                validTokens.push(item);
            } else {
                expiredTokenStrings.push(item.token);
            }
        } catch (err) {
            expiredTokenStrings.push(item.token);
        }
    });

    this.tokens = validTokens;

    if (Array.isArray(this.fcmTokens)) {
        if (expiredTokenStrings.length > 0) {
            this.fcmTokens = this.fcmTokens.filter(item => !item.authToken || !expiredTokenStrings.includes(item.authToken));
        }
        if (this.tokens.length === 0) {
            this.fcmTokens = [];
        }
    }
};

// Remove a specific token from the tokens array (e.g. on logout)
adminSchema.methods.removeToken = function (tokenToRemove) {
    if (!Array.isArray(this.tokens)) return;
    this.tokens = this.tokens.filter((item) => item.token !== tokenToRemove);
    if (Array.isArray(this.fcmTokens)) {
        if (tokenToRemove) {
            this.fcmTokens = this.fcmTokens.filter(item => item.authToken !== tokenToRemove);
        }
        if (this.tokens.length === 0) {
            this.fcmTokens = [];
        }
    }
};

// Remove all other tokens except the current active token (e.g. on password change)
adminSchema.methods.removeOtherTokens = function (currentToken) {
    if (!Array.isArray(this.tokens)) return;
    if (currentToken) {
        this.tokens = this.tokens.filter((item) => item.token === currentToken);
        if (Array.isArray(this.fcmTokens)) {
            this.fcmTokens = this.fcmTokens.filter(item => !item.authToken || item.authToken === currentToken);
        }
    } else {
        this.tokens = [];
        this.fcmTokens = [];
    }
};

// Add FCM token for web push notifications (avoids duplicates, links with session auth token)
adminSchema.methods.addFcmToken = function (fcmToken, device = "Web", authToken = "") {
    if (!fcmToken || typeof fcmToken !== "string") return;
    const cleanToken = fcmToken.trim();
    if (!cleanToken) return;
    if (!Array.isArray(this.fcmTokens)) this.fcmTokens = [];
    const existing = this.fcmTokens.find(item => item.token === cleanToken);
    if (!existing) {
        this.fcmTokens.push({
            token: cleanToken,
            authToken: authToken || "",
            device: device || "Web",
            createdAt: new Date().toISOString()
        });
    } else {
        existing.device = device || existing.device;
        if (authToken) existing.authToken = authToken;
    }
};

// Remove FCM token (e.g. on logout or permission revoked)
adminSchema.methods.removeFcmToken = function (fcmToken) {
    if (!Array.isArray(this.fcmTokens) || !fcmToken) return;
    const cleanToken = String(fcmToken).trim();
    this.fcmTokens = this.fcmTokens.filter(item => item.token !== cleanToken);
};

const Admin = (db) => db.model("Admin", adminSchema);

module.exports = Admin;