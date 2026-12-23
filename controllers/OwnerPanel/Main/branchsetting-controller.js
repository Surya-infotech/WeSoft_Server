const BranchSetting = require("../../../models/Owner/Main/branchsetting-model");
const Branch = require("../../../models/Owner/Main/branch-model");
const Owner = require("../../../models/UserType/owner-model");
const Tax = require("../../../models/Owner/System/tax-model");
const { getDatabaseConnection } = require("../../../src/dbManager");
const { resolveBranchReservationSettings, validateDepositPolicySettings } = require("../../../utils/reservationSlotHelper");
const { normalizeLaborSettings } = require("../../../utils/staffPayHelper");
const { isOwnerModuleEnabled } = require("../../../utils/subscriptionModuleHelper");
const { normalizeScaleBarcodeConfig } = require("../../../utils/scaleBarcodeParser");

const get_branchsetting_by_branchid = async (req, res) => {
    try {
        const { ownerId, branchid } = req.params;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const branchSetting = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        });
        if (!branchSetting) return res.status(404).json({ message: "Branch setting not found" });

        const branchSettingObj = branchSetting.toObject ? branchSetting.toObject() : { ...branchSetting };
        branchSettingObj.reservationSettings = resolveBranchReservationSettings(branchSettingObj);
        branchSettingObj.laborSettings = normalizeLaborSettings(branchSettingObj.laborSettings);
        branchSettingObj.scaleBarcodeConfig = normalizeScaleBarcodeConfig(branchSettingObj.scaleBarcodeConfig);

        return res.status(200).json({
            branchSetting: branchSettingObj,
            countryname: branch.countryname || "",
            currencysymbol: branch.currencysymbol || "",
            decimal: branch.decimal !== undefined ? branch.decimal : 2,
            thousandseparator: branch.thousandseparator !== undefined ? branch.thousandseparator : ",",
            decimalseparator: branch.decimalseparator !== undefined ? branch.decimalseparator : ".",
            currencyposition: branch.currencyposition || "left"
        });
    } catch (error) {
        console.log("Error fetching branch setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_branchsetting = async (req, res) => {
    try {
        const { ownerId, branchid } = req.params;
        const { pos, taxes, tablereservation, reservationSettings, laborSettings, assigntochef, showbranchonuserside, roundoff, roundoffType, ordertypes, taxApplicationMode, itemTaxOverridesBranch, itemTaxOverridesOrderType, orderTypeTaxOverridesBranch, inclusiveTaxIncreasesPrice, additionalCharges, specialDayCharges, kotPrintSetting, orderPrintSetting, afterHoursOrdering, scaleBarcodeConfig } = req.body;

        const owner = await Owner(req.db).findOne({ _id: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const hrmsEnabled = await isOwnerModuleEnabled(req.db, owner.ownerid, "hrms").catch(() => false);
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);

        const BranchModel = ownerDbConnection.model("Branches", Branch);
        const BranchSettingModel = ownerDbConnection.model("BranchSetting", BranchSetting);

        const branch = await BranchModel.findOne({ _id: branchid });
        if (!branch) return res.status(404).json({ message: "Branch not found" });

        const existing = await BranchSettingModel.findOne({
            branchid: branch.branchid,
            businessid: branch.businessid,
        });
        if (!existing) return res.status(404).json({ message: "Branch setting not found" });

        let processedTaxes = undefined;
        if (taxes !== undefined) {
            let parsedTaxes = [];
            try {
                parsedTaxes = typeof taxes === 'string' ? JSON.parse(taxes) : taxes;
            } catch (err) {
                console.log("Error parsing taxes:", err);
            }
            if (Array.isArray(parsedTaxes)) {
                const TaxModel = ownerDbConnection.model("Taxes", Tax);
                const taxIds = parsedTaxes.map(t => t.taxid);
                const taxesDb = await TaxModel.find({ taxid: { $in: taxIds } });
                processedTaxes = taxesDb.map(tax => ({
                    taxid: tax.taxid,
                    taxname: tax.taxname,
                    taxtype: tax.taxtype,
                    price: tax.price,
                    taxcomputation: tax.taxcomputation || "exclusive",
                    country: tax.country
                }));
            }
        }

        let processedAdditionalCharges = undefined;
        if (additionalCharges !== undefined) {
            let parsed = [];
            try {
                parsed = typeof additionalCharges === 'string' ? JSON.parse(additionalCharges) : additionalCharges;
            } catch (err) {
                console.log("Error parsing additionalCharges:", err);
            }
            if (Array.isArray(parsed)) {
                const validDays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
                processedAdditionalCharges = parsed.map((chg, idx) => ({
                    chargeid: chg.chargeid || (idx + 1),
                    chargename: chg.chargename ? String(chg.chargename).trim() : "",
                    chargetype: ["percentage", "fixed"].includes(chg.chargetype) ? chg.chargetype : "percentage",
                    chargevalue: typeof chg.chargevalue === "number" ? chg.chargevalue : parseFloat(chg.chargevalue) || 0,
                    applicationtiming: ["before_tax", "after_tax"].includes(chg.applicationtiming) ? chg.applicationtiming : "before_tax",
                    applicableDays: Array.isArray(chg.applicableDays) && chg.applicableDays.length > 0
                        ? chg.applicableDays.filter(d => validDays.includes(d))
                        : validDays,
                    status: chg.status !== undefined ? (chg.status === true || chg.status === "true") : true,
                }));
            }
        }

        let processedSpecialDayCharges = undefined;
        if (specialDayCharges !== undefined) {
            let parsed = [];
            try {
                parsed = typeof specialDayCharges === 'string' ? JSON.parse(specialDayCharges) : specialDayCharges;
            } catch (err) {
                console.log("Error parsing specialDayCharges:", err);
            }
            if (Array.isArray(parsed)) {
                processedSpecialDayCharges = parsed.map((chg, idx) => ({
                    specialdayid: chg.specialdayid || (idx + 1),
                    eventname: chg.eventname ? String(chg.eventname).trim() : "",
                    startDate: chg.startDate ? String(chg.startDate).trim() : "",
                    endDate: chg.endDate ? String(chg.endDate).trim() : (chg.startDate ? String(chg.startDate).trim() : ""),
                    chargetype: ["percentage", "fixed"].includes(chg.chargetype) ? chg.chargetype : "percentage",
                    chargevalue: typeof chg.chargevalue === "number" ? chg.chargevalue : parseFloat(chg.chargevalue) || 0,
                    applicationtiming: ["before_tax", "after_tax"].includes(chg.applicationtiming) ? chg.applicationtiming : "before_tax",
                    status: chg.status !== undefined ? (chg.status === true || chg.status === "true") : true,
                }));
            }
        }

        let processedOrderTypes = undefined;
        if (ordertypes !== undefined) {
            let parsedOrderTypes = [];
            try {
                parsedOrderTypes = typeof ordertypes === 'string' ? JSON.parse(ordertypes) : ordertypes;
            } catch (err) {
                console.log("Error parsing ordertypes:", err);
            }
            if (Array.isArray(parsedOrderTypes)) {
                const TaxModel = ownerDbConnection.model("Taxes", Tax);
                const orderTypeMapping = { 'Delivery': 1, 'Pickup': 2, 'Takeaway': 3, 'Dine-in': 4 };
                processedOrderTypes = await Promise.all(parsedOrderTypes.map(async type => {
                    let mappedTaxes = [];
                    if (type.taxes && Array.isArray(type.taxes)) {
                        const taxIds = type.taxes.map(t => t.taxid);
                        const taxesDb = await TaxModel.find({ taxid: { $in: taxIds } });
                        mappedTaxes = taxesDb.map(tax => ({
                            taxid: tax.taxid,
                            taxname: tax.taxname,
                            taxtype: tax.taxtype,
                            price: tax.price,
                            taxcomputation: tax.taxcomputation || "exclusive",
                            country: tax.country
                        }));
                    }
                    return {
                        ordertypeid: orderTypeMapping[type.ordertypename] || type.ordertypeid,
                        ordertypename: type.ordertypename,
                        isEnabled: type.isEnabled === true || type.isEnabled === "true",
                        taxes: mappedTaxes
                    };
                }));
            }
        }

        const patch = {};
        if (pos !== undefined) patch.pos = (pos === true || pos === "true");
        if (tablereservation !== undefined) patch.tablereservation = (tablereservation === true || tablereservation === "true");
        if (assigntochef !== undefined) patch.assigntochef = (assigntochef === true || assigntochef === "true");
        if (showbranchonuserside !== undefined) patch.showbranchonuserside = (showbranchonuserside === true || showbranchonuserside === "true");
        if (roundoff !== undefined) {
            const isStatusOn = typeof roundoff === "object" && roundoff !== null
                ? (roundoff.status === true || roundoff.status === "true")
                : (roundoff === true || roundoff === "true");

            if (isStatusOn) {
                const selectedType = typeof roundoff === "object" && roundoff !== null
                    ? (roundoff.roundoffType || roundoff.roundofftype || roundoffType || existing?.roundoff?.roundoffType || "round_up")
                    : (roundoffType || existing?.roundoff?.roundoffType || "round_up");
                patch.roundoff = {
                    status: true,
                    roundoffType: selectedType
                };
            } else {
                patch.roundoff = {
                    status: false
                };
            }
        } else if (roundoffType !== undefined) {
            if (existing?.roundoff?.status) {
                patch["roundoff.roundoffType"] = roundoffType;
            }
        }
        if (taxApplicationMode !== undefined) patch.taxApplicationMode = taxApplicationMode;

        const finalTaxApplicationMode = taxApplicationMode !== undefined ? taxApplicationMode : existing.taxApplicationMode;
        if (finalTaxApplicationMode === "apply_all") {
            patch.itemTaxOverridesBranch = false;
            patch.itemTaxOverridesOrderType = false;
            patch.orderTypeTaxOverridesBranch = false;
        } else {
            if (itemTaxOverridesBranch !== undefined) patch.itemTaxOverridesBranch = (itemTaxOverridesBranch === true || itemTaxOverridesBranch === "true");
            if (itemTaxOverridesOrderType !== undefined) patch.itemTaxOverridesOrderType = (itemTaxOverridesOrderType === true || itemTaxOverridesOrderType === "true");
            if (orderTypeTaxOverridesBranch !== undefined) patch.orderTypeTaxOverridesBranch = (orderTypeTaxOverridesBranch === true || orderTypeTaxOverridesBranch === "true");
        }

        if (inclusiveTaxIncreasesPrice !== undefined) patch.inclusiveTaxIncreasesPrice = (inclusiveTaxIncreasesPrice === true || inclusiveTaxIncreasesPrice === "true");

        if (processedTaxes !== undefined) patch.taxes = processedTaxes;
        if (processedOrderTypes !== undefined) patch.ordertypes = processedOrderTypes;
        if (processedAdditionalCharges !== undefined) patch.additionalCharges = processedAdditionalCharges;
        if (processedSpecialDayCharges !== undefined) patch.specialDayCharges = processedSpecialDayCharges;
        if (kotPrintSetting !== undefined) patch.kotPrintSetting = kotPrintSetting;
        if (orderPrintSetting !== undefined) patch.orderPrintSetting = orderPrintSetting;

        if (afterHoursOrdering !== undefined) {
            let parsedAfterHours = afterHoursOrdering;
            if (typeof afterHoursOrdering === "string") {
                try {
                    parsedAfterHours = JSON.parse(afterHoursOrdering);
                } catch (e) {
                    console.log("Error parsing afterHoursOrdering:", e);
                }
            }
            if (typeof parsedAfterHours === "object" && parsedAfterHours !== null) {
                const validOrderTypes = ["Delivery", "Pickup", "Takeaway", "Dine-in"];
                const allowedTypes = Array.isArray(parsedAfterHours.allowedOrderTypes)
                    ? parsedAfterHours.allowedOrderTypes.filter(ot => validOrderTypes.includes(ot))
                    : [];
                patch.afterHoursOrdering = {
                    status: Boolean(parsedAfterHours.status),
                    allowedOrderTypes: allowedTypes
                };
            }
        }

        if (reservationSettings !== undefined) {
            let parsedResSettings = reservationSettings;
            if (typeof reservationSettings === "string") {
                try {
                    parsedResSettings = JSON.parse(reservationSettings);
                } catch (e) {
                    console.log("Error parsing reservationSettings:", e);
                }
            }
            if (typeof parsedResSettings === "object" && parsedResSettings !== null) {
                const existingResObj = existing?.reservationSettings?.toObject
                    ? existing.reservationSettings.toObject()
                    : (existing?.reservationSettings || {});
                const normalizedRes = resolveBranchReservationSettings({
                    tablereservation: patch.tablereservation ?? existing?.tablereservation,
                    reservationSettings: {
                        ...existingResObj,
                        ...parsedResSettings,
                    },
                });
                const effectiveReservationEnabled = patch.tablereservation !== undefined
                    ? patch.tablereservation
                    : Boolean(existing?.tablereservation);
                if (effectiveReservationEnabled) {
                    const validation = validateDepositPolicySettings(normalizedRes);
                    if (!validation.valid) {
                        return res.status(400).json({ message: validation.message });
                    }
                }
                patch.reservationSettings = normalizedRes;
            }
        }

        if (laborSettings !== undefined && hrmsEnabled) {
            let parsedLaborSettings = laborSettings;
            if (typeof laborSettings === "string") {
                try {
                    parsedLaborSettings = JSON.parse(laborSettings);
                } catch (e) {
                    console.log("Error parsing laborSettings:", e);
                }
            }
            if (typeof parsedLaborSettings === "object" && parsedLaborSettings !== null) {
                const normalizedLabor = normalizeLaborSettings(parsedLaborSettings, existing?.laborSettings);
                if (normalizedLabor.enableGpsGeofence && (normalizedLabor.branchLat === null || normalizedLabor.branchLng === null)) {
                    return res.status(400).json({ message: "Valid branch latitude and longitude are required when GPS geofence is enabled" });
                }
                patch.laborSettings = normalizedLabor;
            }
        }

        if (scaleBarcodeConfig !== undefined) {
            let parsedScaleCfg = scaleBarcodeConfig;
            if (typeof scaleBarcodeConfig === "string") {
                try {
                    parsedScaleCfg = JSON.parse(scaleBarcodeConfig);
                } catch (e) {
                    console.log("Error parsing scaleBarcodeConfig:", e);
                }
            }
            if (typeof parsedScaleCfg === "object" && parsedScaleCfg !== null) {
                patch.scaleBarcodeConfig = normalizeScaleBarcodeConfig(parsedScaleCfg);
            }
        }

        if (!Object.keys(patch).length) {
            return res.status(200).json({ message: "No changes applied", branchSetting: existing });
        }

        const updatedBranchSetting = await BranchSettingModel.findOneAndUpdate(
            { branchid: branch.branchid, businessid: branch.businessid },
            patch,
            { new: true }
        );

        const updatedObj = updatedBranchSetting.toObject ? updatedBranchSetting.toObject() : { ...updatedBranchSetting };
        updatedObj.reservationSettings = resolveBranchReservationSettings(updatedObj);
        updatedObj.laborSettings = normalizeLaborSettings(updatedObj.laborSettings);
        updatedObj.scaleBarcodeConfig = normalizeScaleBarcodeConfig(updatedObj.scaleBarcodeConfig);

        return res.status(200).json({ message: "Branch setting updated successfully", branchSetting: updatedObj });
    } catch (error) {
        console.log("Error updating branch setting:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_branchsetting_by_branchid, update_branchsetting };