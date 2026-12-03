const { getDatabaseConnection } = require("../../../../src/dbManager");
const Owner = require("../../../../models/UserType/owner-model");
const Area = require("../../../../models/Owner/ManageTable/area-model");
const Table = require("../../../../models/Owner/ManageTable/table-model");
const {
    attachUpcomingWarningsToTables,
    resolveTableLayout,
} = require("../../../../utils/reservationSlotHelper");

const get_tables_by_branch = async (req, res) => {
    try {
        const { ownerId, branchId } = req.params;
        const includeFloor = String(req.query.includeFloor || "").toLowerCase() === "true";

        const owner = await Owner(req.db).findOne({ ownerid: ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const branchIdNum = parseInt(branchId);
        const AreaModel = ownerDbConnection.models.Area || ownerDbConnection.model("Area", Area);
        const TableModel = ownerDbConnection.models.Table || ownerDbConnection.model("Table", Table);

        const [rawTables, areaDocs] = await Promise.all([
            TableModel.find({
                ownerid: parseInt(ownerId),
                branchid: branchIdNum,
                status: true,
            }).sort({ areaname: 1, tableno: 1 }).lean(),
            includeFloor ? AreaModel.find().sort({ areaname: 1 }).lean() : Promise.resolve([]),
        ]);

        const { tables: enrichedTables, reservationSettings, timezone } =
            await attachUpcomingWarningsToTables({
                ownerDbConnection,
                branchId: branchIdNum,
                tables: rawTables,
                includeCustomerDetails: true,
            });

        // Group tables by areaname and enrich with upcomingReservations + layout
        const areaWiseTables = [];
        const areaMap = new Map();
        const areaDocById = new Map();
        for (const a of areaDocs) {
            if (a?.areaid != null) areaDocById.set(Number(a.areaid), a);
        }

        enrichedTables.forEach((table) => {
            const areaName = table.areaname;
            const tableBookings = table.upcomingReservations || [];

            if (!areaMap.has(areaName)) {
                const areaList = [];
                areaMap.set(areaName, areaList);
                const areaMeta = areaDocById.get(Number(table.areaid));
                areaWiseTables.push({
                    areaid: table.areaid,
                    areaname: areaName,
                    floorCanvas: areaMeta?.floorCanvas || { gridEnabled: true, widthRatio: 16, heightRatio: 10 },
                    tables: areaList,
                });
            }

            const areaBucket = areaMap.get(areaName);
            const tableObj = {
                ...table,
                layout: resolveTableLayout(table, areaBucket.length),
                tablereservation: tableBookings.length > 0,
                nextReservationTime: tableBookings[0]?.reservationtime || null,
            };
            areaBucket.push(tableObj);
        });

        if (includeFloor) {
            return res.status(200).json({
                areaWiseTables,
                reservationSettings,
                timezone,
            });
        }

        return res.status(200).json(areaWiseTables);
    } catch (error) {
        console.log("Error fetching tables by branch:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_tables_by_branch };