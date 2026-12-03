const ContactUs = require("../../../models/AdminPanel/System/contactus-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { logAuditEvent } = require("../../../utils/auditLogger");
const { dispatchSingleContactEmail } = require("../../../utils/contactEmailService");
const moment = require("moment-timezone");

const get_contactus = async (req, res) => {
    try {
        const miscSetting = await MiscSetting(req.db).findOne();
        const timeZone = miscSetting?.timeZone || "UTC";
        const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
        const timeFormat = miscSetting?.timeFormat || "hh:mm A";
        const dateTimeFormat = `${dateFormat} ${timeFormat}`;

        const ContactUsModel = ContactUs(req.db);
        const result = await paginateQuery(ContactUsModel, req.query, {
            searchFields: ['fullname', 'email', 'message'],
            defaultSort: { createdAt: -1 },
        });

        const formatRecord = (contact) => ({
            ...contact,
            createdAt: contact.createdAt ? moment(contact.createdAt).tz(timeZone).format(dateTimeFormat) : "-",
        });

        const formattedData = (result.data || []).map(formatRecord);

        if (result.isPaginated) {
            return res.status(200).json({
                ...result,
                data: formattedData,
            });
        }
        return res.status(200).json(formattedData);
    } catch (error) {
        console.log("Error fetching Contact Us:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_contactus = async (req, res) => {
    try {
        const { name, email, message } = req.body;

        if (!name || !email || !message) {
            return res.status(400).json({ message: "Full name, email and message are required" });
        }

        const ContactUsModel = ContactUs(req.db);

        const maxContactUs = await ContactUsModel.findOne().sort({ contactusid: -1 });
        const nextContactUsId = maxContactUs ? parseInt(maxContactUs.contactusid, 10) + 1 : 1;

        const newContactUs = new ContactUsModel({
            contactusid: nextContactUsId,
            fullname: name.trim(),
            email: email.trim(),
            message: message.trim(),
            createdAt: new Date().toISOString(),
        });

        await newContactUs.save();
        return res.status(201).json({ message: "Contact us submitted successfully", contactus: newContactUs });
    } catch (error) {
        console.log("Error adding Contact Us:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const send_contact_email = async (req, res) => {
    try {
        const { mode = "selected", contactIds = [], subject, message, singleEmail, singleName } = req.body;

        if (!subject || !subject.trim()) {
            return res.status(400).json({ message: "Email subject is required" });
        }
        if (!message || !message.trim()) {
            return res.status(400).json({ message: "Email message body is required" });
        }

        const ContactUsModel = ContactUs(req.db);
        let recipients = [];

        if (mode === "all") {
            recipients = await ContactUsModel.find({}, "fullname email").lean();
        } else if (mode === "single") {
            if (contactIds && contactIds.length > 0) {
                const found = await ContactUsModel.findById(contactIds[0]).lean();
                if (found) recipients = [found];
            }
            if (recipients.length === 0 && singleEmail) {
                recipients = [{ fullname: singleName || "Valued Customer", email: singleEmail }];
            }
        } else {
            if (!Array.isArray(contactIds) || contactIds.length === 0) {
                return res.status(400).json({ message: "Please select at least one contact" });
            }
            recipients = await ContactUsModel.find({ _id: { $in: contactIds } }, "fullname email").lean();
        }

        recipients = recipients.filter(r => r && r.email && r.email.includes("@"));

        if (recipients.length === 0) {
            return res.status(400).json({ message: "No valid contact email recipients found" });
        }

        let successCount = 0;
        let failCount = 0;

        for (const recipient of recipients) {
            const recipientName = (recipient.fullname || "Valued Customer").trim();
            const personalizedSubject = subject
                .replace(/\{\{name\}\}/gi, recipientName)
                .replace(/\{\{fullname\}\}/gi, recipientName)
                .replace(/\{\{email\}\}/gi, recipient.email);

            const personalizedMessage = message
                .replace(/\{\{name\}\}/gi, recipientName)
                .replace(/\{\{fullname\}\}/gi, recipientName)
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
            action: "CONTACT_EMAIL_SENT",
            category: "Users",
            description: `Sent email "${subject}" to ${recipients.length} contact inquiry recipient(s) (${mode} mode: ${successCount} succeeded, ${failCount} failed)`,
            targetResource: {
                resourceType: "ContactUs",
                resourceName: recipients.length === 1 ? recipients[0].fullname || recipients[0].email : `${recipients.length} Contacts`,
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
            message: `Email successfully sent to ${successCount} recipient(s)` + (failCount > 0 ? ` (${failCount} failed)` : ""),
            sentCount: successCount,
            totalCount: recipients.length,
        });
    } catch (error) {
        console.error("Error sending contact email:", error);
        return res.status(500).json({ message: "Server error while sending email" });
    }
};

module.exports = { get_contactus, add_contactus, send_contact_email };