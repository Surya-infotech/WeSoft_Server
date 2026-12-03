const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const employeeSchema = new mongoose.Schema({
    employeeid: {
        type: Number,
        require: true,
    },
    empid: {
        type: String,
        require: true,
    },
    profileurl: {
        type: String,
        require: true,
    },
    employeefirstname: {
        type: String,
        require: true,
    },
    employeelastname: {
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
        default: "Male",
        enum: ["Male", "Female", "Other"],
        require: false,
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
        require: true,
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
                default: "Employee App",
            },
            createdAt: {
                type: String,
            },
        }
    ]
});

employeeSchema.methods.generateToken = function () {
    try {
        return jwt.sign(
            {
                employeeId: this._id.toString(),
            },
            process.env.JWT_KEY,
            { expiresIn: "1d" }
        );
    } catch (error) {
        console.log(error);
    }
};

// Filter out expired tokens from tokens array (preserving non-expiring employee app session tokens) and prune linked FCM tokens
employeeSchema.methods.removeExpiredTokens = function () {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    if (Array.isArray(this.tokens)) {
        this.tokens = this.tokens.filter((item) => {
            try {
                const decoded = jwt.decode(item.token);
                if (!decoded) return false;
                if (!decoded.exp) return true;
                return decoded.exp > nowInSeconds;
            } catch (err) {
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
employeeSchema.methods.removeToken = function (tokenToRemove) {
    if (Array.isArray(this.tokens)) {
        this.tokens = this.tokens.filter((item) => item.token !== tokenToRemove);
    }
    if (Array.isArray(this.fcmTokens) && tokenToRemove) {
        this.fcmTokens = this.fcmTokens.filter((item) => item.authToken !== tokenToRemove);
    }
};

// Remove all other tokens (and their linked FCM tokens) except the current active token
employeeSchema.methods.removeOtherTokens = function (currentToken) {
    if (Array.isArray(this.tokens)) {
        this.tokens = currentToken
            ? this.tokens.filter((item) => item.token === currentToken)
            : [];
    }
    if (Array.isArray(this.fcmTokens)) {
        this.fcmTokens = currentToken
            ? this.fcmTokens.filter((item) => item.authToken === currentToken)
            : [];
    }
};

// Add or update an FCM / mobile push token for this employee
employeeSchema.methods.addFcmToken = function (fcmToken, device = "Employee App", authToken = "") {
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
            device: device || "Employee App",
            createdAt: nowIso,
        });
        if (this.fcmTokens.length > 20) {
            this.fcmTokens = this.fcmTokens.slice(-20);
        }
    }
};

// Remove a specific FCM / mobile push token
employeeSchema.methods.removeFcmToken = function (fcmToken) {
    if (!Array.isArray(this.fcmTokens) || !fcmToken) return;
    const trimmed = String(fcmToken).trim();
    this.fcmTokens = this.fcmTokens.filter((item) => item.token !== trimmed);
};

const Employee = (db) => db.model("Employee", employeeSchema);

module.exports = Employee;