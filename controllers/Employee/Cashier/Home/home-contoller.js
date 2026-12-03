const OrderSchema = require("../../../../models/Owner/Home/Order-model");
const Branch = require("../../../../models/Owner/Main/branch-model");
const Owner = require("../../../../models/UserType/owner-model");
const { getDatabaseConnection } = require("../../../../src/dbManager");

/** @param {import("mongoose").Document | object | null} branchDoc */
function branchCurrencyPayload(branchDoc) {
    if (!branchDoc) return null;
    const d = typeof branchDoc.toObject === "function" ? branchDoc.toObject() : branchDoc;
    const places = typeof d.decimal === "number" ? d.decimal : parseInt(String(d.decimal), 10);
    return {
        symbol: d.currencysymbol ?? "",
        position: d.currencyposition ?? "",
        decimal: d.decimalseparator ?? ".",
        thousand: d.thousandseparator ?? ",",
        decimalplace: Number.isFinite(places) ? places : 2,
    };
}

const get_cashier_dashboard_counts = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
        const now = new Date();
        const last12HoursIso = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
        const nowIso = now.toISOString();

        const owner = await Owner(req.db).findOne({ ownerid: req.params.ownerId });
        if (!owner) return res.status(404).json({ message: "Owner not found." });
        if (!owner.dbName) return res.status(400).json({ message: "Database not found for this owner." });

        const ownerDbConnection = await getDatabaseConnection(owner.dbName);
        const OrderModel = ownerDbConnection.model("Order", OrderSchema);
        const BranchModel = ownerDbConnection.model("Branch", Branch);
        const branchData = await BranchModel.findOne({ branchid: branchId });
        if (!branchData) return res.status(404).json({ message: "Branch not found." });

        const results = await OrderModel.aggregate([
            {
                $match: {
                    branchid: branchId,
                    createdAt: { $gte: last12HoursIso, $lte: nowIso }
                }
            },
            {
                $group: {
                    _id: null,
                    pendingOrders: { $sum: { $cond: [{ $eq: ["$orderstatus", "Pending"] }, 1, 0] } },
                    preparingOrders: { $sum: { $cond: [{ $eq: ["$orderstatus", "Preparing"] }, 1, 0] } },
                    completedOrders: {
                        $sum: {
                            $cond: [
                                { $in: ["$orderstatus", ["Completed", "Delivered"]] },
                                1,
                                0,
                            ],
                        },
                    },
                    unpaidOrders: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $in: ["$orderstatus", ["Completed", "Delivered"]] },
                                        { $eq: ["$paymentstatus", "UnPaid"] },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },
                    pendingAmount: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $in: ["$orderstatus", ["Completed", "Delivered"]] },
                                        { $eq: ["$paymentstatus", "UnPaid"] },
                                    ],
                                },
                                "$totalprice",
                                0,
                            ],
                        },
                    },
                    paidAmount: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $in: ["$orderstatus", ["Completed", "Delivered"]] },
                                        { $eq: ["$paymentstatus", "Paid"] },
                                    ],
                                },
                                "$totalprice",
                                0,
                            ],
                        },
                    },
                }
            },
            { $project: { _id: 0, ordercount: { pendingOrders: "$pendingOrders", preparingOrders: "$preparingOrders", completedOrders: "$completedOrders", unpaidOrders: "$unpaidOrders", pendingAmount: { $ifNull: ["$pendingAmount", 0] }, paidAmount: { $ifNull: ["$paidAmount", 0] } } } }
        ]);

        const counts = results.length > 0 ? results[0] : { ordercount: { pendingOrders: 0, preparingOrders: 0, completedOrders: 0, unpaidOrders: 0, pendingAmount: 0, paidAmount: 0 } };
        return res.status(200).json({
            ...counts,
            currency: branchCurrencyPayload(branchData),
        });
    } catch (error) {
        console.log("Error fetching cashier dashboard counts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

/** Calendar-week UI buckets; merges `$ceil(dayOfMonth/7)` aggregation weeks via `dayToCalendarWeekMap`. */
const get_current_month_kot_counts = async (req, res) => {
    try {
        const branchId = parseInt(req.params.branchId);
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

        const results = await OrderModel.aggregate([
            {
                $match: {
                    branchid: branchId,
                    createdAt: { $gte: startOfMonthIso, $lte: endOfMonthIso },
                    orderstatus: { $in: ["Completed", "Delivered"] },
                    paymentstatus: "Paid"
                }
            },
            {
                $addFields: {
                    orderDate: { $dateFromString: { dateString: "$createdAt" } }
                }
            },
            {
                $addFields: {
                    weekOfMonth: {
                        $ceil: {
                            $divide: [
                                { $dayOfMonth: "$orderDate" },
                                7
                            ]
                        }
                    },
                    dayOfMonth: { $dayOfMonth: "$orderDate" },
                    dayOfWeek: { $dayOfWeek: "$orderDate" }
                }
            },
            {
                $group: {
                    _id: {
                        week: "$weekOfMonth",
                        day: "$dayOfMonth"
                    },
                    totalOrders: { $sum: 1 }
                }
            },
            { $sort: { "_id.week": 1, "_id.day": 1 } },
            {
                $group: {
                    _id: "$_id.week",
                    dailyData: {
                        $push: {
                            day: "$_id.day",
                            totalOrders: "$totalOrders"
                        }
                    },
                    weekTotalOrders: { $sum: "$totalOrders" }
                }
            },
            { $sort: { _id: 1 } },
            {
                $project: {
                    _id: 0,
                    week: "$_id",
                    dailyData: "$dailyData",
                    weekTotalOrders: "$weekTotalOrders"
                }
            }
        ]);

        const currentMonth = nowInTimezone.getMonth() + 1;
        const currentYear = nowInTimezone.getFullYear();
        const currentDayOfMonth = nowInTimezone.getDate();
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        // Calculate week number using same logic as aggregation: ceil(dayOfMonth / 7)
        const currentWeekNumber = Math.ceil(currentDayOfMonth / 7);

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
                        totalOrders: 0
                    });
                    // Map this day to the current calendar week
                    dayToCalendarWeekMap.set(dayOfMonth, calendarWeekNumber);
                } else {
                    dailyData.push({
                        day: null,
                        dayName: dayName,
                        totalOrders: 0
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
                weekTotalOrders: 0,
                isCurrentWeek: isCurrentWeek
            });

            calendarWeekNumber++;
        }

        if (results && results.length > 0) {
            results.forEach(weekData => {
                if (weekData.dailyData && Array.isArray(weekData.dailyData)) {
                    weekData.dailyData.forEach(dayData => {
                        const calendarWeekNumber = dayToCalendarWeekMap.get(dayData.day);
                        if (calendarWeekNumber) {
                            const weekIndex = completeWeeklyData.findIndex(w => w.week === calendarWeekNumber);
                            if (weekIndex !== -1) {
                                const dayIndex = completeWeeklyData[weekIndex].dailyData.findIndex(d => d.day === dayData.day);
                                if (dayIndex !== -1) {
                                    completeWeeklyData[weekIndex].dailyData[dayIndex].totalOrders = dayData.totalOrders;
                                }
                            }
                        }
                    });
                }
            });

            // Recalculate week totals after mapping daily data
            completeWeeklyData.forEach(week => {
                week.weekTotalOrders = week.dailyData.reduce((total, day) => total + day.totalOrders, 0);
            });
        } else {
            // If no results, calculate week totals from zero values
            completeWeeklyData.forEach(week => {
                week.weekTotalOrders = week.dailyData.reduce((total, day) => total + day.totalOrders, 0);
            });
        }

        const counts = {
            month: currentMonth,
            year: currentYear,
            currentWeekNumber: currentWeekNumber,
            weeklyData: completeWeeklyData
        };
        return res.status(200).json(counts);

    } catch (error) {
        console.log("Error fetching current month KOT counts:", error);
        return res.status(500).json({ message: "Server error" });
    }
};

module.exports = { get_cashier_dashboard_counts, get_current_month_kot_counts };