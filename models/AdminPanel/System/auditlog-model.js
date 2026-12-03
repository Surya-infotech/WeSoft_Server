const mongoose = require("mongoose");

const auditLogSchema = new mongoose.Schema({
    auditId: {
        type: Number,
        required: true,
        index: true,
    },
    action: {
        type: String,
        required: true,
        index: true,
    },
    category: {
        type: String,
        enum: ["Users", "Subscriptions", "Settings", "Security", "Exports", "System"],
        required: true,
        index: true,
    },
    description: {
        type: String,
        required: true,
    },
    performedBy: {
        adminId: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        adminEmail: {
            type: String,
            default: "admin@savoryops.com",
        },
        adminName: {
            type: String,
            default: "Super Admin",
        },
        ipAddress: {
            type: String,
            default: "127.0.0.1",
        },
        userAgent: {
            type: String,
            default: "Unknown",
        },
    },
    targetResource: {
        resourceType: {
            type: String,
            default: "System",
        },
        resourceId: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        resourceName: {
            type: String,
            default: "",
        },
    },
    changes: {
        before: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        after: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
    },
    status: {
        type: String,
        enum: ["success", "failed"],
        default: "success",
    },
    metadata: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
    },
    createdAt: {
        type: String,
        default: () => new Date().toISOString(),
    },
});

// Indexes for high-performance sorting, filtering, and range lookups
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ category: 1, createdAt: -1 });
auditLogSchema.index({ "performedBy.adminEmail": 1 });

const AuditLog = (db) => db.models?.AuditLog || db.model("AuditLog", auditLogSchema);

module.exports = AuditLog;
