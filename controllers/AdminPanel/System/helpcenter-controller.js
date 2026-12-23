const HelpCenter = require("../../../models/AdminPanel/System/helpcenter-model");
const Owner = require("../../../models/UserType/owner-model");
const MiscSetting = require("../../../models/AdminPanel/System/Setting/miscsetting-model");
const moment = require("moment-timezone");
const { paginateQuery } = require("../../../utils/paginationHelper");

const getAdminDateTimeFormat = (miscSetting) => {
    const dateFormat = miscSetting?.dateFormat || "DD/MM/YYYY";
    const timeFormat = miscSetting?.timeFormat || "hh:mm A";
    return `${dateFormat} ${timeFormat}`;
};

const formatHelpCenterDate = (dateValue, dateTimeFormat, timezone) => {
    if (!dateValue) return "";
    return moment(dateValue).tz(timezone).format(dateTimeFormat);
};

const formatHelpCenterRecord = (record, dateTimeFormat, timezone) => ({
    ...record,
    createdAt: formatHelpCenterDate(record.createdAt, dateTimeFormat, timezone),
    updatedAt: formatHelpCenterDate(record.updatedAt, dateTimeFormat, timezone),
    messsages: (record.messsages || []).map((msg) => ({
        ...msg,
        createdAt: formatHelpCenterDate(msg.createdAt, dateTimeFormat, timezone),
    })),
});

