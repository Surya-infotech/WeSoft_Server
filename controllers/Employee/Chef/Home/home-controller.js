const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Employee_Owner = require("../../../../models/Owner/Main/employee-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

const get_chef_dashboard_counts = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
        const employeeId = parseInt(req.params.employeeId);
        const now = new Date();
        const last12HoursIso = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
        const nowIso = now.toISOString();

        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);

        const results = await OrderModel.aggregate([
            {
                $match: {
                    branchid: branchId,
                    orderstatus: { $ne: "Cancelled" },
                    "kotDetails.kotGeneratedAt": { $gte: last12HoursIso, $lte: nowIso }
                }
            },
            { $unwind: "$kotDetails" },
            { $unwind: "$kotDetails.kotItems" },
            {
                $match: {
                    "kotDetails.kotGeneratedAt": { $gte: last12HoursIso, $lte: nowIso },
                    "kotDetails.kotItems.assignedToEmployeeId": employeeId
                }
            },
            {
                $group: {
                    _id: null,
                    assignedItems: { $sum: { $cond: [{ $eq: ["$kotDetails.kotItems.itemStatus", "Assigned"] }, 1, 0] } },
                    preparingItems: { $sum: { $cond: [{ $eq: ["$kotDetails.kotItems.itemStatus", "Preparing"] }, 1, 0] } },
                    readyToServeItems: { $sum: { $cond: [{ $eq: ["$kotDetails.kotItems.itemStatus", "Ready to Serve"] }, 1, 0] } },
                    completedItems: { $sum: { $cond: [{ $eq: ["$kotDetails.kotItems.itemStatus", "Completed"] }, 1, 0] } }
                }
            },
            { $project: { _id: 0, itemcount: { assignedItems: "$assignedItems", preparingItems: "$preparingItems", readyToServeItems: "$readyToServeItems", completedItems: "$completedItems" } } }
        ]);

        const counts = results.length > 0 ? results[0] : { itemcount: { assignedItems: 0, preparingItems: 0, readyToServeItems: 0, completedItems: 0 } };

        return res.status(200).json(counts);

    } catch (error) {
        console.log("Error fetching chef dashboard counts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Calendar-week UI buckets; merges `$ceil(dayOfMonth/7)` aggregation weeks via `dayToCalendarWeekMap`. */
const get_employee_item_counts_weekly = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
        const employeeId = parseInt(req.params.employeeId);
        const timeZone = req.query.timezone;

        const now = new Date();
        const nowInTimezone = new Date(now.toLocaleString("en-US", { timeZone: timeZone }));

        const startOfMonthIso = `${nowInTimezone.getFullYear()}-${String(nowInTimezone.getMonth() + 1).padStart(2, '0')}-01T00:00:00.000Z`;
        const endOfMonthIso = `${nowInTimezone.getFullYear()}-${String(nowInTimezone.getMonth() + 1).padStart(2, '0')}-${String(new Date(nowInTimezone.getFullYear(), nowInTimezone.getMonth() + 1, 0).getDate()).padStart(2, '0')}T23:59:59.999Z`;

        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const EmployeeModel = ownerDbConnection.model("Employee", Employee_Owner);
        const specificEmployee = await EmployeeModel.findOne({
            employeeid: employeeId,
            branchid: branchId,
            status: true,
            availabilitystatus: "Active"
        }).select('employeeid');

        if (!specificEmployee) {
            return res.status(404).json({ message: "Employee not found or inactive." });
        }

        const results = await OrderModel.aggregate([
            {
                $match: {
                    branchid: branchId,
                    orderstatus: { $ne: "Cancelled" },
                    "kotDetails.kotGeneratedAt": { $gte: startOfMonthIso, $lte: endOfMonthIso }
                }
            },
            { $unwind: "$kotDetails" },
            { $unwind: "$kotDetails.kotItems" },
            {
                $match: {
                    "kotDetails.kotGeneratedAt": { $gte: startOfMonthIso, $lte: endOfMonthIso },
                    "kotDetails.kotItems.assignedToEmployeeId": employeeId
                }
            },
            {
                $addFields: {
                    kotDate: { $dateFromString: { dateString: "$kotDetails.kotGeneratedAt" } }
                }
            },
            {
                $addFields: {
                    weekOfMonth: {
                        $ceil: {
                            $divide: [
                                { $dayOfMonth: "$kotDate" },
                                7
                            ]
                        }
                    },
                    dayOfMonth: { $dayOfMonth: "$kotDate" },
                    dayOfWeek: { $dayOfWeek: "$kotDate" }
                }
            },
            {
                $group: {
                    _id: {
                        employeeId: "$kotDetails.kotItems.assignedToEmployeeId",
                        week: "$weekOfMonth",
                        day: "$dayOfMonth"
                    },
                    completedItems: {
                        $sum: {
                            $cond: [
                                { $eq: ["$kotDetails.kotItems.itemStatus", "Completed"] },
                                1,
                                0
                            ]
                        }
                    }
                }
            },
            {
                $group: {
                    _id: {
                        employeeId: "$_id.employeeId",
                        week: "$_id.week"
                    },
                    dailyData: {
                        $push: {
                            day: "$_id.day",
                            completedItems: "$completedItems"
                        }
                    },
                    weekCompletedItems: { $sum: "$completedItems" }
                }
            },
            {
                $group: {
                    _id: "$_id.employeeId",
                    weeklyData: {
                        $push: {
                            week: "$_id.week",
                            dailyData: "$dailyData",
                            weekCompletedItems: "$weekCompletedItems"
                        }
                    },
                    totalCompletedItems: { $sum: "$weekCompletedItems" }
                }
            }
        ]);

        const currentMonth = nowInTimezone.getMonth() + 1;
        const currentYear = nowInTimezone.getFullYear();
        const currentDayOfMonth = nowInTimezone.getDate();
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        // Calculate week number using same logic as aggregation: ceil(dayOfMonth / 7)
        const currentWeekNumber = Math.ceil(currentDayOfMonth / 7);

        const completeEmployeeData = {
            employeeId: employeeId,
            totalCompletedItems: 0,
            weeklyData: []
        };

        const completeWeeklyData = [];
        const firstDayOfMonth = new Date(currentYear, currentMonth - 1, 1);
        const firstDayOfWeek = firstDayOfMonth.getDay();
        const firstSunday = new Date(currentYear, currentMonth - 1, 1 - firstDayOfWeek);

        // Calculate the last day of the month
        const lastDayOfMonth = new Date(currentYear, currentMonth, 0);
        const totalDaysInMonth = lastDayOfMonth.getDate();
        const lastDayOfWeek = lastDayOfMonth.getDay();
        const lastSunday = new Date(currentYear, currentMonth - 1, totalDaysInMonth + (6 - lastDayOfWeek));

        let currentDate = new Date(firstSunday);
        let calendarWeekNumber = 1;
        const dayToCalendarWeekMap = new Map(); // Map day of month -> calendar week number

        // Iterate through all weeks that contain days from the current month
        while (currentDate.getTime() <= lastSunday.getTime()) {
            const dailyData = [];
            const weekStartDate = new Date(currentDate);

            for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
                const dayOfMonth = currentDate.getDate();
                const dayName = dayNames[dayOfWeek];

                if (currentDate.getMonth() === currentMonth - 1) {
                    dailyData.push({
                        day: dayOfMonth,
                        dayName: dayName,
                        completedItems: 0
                    });
                    // Map this day to the current calendar week
                    dayToCalendarWeekMap.set(dayOfMonth, calendarWeekNumber);
                } else {
                    dailyData.push({
                        day: null,
                        dayName: dayName,
                        completedItems: 0
                    });
                }

                currentDate.setDate(currentDate.getDate() + 1);
            }

            // Check if this calendar week has any days from the current month
            let hasDaysInMonth = false;
            for (let i = 0; i < 7; i++) {
                const checkDate = new Date(weekStartDate);
                checkDate.setDate(weekStartDate.getDate() + i);
                if (checkDate.getMonth() === currentMonth - 1) {
                    hasDaysInMonth = true;
                    break;
                }
            }

            // If no day in this week belongs to current month, skip this week
            if (!hasDaysInMonth) {
                continue;
            }

            // Determine if this is the current week by checking if currentDayOfMonth is in this calendar week
            const isCurrentWeek = Array.from(dayToCalendarWeekMap.entries())
                .some(([day, week]) => week === calendarWeekNumber && day === currentDayOfMonth);

            completeWeeklyData.push({
                week: calendarWeekNumber,
                dailyData: dailyData,
                weekCompletedKots: 0,
                isCurrentWeek: isCurrentWeek
            });

            calendarWeekNumber++;
        }

        completeEmployeeData.weeklyData = completeWeeklyData;

        if (results.length > 0) {
            const employeeData = results[0];
            completeEmployeeData.totalCompletedItems = employeeData.totalCompletedItems || 0;

            if (employeeData.weeklyData && Array.isArray(employeeData.weeklyData)) {
                employeeData.weeklyData.forEach(weekData => {
                    if (weekData.dailyData && Array.isArray(weekData.dailyData)) {
                        weekData.dailyData.forEach(dayData => {
                            const calendarWeekNumber = dayToCalendarWeekMap.get(dayData.day);
                            if (calendarWeekNumber) {
                                const weekIndex = completeEmployeeData.weeklyData.findIndex(w => w.week === calendarWeekNumber);
                                if (weekIndex !== -1) {
                                    const dayIndex = completeEmployeeData.weeklyData[weekIndex].dailyData.findIndex(d => d.day === dayData.day);
                                    if (dayIndex !== -1) {
                                        completeEmployeeData.weeklyData[weekIndex].dailyData[dayIndex].completedItems = dayData.completedItems;
                                    }
                                }
                            }
                        });
                    }
                });
            }

            // Recalculate week totals after mapping daily data
            completeEmployeeData.weeklyData.forEach(week => {
                week.weekCompletedKots = week.dailyData.reduce((total, day) => total + day.completedItems, 0);
            });
        } else {
            // If no results, calculate week totals from zero values
            completeEmployeeData.weeklyData.forEach(week => {
                week.weekCompletedKots = week.dailyData.reduce((total, day) => total + day.completedItems, 0);
            });
        }

        const counts = {
            month: currentMonth,
            year: currentYear,
            currentWeekNumber: currentWeekNumber,
            weeklyData: completeEmployeeData.weeklyData
        };

        return res.status(200).json(counts);

    } catch (error) {
        console.log("Error fetching employee item counts weekly:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_chef_dashboard_counts, get_employee_item_counts_weekly };