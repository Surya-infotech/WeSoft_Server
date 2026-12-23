const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const customerSchema = new mongoose.Schema({
    customerid: {
        type: Number,
        required: true,
    },
    profileurl: {
        type: String,
        require: true,
    },
    customerfirstname: {
        type: String,
        require: true,
    },
    customerlastname: {
        type: String,
        require: true,
    },
    email: {
        type: String,
        require: false,
    },
    phone: {
        type: String,
        require: true,
    },
    gender: {
        type: String,
        default: "Male",
        enum: ["Male", "Female", "Other"],
        require: false,
    },
    birthday: {
        type: String,
        default: "",
        trim: true,
    },
    birthdayUpdatedAt: {
        type: String,
        default: "",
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
    status: {
        type: Boolean,
        required: true,
    },
    createdAt: {
        type: String,
        required: true,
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
                default: "Web Browser",
            },
            createdAt: {
                type: String,
            },
        }
    ]
});

customerSchema.methods.generateToken = function () {
    try {
        return jwt.sign(
            {
                customerId: this._id.toString(),
            },
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );
    } catch (error) {
        console.log(error);
    }
};

// Filter out and remove expired tokens from tokens array (and their linked FCM tokens)
customerSchema.methods.removeExpiredTokens = function () {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    if (Array.isArray(this.tokens)) {
        this.tokens = this.tokens.filter((item) => {
            try {
                const decoded = jwt.decode(item.token);
                return decoded && decoded.exp && decoded.exp > nowInSeconds;
            } catch {
                return false;
            }
        });
    }

    if (Array.isArray(this.fcmTokens)) {
        const validTokenSet = new Set((this.tokens || []).map((t) => t.token));
        this.fcmTokens = this.fcmTokens.filter((f) => {
            if (!f || !f.token) return false;
            if (!f.authToken) return validTokenSet.size > 0;
            return validTokenSet.has(f.authToken);
        });
    }
};

// Remove a specific token from the tokens array (e.g. on logout) and any linked FCM token
customerSchema.methods.removeToken = function (tokenToRemove) {
    if (Array.isArray(this.tokens)) {
        this.tokens = this.tokens.filter((item) => item.token !== tokenToRemove);
    }
    if (Array.isArray(this.fcmTokens) && tokenToRemove) {
        this.fcmTokens = this.fcmTokens.filter((item) => item.authToken !== tokenToRemove);
    }
};

// Add or update an FCM web push token for this customer
customerSchema.methods.addFcmToken = function (fcmToken, device = "Web Browser", authToken = "") {
    if (!fcmToken || typeof fcmToken !== "string") return;
    const trimmed = fcmToken.trim();
    if (!trimmed) return;

    if (!Array.isArray(this.fcmTokens)) {
        this.fcmTokens = [];
    }

    const existingIdx = this.fcmTokens.findIndex((item) => item.token === trimmed);
    const nowIso = new Date().toISOString();

    if (existingIdx !== -1) {
        this.fcmTokens[existingIdx].device = device || this.fcmTokens[existingIdx].device;
        this.fcmTokens[existingIdx].authToken = authToken || "";
        this.fcmTokens[existingIdx].createdAt = nowIso;
        // Strip any legacy duplicate entries for the same token
        this.fcmTokens = this.fcmTokens.filter(
            (item, idx) => idx === existingIdx || item.token !== trimmed
        );
    } else {
        this.fcmTokens.push({
            token: trimmed,
            authToken: authToken || "",
            device: device || "Web Browser",
            createdAt: nowIso,
        });
        if (this.fcmTokens.length > 20) {
            this.fcmTokens = this.fcmTokens.slice(-20);
        }
    }
};

// Remove a specific FCM token
customerSchema.methods.removeFcmToken = function (fcmToken) {
    if (!Array.isArray(this.fcmTokens) || !fcmToken) return;
    const trimmed = String(fcmToken).trim();
    this.fcmTokens = this.fcmTokens.filter((item) => item.token !== trimmed);
};

module.exports = (db) => db.model("Customer", customerSchema);