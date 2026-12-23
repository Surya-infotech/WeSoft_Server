const Owner = require("../../../models/UserType/owner-model");
const Subscriber = require("../../../models/Owner/Marketing/subscriber-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { logAuditEvent } = require("../../../utils/auditLogger");
const { dispatchSingleContactEmail } = require("../../../utils/contactEmailService");

const get_subscribers = async (req, res) => {
    try {
        const { ownerId } = req.params;
        let owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) { owner = await Owner(req.db).findOne({ ownerid: ownerId }); }
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SubscriberModel = ownerDbConnection.models.Subscriber || ownerDbConnection.model("Subscriber", Subscriber);

        const subscribers = await SubscriberModel.find({ ownerid: owner.ownerid }).sort({ updatedAt: -1 });

        const { search, sortBy, order, page, limit, all, status } = req.query;
        let pagedSubscribers = [...subscribers];

        if (status && status !== 'all') {
            const st = status.toLowerCase();
            pagedSubscribers = pagedSubscribers.filter(s => s.status && s.status.toLowerCase() === st);
        }

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedSubscribers = pagedSubscribers.filter(s =>
                (s.email && s.email.toLowerCase().includes(q)) ||
                (s.businessname && s.businessname.toLowerCase().includes(q)) ||
                String(s.subscriberid || '').toLowerCase().includes(q) ||
                (s.status && s.status.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedSubscribers.sort((a, b) => {
                let va = a[sortBy];
                let vb = b[sortBy];
                if (typeof va === "string" && typeof vb === "string") {
                    return isAsc ? va.localeCompare(vb) : vb.localeCompare(va);
                }
                const numA = Number(va) || 0;
                const numB = Number(vb) || 0;
                return isAsc ? numA - numB : numB - numA;
            });
        }

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy || (status && status !== 'all'))) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = pagedSubscribers.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedSubscribers.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                subscribers: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json(pagedSubscribers);
    } catch (error) {
        console.log("Error fetching subscribers:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const send_subscriber_email = async (req, res) => {
    try {
        const { ownerId } = req.params;
        let owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) { owner = await Owner(req.db).findOne({ ownerid: ownerId }); }
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const { mode = "selected", subscriberIds = [], subject, message, singleEmail } = req.body;

        if (!subject || !subject.trim()) {
            return res.status(400).json({ message: "Email subject is required" });
        }
        if (!message || !message.trim()) {
            return res.status(400).json({ message: "Email message body is required" });
        }

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const SubscriberModel = ownerDbConnection.models.Subscriber || ownerDbConnection.model("Subscriber", Subscriber);

        let recipients = [];

        if (mode === "all") {
            recipients = await SubscriberModel.find({ ownerid: owner.ownerid }, "email status businessname").lean();
        } else if (mode === "single") {
            if (subscriberIds && subscriberIds.length > 0) {
                const found = await SubscriberModel.findOne({ _id: subscriberIds[0], ownerid: owner.ownerid }, "email status businessname").lean();
                if (found) recipients = [found];
            }
            if (recipients.length === 0 && singleEmail) {
                recipients = [{ email: singleEmail, status: "Subscribed" }];
            }
        } else {
            if (!Array.isArray(subscriberIds) || subscriberIds.length === 0) {
                return res.status(400).json({ message: "Please select at least one subscriber" });
            }
            recipients = await SubscriberModel.find({ _id: { $in: subscriberIds }, ownerid: owner.ownerid }, "email status businessname").lean();
        }

        recipients = recipients.filter(r => r && r.email && r.email.includes("@"));

        if (recipients.length === 0) {
            return res.status(400).json({ message: "No valid subscriber email recipients found" });
        }

        let successCount = 0;
        let failCount = 0;

        for (const recipient of recipients) {
            const recipientName = recipient.businessname || "Subscriber";
            const personalizedSubject = subject
                .replace(/\{\{email\}\}/gi, recipient.email)
                .replace(/\{\{date\}\}/gi, new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }));

            const personalizedMessage = message
                .replace(/\{\{email\}\}/gi, recipient.email)
                .replace(/\{\{date\}\}/gi, new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }));

            const result = await dispatchSingleContactEmail({
                to: recipient.email,
                recipientName,
                subject: personalizedSubject,
                messageBody: personalizedMessage,
            });

            if (result.success) {
                successCount++;
            } else {
                failCount++;
            }
        }

        await logAuditEvent(req, {
            action: "SUBSCRIBER_EMAIL_SENT",
            category: "System",
            description: `Sent email "${subject}" to ${recipients.length} subscriber(s) (${mode} mode: ${successCount} succeeded, ${failCount} failed)`,
            targetResource: {
                resourceType: "Subscriber",
                resourceName: recipients.length === 1 ? recipients[0].email : `${recipients.length} Subscribers`,
            },
            metadata: {
                subject,
                mode,
                totalRecipients: recipients.length,
                successCount,
                failCount,
                ownerId: owner.ownerid,
            },
        });

        return res.status(200).json({
            success: true,
            message: `Email successfully sent to ${successCount} subscriber(s)` + (failCount > 0 ? ` (${failCount} failed)` : ""),
            sentCount: successCount,
            totalCount: recipients.length,
        });
    } catch (error) {
        console.error("Error sending subscriber email:", error);
        return res.status(500).json({ message: "Server error while sending email" });
    }
};

module.exports = {
    get_subscribers,
    send_subscriber_email
};