const Subscriber = require("../../../models/AdminPanel/System/subscriber-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");
const { dispatchSingleContactEmail } = require("../../../utils/contactEmailService");
const moment = require("moment-timezone");

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const subscribe_newsletter = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email || typeof email !== 'string' || !email.trim()) {
            return res.status(400).json({ message: "Email address is required." });
        }

        const normalizedEmail = email.trim().toLowerCase();

        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Please enter a valid email address." });
        }

        const SubscriberModel = Subscriber(req.db);

        // Check if subscriber already exists
        const existingSubscriber = await SubscriberModel.findOne({ email: normalizedEmail });

        if (existingSubscriber) {
            if (existingSubscriber.status === "Subscribed") {
                return res.status(200).json({
                    message: "You are already subscribed to our newsletter!",
                    alreadySubscribed: true
                });
            } else {
                existingSubscriber.status = "Subscribed";
                existingSubscriber.updatedAt = new Date().toISOString();
                await existingSubscriber.save();

                return res.status(200).json({
                    message: "Welcome back! Your newsletter subscription has been reactivated.",
                    subscriber: existingSubscriber
                });
            }
        }

        // Generate sequential subscriber ID
        const maxSubscriber = await SubscriberModel.findOne().sort({ subscriberid: -1 });
        const nextSubscriberId = maxSubscriber && maxSubscriber.subscriberid ? parseInt(maxSubscriber.subscriberid, 10) + 1 : 1;

        const newSubscriber = new SubscriberModel({
            subscriberid: nextSubscriberId,
            email: normalizedEmail,
            status: "Subscribed",
            source: "LandingPage Footer",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });

        await newSubscriber.save();

        return res.status(201).json({
            message: "Thank you for subscribing! You're all set to receive our industry insights.",
            subscriber: newSubscriber
        });
    } catch (error) {
        console.error("Error subscribing to newsletter:", error);
        return res.status(500).json({ message: "Server error occurred while processing subscription." });
    }
};

const get_subscribers = async (req, res) => {
    try {
        const miscSetting = await MiscSetting(req.db).findOne();
        const timeZone = miscSetting?.timeZone || "UTC";
        const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
        const timeFormat = miscSetting?.timeFormat || "hh:mm A";
        const dateTimeFormat = `${dateFormat} ${timeFormat}`;

        const SubscriberModel = Subscriber(req.db);
        const queryParams = { ...req.query };
        if (queryParams.status && queryParams.status !== 'all') {
            if (queryParams.status.toLowerCase() === 'subscribed') {
                queryParams.status = 'Subscribed';
            } else if (queryParams.status.toLowerCase() === 'unsubscribed') {
                queryParams.status = 'Unsubscribed';
            }
        }

        const result = await paginateQuery(SubscriberModel, queryParams, {
            searchFields: ['email', 'status', 'source'],
            defaultSort: { subscriberid: -1 },
        });

        const formatRecord = (sub) => {
            const formatted = sub.createdAt ? moment(sub.createdAt).tz(timeZone).format(dateTimeFormat) : "-";
            return {
                ...sub,
                createdAt: formatted,
                createdAtFormatted: formatted,
            };
        };

        const formattedData = (result.data || []).map(formatRecord);

        if (result.isPaginated) {
            return res.status(200).json({
                ...result,
                data: formattedData,
            });
        }
        return res.status(200).json(formattedData);
    } catch (error) {
        console.error("Error fetching subscribers:", error);
        return res.status(500).json({ message: "Server error occurred while fetching subscribers." });
    }
};

const send_subscriber_email = async (req, res) => {
    try {
        const { mode = "selected", subscriberIds = [], subject, message, singleEmail } = req.body;

        if (!subject || !subject.trim()) {
            return res.status(400).json({ message: "Email subject is required" });
        }
        if (!message || !message.trim()) {
            return res.status(400).json({ message: "Email message body is required" });
        }

        const SubscriberModel = Subscriber(req.db);
        let recipients = [];

        if (mode === "all") {
            recipients = await SubscriberModel.find({}, "email status source").lean();
        } else if (mode === "single") {
            if (subscriberIds && subscriberIds.length > 0) {
                const found = await SubscriberModel.findById(subscriberIds[0]).lean();
                if (found) recipients = [found];
            }
            if (recipients.length === 0 && singleEmail) {
                recipients = [{ email: singleEmail, status: "Subscribed" }];
            }
        } else {
            if (!Array.isArray(subscriberIds) || subscriberIds.length === 0) {
                return res.status(400).json({ message: "Please select at least one subscriber" });
            }
            recipients = await SubscriberModel.find({ _id: { $in: subscriberIds } }, "email status source").lean();
        }

        recipients = recipients.filter(r => r && r.email && r.email.includes("@"));

        if (recipients.length === 0) {
            return res.status(400).json({ message: "No valid subscriber email recipients found" });
        }

        let successCount = 0;
        let failCount = 0;

        for (const recipient of recipients) {
            const recipientName = "Subscriber";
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
    subscribe_newsletter,
    get_subscribers,
    send_subscriber_email
};