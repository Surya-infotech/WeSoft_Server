const mongoose = require("mongoose");

const branchhoursSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    branchid: {
        type: Number,
        require: true,
    },
    timezone: {
        type: String,
        require: true,
    },
    workinghours: [
        {
            dayid: {
                type: Number,
                required: true,
            },
            dayname: {
                type: String,
                required: true,
            },
            openingtime: {
                openingtimeHour: {
                    type: Number,
                    min: 1,
                    max: 12
                },
                openingtimeMinute: {
                    type: Number,
                    min: 0,
                    max: 59,
                    default: 0
                },
                openingperiod: {
                    type: String,
                    enum: ["AM", "PM"]
                },
            },
            closingtime: {
                closeingtimeHour: {
                    type: Number,
                    min: 1,
                    max: 12
                },
                closeingtimeMinute: {
                    type: Number,
                    min: 0,
                    max: 59,
                    default: 0
                },
                closeingperiod: {
                    type: String,
                    enum: ["AM", "PM"]
                },
            },
            breaktimes: [
                {
                    breakstarttime: {
                        breakstarttimeHour: {
                            type: Number,
                            min: 1,
                            max: 12
                        },
                        breakstarttimeMinute: {
                            type: Number,
                            min: 0,
                            max: 59,
                            default: 0
                        },
                        breakstartperiod: {
                            type: String,
                            enum: ["AM", "PM"]
                        },
                    },
                    breakendtime: {
                        breakendtimeHour: {
                            type: Number,
                            min: 1,
                            max: 12
                        },
                        breakendtimeMinute: {
                            type: Number,
                            min: 0,
                            max: 59,
                            default: 0
                        },
                        breakendperiod: {
                            type: String,
                            enum: ["AM", "PM"]
                        },
                    },
                }
            ],
            dayoff: {
                type: Boolean,
                required: true,
            }
        }
    ],
    createdAt: {
        type: String,
        require: true,
    },
    updatedAt: {
        type: String,
        require: true
    }
});

module.exports = branchhoursSchema;