const get_helpcenter = async (req, res) => {
    try {
        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateTimeFormat = getAdminDateTimeFormat(miscSetting);

        const HelpCenterModel = HelpCenter(req.db);
        const result = await paginateQuery(HelpCenterModel, req.query, {
            searchFields: ['username', 'usertype', 'issuename', 'description', 'status'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
            customFilter: (filter, queryParams) => {
                if (queryParams.search) {
                    const num = parseInt(queryParams.search, 10);
                    if (!isNaN(num) && num > 0) {
                        if (filter.$or) {
                            filter.$or.push({ ticketid: num });
                        }
                    }
                }
                return filter;
            },
        });

        const formattedRecords = (result.data || []).map((record) =>
            formatHelpCenterRecord(record, adminDateTimeFormat, adminTimezone),
        );

        if (result.isPaginated) {
            return res.status(200).json({
                ...result,
                data: formattedRecords,
            });
        }

        return res.status(200).json(formattedRecords);
    } catch (error) {
        console.log("Error fetching Help Center:", error);
        return res.status(500).json({ message: "Server error" });
    }
};
/** Help center tickets for one owner (by Mongo owner document id or numeric ownerid). */
const get_owner_helpcenter = async (req, res) => {
    try {
        const { ownerId } = req.params;
        if (!ownerId) return res.status(400).json({ message: "ownerId is required" });

        let owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateTimeFormat = getAdminDateTimeFormat(miscSetting);

        const HelpCenterModel = HelpCenter(req.db);
        const helpCenterList = await HelpCenterModel.find({ ownerid: owner.ownerid })
            .sort({ updatedAt: -1 })
            .lean();

        let formattedHelpCenterList = helpCenterList.map((record) =>
            formatHelpCenterRecord(record, adminDateTimeFormat, adminTimezone),
        );

        const { search, sortBy, order, page, limit, all } = req.query;

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            formattedHelpCenterList = formattedHelpCenterList.filter((item) =>
                (item.ticketid && String(item.ticketid).toLowerCase().includes(q)) ||
                (item.issuename && item.issuename.toLowerCase().includes(q)) ||
                (item.description && item.description.toLowerCase().includes(q)) ||
                (item.status && item.status.toLowerCase().includes(q)) ||
                (item.createdAt && item.createdAt.toLowerCase().includes(q)) ||
                (item.updatedAt && item.updatedAt.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            formattedHelpCenterList.sort((a, b) => {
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

        if (all !== "true" && (page !== undefined || limit !== undefined || search || sortBy)) {
            const currentPage = Math.max(1, parseInt(page) || 1);
            const pageSize = Math.max(1, parseInt(limit) || 10);
            const totalRecords = formattedHelpCenterList.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = formattedHelpCenterList.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                message: "Help center details fetched successfully",
                helpCenterList: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json({
            message: "Help center details fetched successfully",
            helpCenterList: formattedHelpCenterList,
        });
    } catch (error) {
        console.log("Error fetching owner help center:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Help center ticket details by Mongo _id or numeric ticketid. */
const get_helpcenter_by_id = async (req, res) => {
    try {
        const { helpCenterId } = req.params;
        if (!helpCenterId) return res.status(400).json({ message: "helpCenterId is required" });

        const HelpCenterModel = HelpCenter(req.db);
        let helpCenter = await HelpCenterModel.findOne({ _id: helpCenterId }).lean();

        if (!helpCenter) return res.status(404).json({ message: "Help center ticket not found" });

        if (String(req.userType || "") !== "Admin") {
            const authOwnerNumericId = req.user?.ownerid != null ? Number(req.user.ownerid) : null;
            if (!authOwnerNumericId || Number(helpCenter.ownerid) !== authOwnerNumericId) {
                return res.status(403).json({ message: "Forbidden: Cannot view another owner's support ticket." });
            }
        }

        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateTimeFormat = getAdminDateTimeFormat(miscSetting);

        return res.status(200).json({
            message: "Help center details fetched successfully",
            helpCenter: formatHelpCenterRecord(helpCenter, adminDateTimeFormat, adminTimezone),
        });
    } catch (error) {
        console.log("Error fetching help center by id:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Mark a help center ticket as Resolved (by Mongo _id or numeric ticketid). */
const resolve_helpcenter = async (req, res) => {
    try {
        const { helpCenterId } = req.params;
        const { ownerid, usertype } = req.body;

        if (!helpCenterId) return res.status(400).json({ message: "helpCenterId is required" });
        if (!usertype?.trim()) return res.status(400).json({ message: "usertype is required" });

        const normalizedUserType = usertype.trim().toLowerCase();
        if (normalizedUserType !== "admin" && normalizedUserType !== "owner") {
            return res.status(400).json({ message: "usertype must be admin or owner" });
        }

        const isAdminActor = String(req.userType || "") === "Admin";
        if (!isAdminActor && normalizedUserType === "admin") {
            return res.status(403).json({ message: "Forbidden: Only Super Admin can resolve tickets as admin." });
        }

        const HelpCenterModel = HelpCenter(req.db);
        let helpCenter = await HelpCenterModel.findOne({ _id: helpCenterId });

        if (!helpCenter) return res.status(404).json({ message: "Help center ticket not found" });

        if (!isAdminActor) {
            const authOwnerNumericId = req.user?.ownerid != null ? Number(req.user.ownerid) : null;
            if (!authOwnerNumericId || Number(helpCenter.ownerid) !== authOwnerNumericId) {
                return res.status(403).json({ message: "Forbidden: Cannot resolve another owner's support ticket." });
            }
        }

        if (helpCenter.status === "Resolved") {
            return res.status(400).json({ message: "Help center ticket is already resolved" });
        }

        let resolvedByName = "";

        if (normalizedUserType === "admin") {
            const admin = req.user;
            resolvedByName =
                `${admin?.adminfirstname || ""} ${admin?.adminlastname || ""}`.trim();
        } else {
            const targetOwnerId = isAdminActor ? ownerid : (req.user?._id || ownerid);
            if (!targetOwnerId) return res.status(400).json({ message: "ownerid is required for owner resolve" });

            let owner = await Owner(req.db).findOne({ _id: targetOwnerId });
            if (!owner) return res.status(404).json({ message: "Owner not found" });
            if (!isAdminActor && Number(owner.ownerid) !== Number(helpCenter.ownerid)) {
                return res.status(403).json({ message: "Forbidden: Cross-tenant help center resolve is denied." });
            }

            resolvedByName =
                `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim();
        }

        helpCenter.status = "Resolved";
        helpCenter.resolvedby = resolvedByName;
        helpCenter.updatedAt = new Date().toISOString();
        await helpCenter.save();

        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateTimeFormat = getAdminDateTimeFormat(miscSetting);

        return res.status(200).json({
            message: "Help center ticket resolved successfully",
            helpCenter: formatHelpCenterRecord(helpCenter.toObject(), adminDateTimeFormat, adminTimezone),
        });
    } catch (error) {
        console.log("Error resolving help center ticket:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Add a message to a help center ticket (admin panel). */
const add_helpcenter_message = async (req, res) => {
    try {
        const { helpCenterId } = req.params;
        const { message, usertype, ownerid } = req.body;

        const allowedUserTypes = ["admin", "owner", "employee", "customer"];

        if (!helpCenterId) return res.status(400).json({ message: "helpCenterId is required" });
        if (!message?.trim()) return res.status(400).json({ message: "Message is required" });
        if (!usertype?.trim() || !allowedUserTypes.includes(usertype.trim().toLowerCase())) {
            return res.status(400).json({ message: "Valid usertype is required" });
        }

        const HelpCenterModel = HelpCenter(req.db);
        const helpCenter = await HelpCenterModel.findOne({ _id: helpCenterId });

        if (!helpCenter) return res.status(404).json({ message: "Help center ticket not found" });

        const isAdminActor = String(req.userType || "") === "Admin";
        if (!isAdminActor) {
            const authOwnerNumericId = req.user?.ownerid != null ? Number(req.user.ownerid) : null;
            if (!authOwnerNumericId || Number(helpCenter.ownerid) !== authOwnerNumericId) {
                return res.status(403).json({ message: "Forbidden: Cannot reply to another owner's support ticket." });
            }
        }

        if (helpCenter.status === "Resolved") {
            return res.status(400).json({ message: "Cannot send message on resolved ticket" });
        }

        const normalizedUserType = usertype.trim().toLowerCase();
        if (!isAdminActor && normalizedUserType === "admin") {
            return res.status(403).json({ message: "Forbidden: Only Super Admin can send messages as admin." });
        }

        let username = "";

        if (normalizedUserType === "owner") {
            const targetOwnerId = isAdminActor ? ownerid : (req.user?._id || ownerid);
            if (!targetOwnerId) return res.status(400).json({ message: "ownerid is required for owner messages" });

            let owner = await Owner(req.db).findOne({ _id: targetOwnerId });
            if (!owner) return res.status(404).json({ message: "Owner not found" });
            if (!isAdminActor && Number(owner.ownerid) !== Number(helpCenter.ownerid)) {
                return res.status(403).json({ message: "Forbidden: Cross-tenant help center reply is denied." });
            }

            username =
                `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim();
        } else if (normalizedUserType === "admin") {
            const admin = req.user;
            username =
                `${admin?.adminfirstname || ""} ${admin?.adminlastname || ""}`.trim();
        } else {
            return res.status(400).json({ message: "Only admin and owner usertype are supported" });
        }

        const nowIso = new Date().toISOString();
        const newMessage = {
            usertype: normalizedUserType,
            username,
            message: message.trim(),
            images: [],
            createdAt: nowIso,
        };

        if (!Array.isArray(helpCenter.messsages)) {
            helpCenter.messsages = [];
        }
        helpCenter.messsages.push(newMessage);
        helpCenter.updatedAt = nowIso;

        if (helpCenter.status === "Pending") {
            helpCenter.status = "Open";
        }

        await helpCenter.save();

        const miscSetting = await MiscSetting(req.db).findOne();
        const adminTimezone = miscSetting ? miscSetting.timeZone : "UTC";
        const adminDateTimeFormat = getAdminDateTimeFormat(miscSetting);

        return res.status(200).json({
            message: "Message sent successfully",
            helpCenter: formatHelpCenterRecord(helpCenter.toObject(), adminDateTimeFormat, adminTimezone),
        });
    } catch (error) {
        console.log("Error adding help center message:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Create a help center ticket for an owner. */
const add_owner_helpcenter = async (req, res) => {
    try {
        const { ownerId } = req.params;
        const { issuename, description } = req.body;

        if (!ownerId) return res.status(400).json({ message: "ownerId is required" });
        if (!issuename?.trim() || !description?.trim()) {
            return res.status(400).json({ message: "Issue name and description are required" });
        }

        let owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });

        const HelpCenterModel = HelpCenter(req.db);
        const maxTicket = await HelpCenterModel.findOne().sort({ ticketid: -1 }).lean();
        const nextTicketId = maxTicket?.ticketid ? Number(maxTicket.ticketid) + 1 : 1;

        const nowIso = new Date().toISOString();
        const ownerName = `${owner.ownerfirstname || ""} ${owner.ownerlastname || ""}`.trim() || owner.email || "Owner";

        const newHelpCenter = new HelpCenterModel({
            ticketid: nextTicketId,
            ownerid: owner.ownerid,
            customerid: 0,
            employeeid: 0,
            username: ownerName,
            usertype: "owner",
            issuename: issuename.trim(),
            description: description.trim(),
            messsages: [],
            resolvedby: "",
            status: "Pending",
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        await newHelpCenter.save();

        return res.status(201).json({
            message: "Help center ticket created successfully",
            helpCenter: newHelpCenter,
        });
    } catch (error) {
        console.log("Error adding owner help center:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_helpcenter,
    get_owner_helpcenter,
    get_helpcenter_by_id,
    resolve_helpcenter,
    add_helpcenter_message,
    add_owner_helpcenter,
};