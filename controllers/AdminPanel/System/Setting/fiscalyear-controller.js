const FiscalYear = require("../../../../models/AdminPanel/System/Setting/fiscalyear-model");
const { paginateQuery } = require("../../../../utils/paginationHelper");
const { getNextSequence } = require("../../../../utils/atomicCounterHelper");

const check_current_fiscalyear = async (req, res) => {
    try {
        const FiscalYearModel = FiscalYear(req.db);

        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        let foundFiscalYear = await FiscalYearModel.findOne({
            startdate: { $lte: today.toISOString().split('T')[0] },
            enddate: { $gte: today.toISOString().split('T')[0] }
        });

        const allFiscalYears = await FiscalYearModel.find();
        for (const fy of allFiscalYears) {
            const endDate = new Date(fy.enddate + 'T00:00:00.000Z');
            endDate.setUTCHours(0, 0, 0, 0);

            if (today > endDate && fy.status !== "Expired") {
                await FiscalYearModel.findByIdAndUpdate(
                    fy._id,
                    { status: "Expired", updatedAt: new Date().toISOString() }
                );

                if (foundFiscalYear && foundFiscalYear._id.toString() === fy._id.toString()) {
                    foundFiscalYear = null;
                }
            }
        }

        if (foundFiscalYear) {
            return res.status(200).json({
                message: "Current date falls within an active fiscal year.",
                fiscalYear: foundFiscalYear,
                isActive: true,
                suggestedNewFiscalYear: null
            });
        } else {
            const lastFiscalYear = await FiscalYearModel.findOne()
                .sort({ fiscalyearid: -1 })
                .limit(1);

            let calculatedStartDate, calculatedEndDate;
            let shouldCreateNewFiscalYear = false;

            if (lastFiscalYear) {
                const lastFiscalYearEndDate = new Date(lastFiscalYear.enddate + 'T00:00:00.000Z');
                lastFiscalYearEndDate.setUTCHours(0, 0, 0, 0);

                calculatedStartDate = new Date(lastFiscalYearEndDate);
                calculatedStartDate.setUTCDate(calculatedStartDate.getUTCDate() + 1);
                calculatedStartDate.setUTCHours(0, 0, 0, 0);

                calculatedEndDate = new Date(Date.UTC(calculatedStartDate.getUTCFullYear(), 11, 31));
                calculatedEndDate.setUTCHours(0, 0, 0, 0);

                if (today > lastFiscalYearEndDate) shouldCreateNewFiscalYear = true;
                else shouldCreateNewFiscalYear = false;

            } else {
                calculatedStartDate = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
                calculatedStartDate.setUTCHours(0, 0, 0, 0);
                calculatedEndDate = new Date(Date.UTC(today.getUTCFullYear(), 11, 31));
                calculatedEndDate.setUTCHours(0, 0, 0, 0);
                shouldCreateNewFiscalYear = true;
            }

            let createdFiscalYear = null;
            if (shouldCreateNewFiscalYear) {
                const startYear = calculatedStartDate.getUTCFullYear();
                const endYear = calculatedEndDate.getUTCFullYear();

                const fiscalyearName = `${startYear}-${endYear}`;

                const nextFiscalYearId = await getNextSequence(req.db, "admin_fiscalyearid", {
                    seedModel: FiscalYearModel,
                    seedField: "fiscalyearid",
                });

                const newFiscalYearData = new FiscalYearModel({
                    fiscalyearid: nextFiscalYearId,
                    fiscalyear: fiscalyearName,
                    startdate: calculatedStartDate.toISOString().split('T')[0],
                    enddate: calculatedEndDate.toISOString().split('T')[0],
                    status: "Active",
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });

                createdFiscalYear = await newFiscalYearData.save();
            }

            const formatForDisplay = (date) => date.toISOString().split('T')[0];

            let responseFiscalYear = createdFiscalYear || null;
            let responseIsActive = !!createdFiscalYear;

            let suggestedFiscalYearDetails = null;

            if (!createdFiscalYear && !responseIsActive) {
                const suggestedStartYear = calculatedStartDate.getUTCFullYear();
                const suggestedEndYear = calculatedEndDate.getUTCFullYear();
                const suggestedFiscalYearName = `${suggestedStartYear}-${suggestedEndYear}`;

                suggestedFiscalYearDetails = {
                    fiscalyear: suggestedFiscalYearName,
                    startdate: formatForDisplay(calculatedStartDate),
                    enddate: formatForDisplay(calculatedEndDate),
                    status: "Suggested"
                };
            }

            return res.status(200).json({
                message: createdFiscalYear ? "New fiscal year created and active." : "Current date does not fall within any defined fiscal year.",
                fiscalYear: responseFiscalYear,
                isActive: responseIsActive,
                suggestedNewFiscalYear: suggestedFiscalYearDetails
            });
        }

    } catch (error) {
        console.log('Error checking or creating current fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const get_fiscalyear = async (req, res) => {
    try {
        const FiscalYearModel = FiscalYear(req.db);
        const result = await paginateQuery(FiscalYearModel, req.query, {
            searchFields: ['fiscalyearname', 'startdate', 'enddate', 'status'],
            defaultSort: { updatedAt: -1, createdAt: -1 },
        });

        if (result.isPaginated) {
            return res.status(200).json(result);
        }
        return res.status(200).json(result.data);
    } catch (error) {
        console.log('Error retrieving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const add_fiscalyear = async (req, res) => {
    const { fromDate, toDate } = req.body;
    try {
        const FiscalYearModel = FiscalYear(req.db);

        const startDateObj = new Date(fromDate);
        const endDateObj = new Date(toDate);

        if (isNaN(startDateObj.getTime()) || isNaN(endDateObj.getTime())) {
            return res.status(400).json({ message: "Invalid date format provided. Please use YYYY-MM-DD." });
        }
        if (startDateObj > endDateObj) {
            return res.status(400).json({ message: "End date cannot be before start date." });
        }

        const startYear = startDateObj.getFullYear();
        const endYear = endDateObj.getFullYear();

        const fiscalyear = `${startYear}-${endYear}`;

        const existingFiscalYears = await FiscalYearModel.find();

        for (const existingFy of existingFiscalYears) {
            const existingStartDate = new Date(existingFy.startdate);
            const existingEndDate = new Date(existingFy.enddate);

            if (
                (startDateObj >= existingStartDate && startDateObj <= existingEndDate) ||
                (endDateObj >= existingStartDate && endDateObj <= existingEndDate) ||
                (existingStartDate >= startDateObj && existingStartDate <= endDateObj) ||
                (existingEndDate >= startDateObj && existingEndDate <= endDateObj)
            ) {
                return res.status(400).json({ message: "The selected date range overlaps with an existing fiscal year" });
            }
        }

        const nextFiscalYearId = await getNextSequence(req.db, "admin_fiscalyearid", {
            seedModel: FiscalYearModel,
            seedField: "fiscalyearid",
        });

        const fiscalyearData = new FiscalYearModel({
            fiscalyearid: nextFiscalYearId,
            fiscalyear,
            startdate: fromDate,
            enddate: toDate,
            status: "Pending",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        });

        await fiscalyearData.save();
        return res.status(201).json(fiscalyearData);
    } catch (error) {
        console.log('Error saving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const edit_fiscalyear = async (req, res) => {
    try {
        const { fiscalyearId } = req.params;

        if (!fiscalyearId) {
            return res.status(400).json({ message: "Fiscal year ID is required" });
        }

        const FiscalYearModel = FiscalYear(req.db);

        // Try to find by _id first, then by fiscalyearid
        let fiscalyearData = await FiscalYearModel.findOne({ _id: fiscalyearId });

        if (!fiscalyearData) {
            fiscalyearData = await FiscalYearModel.findOne({ fiscalyearid: fiscalyearId });
        }

        if (!fiscalyearData) {
            return res.status(404).json({ message: 'Fiscal year not found' });
        }

        return res.status(200).json(fiscalyearData);
    } catch (error) {
        console.log('Error retrieving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_fiscalyear = async (req, res) => {
    const { fromDate, toDate } = req.body;
    try {
        const { fiscalyearId } = req.params;

        if (!fiscalyearId) {
            return res.status(400).json({ message: "Fiscal year ID is required" });
        }

        const FiscalYearModel = FiscalYear(req.db);

        const startDateObj = new Date(fromDate);
        const endDateObj = new Date(toDate);

        if (isNaN(startDateObj.getTime()) || isNaN(endDateObj.getTime())) {
            return res.status(400).json({ message: "Invalid date format provided. Please use YYYY-MM-DD." });
        }
        if (startDateObj > endDateObj) {
            return res.status(400).json({ message: "End date cannot be before start date." });
        }

        const startYear = startDateObj.getFullYear();
        const endYear = endDateObj.getFullYear();
        const generatedFiscalYear = `${startYear}-${endYear}`;

        // Find the fiscal year to update
        let fiscalyearToUpdate = await FiscalYearModel.findOne({ _id: fiscalyearId });

        if (!fiscalyearToUpdate) {
            fiscalyearToUpdate = await FiscalYearModel.findOne({ fiscalyearid: fiscalyearId });
        }

        if (!fiscalyearToUpdate) {
            return res.status(404).json({ message: "Fiscal year not found" });
        }

        const existingFiscalYears = await FiscalYearModel.find({
            _id: { $ne: fiscalyearToUpdate._id },
            fiscalyearid: { $ne: fiscalyearToUpdate.fiscalyearid }
        });

        for (const existingFy of existingFiscalYears) {
            const existingStartDate = new Date(existingFy.startdate);
            const existingEndDate = new Date(existingFy.enddate);

            if (
                (startDateObj >= existingStartDate && startDateObj <= existingEndDate) ||
                (endDateObj >= existingStartDate && endDateObj <= existingEndDate) ||
                (existingStartDate >= startDateObj && existingStartDate <= endDateObj) ||
                (existingEndDate >= startDateObj && existingEndDate <= endDateObj)
            ) {
                return res.status(400).json({ message: "The selected date range overlaps with an existing fiscal year" });
            }
        }

        const fiscalyearData = await FiscalYearModel.findByIdAndUpdate(
            fiscalyearToUpdate._id,
            { fiscalyear: generatedFiscalYear, startdate: fromDate, enddate: toDate, updatedAt: new Date().toISOString() },
            { new: true }
        );

        if (!fiscalyearData) return res.status(404).json({ message: 'Fiscal year not found' });
        return res.status(200).json(fiscalyearData);
    } catch (error) {
        console.log('Error saving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const delete_fiscalyear = async (req, res) => {
    try {
        const { fiscalyearId } = req.params;

        if (!fiscalyearId) {
            return res.status(400).json({ message: "Fiscal year ID is required" });
        }

        const FiscalYearModel = FiscalYear(req.db);

        // Try to find by _id first, then by fiscalyearid
        let fiscalyearData = await FiscalYearModel.findOne({ _id: fiscalyearId });

        if (!fiscalyearData) {
            fiscalyearData = await FiscalYearModel.findOne({ fiscalyearid: fiscalyearId });
        }

        if (!fiscalyearData) {
            return res.status(404).json({ message: 'Fiscal year not found' });
        }

        await FiscalYearModel.deleteOne({ _id: fiscalyearData._id });
        return res.status(200).json({ message: 'Fiscal year deleted successfully' });
    } catch (error) {
        console.log('Error deleting fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { check_current_fiscalyear, get_fiscalyear, add_fiscalyear, edit_fiscalyear, update_fiscalyear, delete_fiscalyear };