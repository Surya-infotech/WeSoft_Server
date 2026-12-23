const mongoose = require("mongoose");
const Owner = require("../../../models/UserType/owner-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const MiscSetting = require("../../../models/Owner/System/Setting/miscsetting-model");
const ShiftTemplate = require("../../../models/Owner/HRMS/shift-template-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { findOwnerSafely, findBranchSafely } = require("../../../utils/attendanceHelper");
const { generateShiftTemplateId, isValidHHmm } = require("../../../utils/shiftHelper");
const { paginateQuery } = require("../../../utils/paginationHelper");
const { verifyHrmsModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { verifyManagerPermission } = require("../../../utils/hrmsPermissionHelper");

const resolveTemplateOwnerContext = async (req, rawOwnerId) => {
    const owner = await findOwnerSafely(Owner(req.db), rawOwnerId);
    if (!owner) return { errorStatus: 404, errorMessage: "Owner not found" };
    if (!owner.dbName) return { errorStatus: 400, errorMessage: "Database not found for this owner" };

    const moduleError = await verifyHrmsModuleEnabled(req, owner.ownerid);
    if (moduleError) return moduleError;

    const ownerDbConnection = await getDatabaseConnection(owner.dbName);
    const requiredPermission = req.method === "GET" ? "view_shift_roster" : "manage_shift_roster";
    const permError = await verifyManagerPermission(req, ownerDbConnection, requiredPermission);
    if (permError) return permError;

    const ShiftTemplateModel =
        ownerDbConnection.models.ShiftTemplate ||
        ownerDbConnection.model("ShiftTemplate", ShiftTemplate);
    const BranchModel =
        ownerDbConnection.models.Branches ||
        ownerDbConnection.model("Branches", Branch);
    const MiscSettingModel =
        ownerDbConnection.models.MiscSetting ||
        ownerDbConnection.model("MiscSetting", MiscSetting);

    return {
        owner,
        ownerDbConnection,
        ShiftTemplateModel,
        BranchModel,
        MiscSettingModel,
    };
};

const findShiftTemplateSafely = async (ShiftTemplateModel, ownerid, idParam) => {
    const trimmed = String(idParam || "").trim();
    if (!trimmed) return null;
    if (mongoose.Types.ObjectId.isValid(trimmed)) {
        const byObjectId = await ShiftTemplateModel.findOne({ ownerid, _id: trimmed });
        if (byObjectId) return byObjectId;
    }
    return ShiftTemplateModel.findOne({ ownerid, templateId: trimmed });
};

const get_shift_templates = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ShiftTemplateModel, BranchModel, MiscSettingModel } = ctx;
        const selectedBranch = req.params.selectedBranch;
        const baseFilter = { ownerid: owner.ownerid };

        if (selectedBranch && selectedBranch !== "all") {
            const branch = await findBranchSafely(BranchModel, selectedBranch);
            if (branch) {
                baseFilter.branchid = branch.branchid;
            } else {
                const numericBranch = Number(selectedBranch);
                if (Number.isFinite(numericBranch)) {
                    baseFilter.branchid = numericBranch;
                }
            }
        }

        const [result, miscSetting] = await Promise.all([
            paginateQuery(ShiftTemplateModel, req.query, {
                baseFilter,
                searchFields: ["name", "startTimeLocal", "endTimeLocal"],
                defaultSort: { createdAt: -1 },
            }),
            MiscSettingModel.findOne({ ownerid: owner.ownerid }).lean(),
        ]);

        const timeFormat = miscSetting?.timeFormat || "HH:mm";

        if (!result.isPaginated) {
            return res.status(200).json({ data: result.data, timeFormat });
        }

        return res.status(200).json({
            ...result,
            timeFormat,
        });
    } catch (error) {
        console.error("Error fetching shift templates:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_shift_template = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ShiftTemplateModel, BranchModel } = ctx;
        const branchParam = req.body?.branchid ?? req.body?.branchId;
        const name = String(req.body?.name || "").trim();
        const startTimeLocal = String(req.body?.startTimeLocal || "").trim();
        const endTimeLocal = String(req.body?.endTimeLocal || "").trim();
        const breakMinutes = Math.max(0, Math.min(240, Number(req.body?.breakMinutes || 0) || 0));
        const color = String(req.body?.color || "#0284c7").trim() || "#0284c7";
        const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;

        if (!branchParam) return res.status(400).json({ message: "Branch is required" });
        const branch = await findBranchSafely(BranchModel, branchParam);
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        if (!name) return res.status(400).json({ message: "Template name is required" });
        if (!isValidHHmm(startTimeLocal) || !isValidHHmm(endTimeLocal)) {
            return res.status(400).json({ message: "Start and end times must be in HH:mm format" });
        }

        const existing = await ShiftTemplateModel.findOne({
            ownerid: owner.ownerid,
            branchid: branch.branchid,
            name: { $regex: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") },
        });
        if (existing) {
            return res.status(400).json({ message: "Shift template name already exists" });
        }

        const now = new Date().toISOString();
        const created = await ShiftTemplateModel.create({
            templateId: generateShiftTemplateId(branch.branchid),
            ownerid: owner.ownerid,
            businessid: branch.businessid || null,
            branchid: branch.branchid,
            name,
            startTimeLocal,
            endTimeLocal,
            breakMinutes,
            color,
            isActive,
            createdAt: now,
            updatedAt: now,
        });

        return res.status(201).json(created);
    } catch (error) {
        console.error("Error adding shift template:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_shift_template_by_id = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const template = await findShiftTemplateSafely(
            ctx.ShiftTemplateModel,
            ctx.owner.ownerid,
            req.params.templateId
        );
        if (!template) return res.status(404).json({ message: "Shift template not found" });

        return res.status(200).json(template);
    } catch (error) {
        console.error("Error fetching shift template:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_shift_template = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const { owner, ShiftTemplateModel, BranchModel } = ctx;
        const existing = await findShiftTemplateSafely(
            ShiftTemplateModel,
            owner.ownerid,
            req.params.templateId
        );
        if (!existing) return res.status(404).json({ message: "Shift template not found" });

        if (req.body?.branchid !== undefined || req.body?.branchId !== undefined) {
            const branchParam = req.body.branchid ?? req.body.branchId;
            const branch = await findBranchSafely(BranchModel, branchParam);
            if (!branch) return res.status(404).json({ message: "Branch not found" });
            existing.branchid = branch.branchid;
            existing.businessid = branch.businessid || existing.businessid;
        }

        if (req.body?.name !== undefined) {
            const cleaned = String(req.body.name).trim();
            if (!cleaned) return res.status(400).json({ message: "Template name is required" });

            const duplicate = await ShiftTemplateModel.findOne({
                ownerid: owner.ownerid,
                branchid: existing.branchid,
                name: { $regex: new RegExp(`^${cleaned.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") },
                _id: { $ne: existing._id },
            });
            if (duplicate) {
                return res.status(400).json({ message: "Shift template name already exists" });
            }
            existing.name = cleaned;
        }

        if (req.body?.startTimeLocal !== undefined) {
            if (!isValidHHmm(req.body.startTimeLocal)) {
                return res.status(400).json({ message: "Invalid start time (HH:mm)" });
            }
            existing.startTimeLocal = String(req.body.startTimeLocal).trim();
        }

        if (req.body?.endTimeLocal !== undefined) {
            if (!isValidHHmm(req.body.endTimeLocal)) {
                return res.status(400).json({ message: "Invalid end time (HH:mm)" });
            }
            existing.endTimeLocal = String(req.body.endTimeLocal).trim();
        }

        if (req.body?.breakMinutes !== undefined) {
            existing.breakMinutes = Math.max(0, Math.min(240, Number(req.body.breakMinutes || 0) || 0));
        }

        if (req.body?.color !== undefined) {
            existing.color = String(req.body.color || "#0284c7").trim() || "#0284c7";
        }

        if (req.body?.isActive !== undefined) {
            existing.isActive = Boolean(req.body.isActive);
        }

        existing.updatedAt = new Date().toISOString();
        await existing.save();

        return res.status(200).json(existing);
    } catch (error) {
        console.error("Error updating shift template:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_shift_template_status = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const existing = await findShiftTemplateSafely(
            ctx.ShiftTemplateModel,
            ctx.owner.ownerid,
            req.params.templateId
        );
        if (!existing) return res.status(404).json({ message: "Shift template not found" });

        const nextStatus = req.body?.isActive !== undefined
            ? Boolean(req.body.isActive)
            : (req.body?.status !== undefined ? Boolean(req.body.status) : !existing.isActive);

        existing.isActive = nextStatus;
        existing.updatedAt = new Date().toISOString();
        await existing.save();

        return res.status(200).json(existing);
    } catch (error) {
        console.error("Error updating shift template status:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_shift_template = async (req, res) => {
    try {
        const ctx = await resolveTemplateOwnerContext(req, req.params.ownerId);
        if (ctx.errorStatus) return res.status(ctx.errorStatus).json({ message: ctx.errorMessage });

        const existing = await findShiftTemplateSafely(
            ctx.ShiftTemplateModel,
            ctx.owner.ownerid,
            req.params.templateId
        );
        if (!existing) return res.status(404).json({ message: "Shift template not found" });

        await ctx.ShiftTemplateModel.deleteOne({ _id: existing._id });
        return res.status(200).json({ message: "Shift template deleted successfully" });
    } catch (error) {
        console.error("Error deleting shift template:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = {
    get_shift_templates,
    add_shift_template,
    get_shift_template_by_id,
    update_shift_template,
    update_shift_template_status,
    delete_shift_template,
};