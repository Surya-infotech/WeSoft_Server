const jwt = require("jsonwebtoken");
const Owner = require("../../../models/UserType/owner-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");

const get_owner = async (req, res) => {
    try {
        const OwnerModel = Owner(req.db);
        const result = await paginateQuery(OwnerModel, req.query, {
            searchFields: ['ownerfirstname', 'ownerlastname', 'email', 'phone', 'cityname', 'statename', 'countryname', 'address'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json(result);
        }
        return res.status(200).json(result.data);
    } catch (error) {
        console.log("Error fetching owners:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const updateowner_status = async (req, res) => {
    try {
        const { ownerid } = req.params;
        const { status } = req.body;

        const prevOwner = await Owner(req.db).findById(ownerid).lean();
        if (!prevOwner) return res.status(404).json({ message: "Owner not found" });

        const owner = await Owner(req.db).findByIdAndUpdate(
            { _id: ownerid },
            { status, updatedAt: new Date().toISOString() },
            { new: true }
        );

        const ownerName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Tenant";
        await logAuditEvent(req, {
            action: "Tenant Status Changed",
            category: "Users",
            description: `Changed status for tenant "${ownerName}" (${owner.email}) from ${prevOwner.status ? "Active" : "Inactive"} to ${status ? "Active" : "Inactive"}`,
            targetResource: {
                resourceType: "Owner",
                resourceId: owner._id,
                resourceName: ownerName,
            },
            changes: {
                before: { status: prevOwner.status },
                after: { status: Boolean(status) },
            },
            metadata: { email: owner.email, subdomain: owner.subdomain },
        });

        return res.status(200).json(owner);
    } catch (error) {
        console.log("Error updating Owner status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/**
 * Generates an authenticated temporary tenant session for super-admin impersonation.
 * Sets up a dedicated JWT token and returns the direct redirect URL to the tenant's portal.
 */
const impersonate_owner = async (req, res) => {
    try {
        const { ownerid } = req.params;
        const OwnerModel = Owner(req.db);
        const owner = await OwnerModel.findById(ownerid);

        if (!owner) {
            return res.status(404).json({ message: "Owner not found" });
        }

        if (owner.status === false) {
            return res.status(403).json({ message: "Cannot login as inactive tenant. Please activate owner first." });
        }

        // Generate temporary short-lived authentication token for the selected owner (valid for 8 hours)
        const token = jwt.sign(
            {
                ownerId: owner._id.toString(),
                isImpersonated: true,
                impersonatedBy: req.user?._id?.toString() || "admin",
            },
            process.env.JWT_KEY,
            { expiresIn: "8h" }
        );

        // Ensure tokens array exists for device session tracking
        if (!Array.isArray(owner.tokens)) {
            owner.tokens = [];
        }

        const clientBrowser = req.headers["user-agent"] || "Admin Panel Impersonation";
        const clientIp = req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "Unknown";

        owner.tokens.push({
            token,
            device: "Admin Panel Impersonation",
            browser: clientBrowser,
            ipaddress: clientIp,
            createdAt: new Date().toISOString(),
        });

        // Prune older tokens if > 15
        if (owner.tokens.length > 15) {
            owner.tokens = owner.tokens.slice(-15);
        }

        await owner.save();

        const isLocal = process.env.IS_LOCAL === "true" || process.env.IS_PRODUCTION !== "true";
        const protocol = isLocal ? "http" : "https";
        const domainFromEnv = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
        if (!isLocal && !domainFromEnv) {
            return res.status(500).json({ message: "DOMAIN_NAME environment variable is not set." });
        }
        const hostUrl = isLocal ? (process.env.LOCAL_DOMAIN_NAME || "localhost") : domainFromEnv;
        const subdomain = owner.subdomain || "sub1";
        const ownerDisplayName = [owner.ownerfirstname, owner.ownerlastname].filter(Boolean).join(" ") || "Tenant";

        const redirectUrl = `${protocol}://${subdomain}.${hostUrl}/token-middleware?token=${encodeURIComponent(token)}&id=${encodeURIComponent(owner._id.toString())}&userType=Owner&success=${encodeURIComponent("Logged in as " + ownerDisplayName)}`;

        await logAuditEvent(req, {
            action: "Tenant Impersonated",
            category: "Security",
            description: `Admin initiated temporary impersonation session for tenant "${ownerDisplayName}" (${owner.email})`,
            targetResource: {
                resourceType: "Owner",
                resourceId: owner._id,
                resourceName: ownerDisplayName,
            },
            metadata: {
                subdomain: owner.subdomain,
                email: owner.email,
                expiresIn: "8h",
            },
        });

        return res.status(200).json({
            message: "Impersonation session created successfully",
            token,
            owner: {
                id: owner._id,
                ownerid: owner.ownerid,
                email: owner.email,
                name: ownerDisplayName,
                subdomain: owner.subdomain,
            },
            redirectUrl,
        });
    } catch (error) {
        console.error("Error creating tenant impersonation session:", error);
        return res.status(500).json({ message: "Server error creating tenant impersonation session" });
    }
};

module.exports = { get_owner, updateowner_status, impersonate_owner };