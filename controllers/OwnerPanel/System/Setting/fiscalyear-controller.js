const { getDatabaseConnection } = require("../../../../src/dbManager");
const Owner = require("../../../../models/UserType/owner-model");
const FiscalYear = require("../../../../models/Owner/System/Setting/fiscalyear-model");

const check_current_fiscalyear = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        let foundFiscalYear = await FiscalYearModel.findOne({
            ownerid: owner.ownerid,
            startdate: { $lte: today.toISOString().split('T')[0] },
            enddate: { $gte: today.toISOString().split('T')[0] }
        });

        const allFiscalYears = await FiscalYearModel.find({ ownerid: owner.ownerid });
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

            const lastFiscalYear = await FiscalYearModel.findOne({ ownerid: owner.ownerid })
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

                const maxFiscalYearId = await FiscalYearModel.findOne().sort({ fiscalyearid: -1 });
                const nextFiscalYearId = maxFiscalYearId ? parseInt(maxFiscalYearId.fiscalyearid) + 1 : 1;

                const newFiscalYearData = new FiscalYearModel({
                    ownerid: owner.ownerid,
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
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const fiscalyear = await FiscalYearModel.find().sort({ updatedAt: -1 });
        if (!fiscalyear) return res.status(404).json({ message: 'Fiscal year not found' });

        const { search, sortBy, order, page, limit, all } = req.query;
        let pagedFiscalYears = [...fiscalyear];

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            pagedFiscalYears = pagedFiscalYears.filter(fy =>
                (fy.fiscalyear && fy.fiscalyear.toLowerCase().includes(q)) ||
                (fy.startdate && fy.startdate.toLowerCase().includes(q)) ||
                (fy.enddate && fy.enddate.toLowerCase().includes(q)) ||
                (fy.status && fy.status.toLowerCase().includes(q))
            );
        }

        if (sortBy) {
            const isAsc = order === "asc";
            pagedFiscalYears.sort((a, b) => {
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
            const totalRecords = pagedFiscalYears.length;
            const totalPages = Math.ceil(totalRecords / pageSize) || 1;
            const sliced = pagedFiscalYears.slice((currentPage - 1) * pageSize, currentPage * pageSize);
            return res.status(200).json({
                fiscalYears: sliced,
                totalRecords,
                totalPages,
                currentPage,
                pageSize,
                isPaginated: true
            });
        }

        return res.status(200).json(fiscalyear);
    } catch (error) {
        console.log('Error retrieving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
}

const add_fiscalyear = async (req, res) => {
    const { fromDate, toDate } = req.body;
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

        const startDateObj = new Date(fromDate);
        const endDateObj = new Date(toDate);

        if (isNaN(startDateObj.getTime()) || isNaN(endDateObj.getTime())) return res.status(400).json({ message: "Invalid date format provided. Please use YYYY-MM-DD." });
        if (startDateObj > endDateObj) return res.status(400).json({ message: "End date cannot be before start date." });

        const startYear = startDateObj.getFullYear();
        const endYear = endDateObj.getFullYear();

        const fiscalyear = `${startYear}-${endYear}`;

        const existingFiscalYears = await FiscalYearModel.find({ ownerid: owner.ownerid });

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

        const maxFiscalYearId = await FiscalYearModel.findOne().sort({ fiscalyearid: -1 });
        const nextFiscalYearId = maxFiscalYearId ? parseInt(maxFiscalYearId.fiscalyearid) + 1 : 1;

        const fiscalyearData = new FiscalYearModel({
            ownerid: owner.ownerid,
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
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });
        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);
        const fiscalyearData = await FiscalYearModel.findOne({ _id: req.params.fiscalyearId });
        if (!fiscalyearData) return res.status(404).json({ message: 'Fiscal year not found' });
        return res.status(200).json(fiscalyearData);
    } catch (error) {
        console.log('Error retrieving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
};

const update_fiscalyear = async (req, res) => {
    const { fromDate, toDate } = req.body;
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);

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

        const existingFiscalYears = await FiscalYearModel.find({
            ownerid: owner.ownerid,
            _id: { $ne: req.params.fiscalyearId }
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
                return res.status(400).json({ message: "The selected date range overlaps with an existing fiscal year." });
            }
        }

        const fiscalyearData = await FiscalYearModel.findByIdAndUpdate(
            req.params.fiscalyearId,
            { fiscalyear: generatedFiscalYear, startdate: fromDate, enddate: toDate, updatedAt: new Date().toISOString() },
            { new: true }
        );

        if (!fiscalyearData) return res.status(404).json({ message: 'Fiscal year not found' });
        return res.status(200).json(fiscalyearData);
    } catch (error) {
        console.log('Error saving fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
}

const delete_fiscalyear = async (req, res) => {
    try {
        const owner = await Owner(req.db).findOne({ _id: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found" });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner" });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const FiscalYearModel = ownerDbConnection.model("FiscalYear", FiscalYear);
        const fiscalyearData = await FiscalYearModel.findOneAndDelete({ _id: req.params.fiscalyearId });

        if (!fiscalyearData) return res.status(404).json({ message: 'Fiscal year not found' });
        return res.status(200).json({ message: 'Fiscal year deleted successfully' });
    } catch (error) {
        console.log('Error deleting fiscal year:', error);
        return res.status(500).json({ message: "Server error" });
    }
}

module.exports = { update_fiscalyear, get_fiscalyear, add_fiscalyear, delete_fiscalyear, edit_fiscalyear, check_current_fiscalyear };