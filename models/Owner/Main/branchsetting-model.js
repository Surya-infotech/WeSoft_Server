const mongoose = require("mongoose");

const branchsettingSchema = new mongoose.Schema({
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
    pos: {
        type: Boolean,
        require: true,
    },
    taxes: [
        {
            taxid: {
                type: Number,
                required: true,
            },
            taxname: {
                type: String,
                required: true,
            },
            taxtype: {
                type: String,
                enum: ["fixed", "percentage"],
                required: true,
            },
            price: {
                type: Number,
                require: true,
            },
            taxcomputation: {
                type: String,
                enum: ["inclusive", "exclusive"],
                default: "exclusive",
            },
            country: {
                type: String,
                required: false,
            }
        }
    ],
    tablereservation: {
        type: Boolean,
        default: false,
    },
    reservationSettings: {
        defaultDurationMinutes: {
            type: Number,
            default: 90,
        },
        bufferMinutes: {
            type: Number,
            default: 15,
        },
        holdPendingSlots: {
            type: Boolean,
            default: true,
        },
        allowCustomerTablePick: {
            type: Boolean,
            default: true,
        },
        posWarningMinutesBefore: {
            type: Number,
            default: 60,
        },
        noShowGraceMinutes: {
            type: Number,
            default: 15,
        },
        requireDeposit: {
            type: Boolean,
            default: false,
        },
        depositTrigger: {
            type: String,
            enum: ["always", "min_party_size", "peak_hours", "vip_areas"],
            default: "min_party_size",
        },
        minPartySizeForDeposit: {
            type: Number,
            default: 6,
        },
        peakDays: {
            type: [String],
            default: ["Fri", "Sat", "Sun"],
        },
        peakStartTime: {
            type: String,
            default: "18:00",
        },
        peakEndTime: {
            type: String,
            default: "23:00",
        },
        vipAreaIds: {
            type: [Number],
            default: [],
        },
        vipMembershipWaivesDeposit: {
            type: Boolean,
            default: false,
        },
        depositMode: {
            type: String,
            enum: ["flat_per_booking", "per_guest"],
            default: "flat_per_booking",
        },
        depositAmount: {
            type: Number,
            default: 0,
            min: 0,
        },
        pendingPaymentHoldMinutes: {
            type: Number,
            default: 15,
        },
        freeCancellationHoursBefore: {
            type: Number,
            default: 24,
        },
        partialRefundHoursBefore: {
            type: Number,
            default: 4,
        },
        partialRefundPercent: {
            type: Number,
            default: 50,
        },
        forfeitOnNoShow: {
            type: Boolean,
            default: true,
        },
        ifDepositExceedsBill: {
            type: String,
            enum: ["no_refund", "refund_difference"],
            default: "no_refund",
        },
    },
    laborSettings: {
        earlyClockInGraceMins: {
            type: Number,
            default: 10,
        },
        lateClockInThresholdMins: {
            type: Number,
            default: 10,
        },
        requireScheduleToClockIn: {
            type: Boolean,
            default: false,
        },
        autoPaidBreakMinutes: {
            type: Number,
            default: 0,
        },
        enableGpsGeofence: {
            type: Boolean,
            default: false,
        },
        branchLat: {
            type: Number,
            default: null,
        },
        branchLng: {
            type: Number,
            default: null,
        },
        radiusMeters: {
            type: Number,
            default: 150,
        },
    },
    assigntochef: {
        type: Boolean,
        default: false,
    },
    showbranchonuserside: {
        type: Boolean,
        default: true,
    },
    roundoff: {
        status: {
            type: Boolean,
            default: false,
        },
        roundoffType: {
            type: String,
            enum: ["round_up", "round_down", "nearest_integer", "nearest_05", "nearest_10"],
            required: false,
        },
    },
    scaleBarcodeConfig: {
        enabled: {
            type: Boolean,
            default: false,
        },
        prefixes: {
            type: [String],
            default: ["20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "02"],
        },
        mode: {
            type: String,
            enum: ["weight_embedded", "price_embedded"],
            default: "weight_embedded",
        },
        pluDigits: {
            type: Number,
            default: 5,
        },
        valueDigits: {
            type: Number,
            default: 5,
        },
        valueDecimals: {
            type: Number,
            default: 3,
        },
        useExactEmbeddedPrice: {
            type: Boolean,
            default: true,
        },
        hasMiddleCheckDigit: {
            type: Boolean,
            default: false,
        },
    },
    afterHoursOrdering: {
        status: {
            type: Boolean,
            default: false,
        },
        allowedOrderTypes: [
            {
                type: String,
                enum: ["Delivery", "Pickup", "Takeaway", "Dine-in"],
            }
        ]
    },
    ordertypes: [
        {
            ordertypeid: {
                type: Number,
                required: true,
            },
            ordertypename: {
                type: String,
                enum: ["Delivery", "Pickup", "Takeaway", "Dine-in"],
                required: true,
            },
            isEnabled: {
                type: Boolean,
                default: true,
            },
            taxes: [
                {
                    taxid: {
                        type: Number,
                        required: true,
                    },
                    taxname: {
                        type: String,
                        required: true,
                    },
                    taxtype: {
                        type: String,
                        enum: ["fixed", "percentage"],
                        required: true,
                    },
                    price: {
                        type: Number,
                        require: true,
                    },
                    taxcomputation: {
                        type: String,
                        enum: ["inclusive", "exclusive"],
                        default: "exclusive",
                    },
                    country: {
                        type: String,
                        required: false,
                    }
                }
            ]
        }
    ],
    taxApplicationMode: {
        type: String,
        enum: ["apply_all", "custom_override"],
        default: "apply_all",
    },
    itemTaxOverridesBranch: {
        type: Boolean,
        default: false,
    },
    itemTaxOverridesOrderType: {
        type: Boolean,
        default: false,
    },
    orderTypeTaxOverridesBranch: {
        type: Boolean,
        default: false,
    },
    inclusiveTaxIncreasesPrice: {
        type: Boolean,
        default: false,
    },
    additionalCharges: [
        {
            chargeid: {
                type: Number,
                required: true,
            },
            chargename: {
                type: String,
                required: true,
            },
            chargetype: {
                type: String,
                enum: ["fixed", "percentage"],
                required: true,
            },
            chargevalue: {
                type: Number,
                required: true,
            },
            applicationtiming: {
                type: String,
                enum: ["before_tax", "after_tax"],
                default: "before_tax",
            },
            applicableDays: [
                {
                    type: String,
                    enum: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
                }
            ],
            status: {
                type: Boolean,
                default: true,
            }
        }
    ],
    specialDayCharges: [
        {
            specialdayid: {
                type: Number,
                required: true,
            },
            eventname: {
                type: String,
                required: true,
            },
            startDate: {
                type: String,
                required: true,
            },
            endDate: {
                type: String,
                required: true,
            },
            chargetype: {
                type: String,
                enum: ["fixed", "percentage"],
                required: true,
            },
            chargevalue: {
                type: Number,
                required: true,
            },
            applicationtiming: {
                type: String,
                enum: ["before_tax", "after_tax"],
                default: "before_tax",
            },
            status: {
                type: Boolean,
                default: true,
            }
        }
    ],
    kotPrintSetting: {
        paperWidth: { type: String, default: "58mm" },
        customPaperWidthMm: { type: Number, default: 58 },
        showBranchName: { type: Boolean, default: true },
        showKotNo: { type: Boolean, default: true },
        showOrderNo: { type: Boolean, default: true },
        showOrderType: { type: Boolean, default: true },
        showTableDetails: { type: Boolean, default: true },
        showServerName: { type: Boolean, default: false },
        showCustomerName: { type: Boolean, default: true },
        showDateTime: { type: Boolean, default: true },
        showItemAddons: { type: Boolean, default: true },
        showSpecialInstructions: { type: Boolean, default: true },
        customHeader: { type: String, default: "" },
        customFooter: { type: String, default: "" },
        copies: { type: Number, default: 1 },
        headerRows: { type: Array, default: undefined }
    },
    orderPrintSetting: {
        paperWidth: { type: String, default: "58mm" },
        customPaperWidthMm: { type: Number, default: 58 },
        showLogo: { type: Boolean, default: true },
        showBranchName: { type: Boolean, default: true },
        showAddress: { type: Boolean, default: true },
        showContact: { type: Boolean, default: true },
        showTaxNumber: { type: Boolean, default: true },
        taxNumberLabel: { type: String, default: "" },
        taxNumberValue: { type: String, default: "" },
        showOrderNo: { type: Boolean, default: true },
        showKotNo: { type: Boolean, default: true },
        twoDetailsPerRow: { type: Boolean, default: false },
        showMetaLabels: { type: Boolean, default: true },
        headerRows: { type: Array, default: undefined },
        showTableDetails: { type: Boolean, default: true },
        showServerName: { type: Boolean, default: true },
        showCashierName: { type: Boolean, default: true },
        showCustomerDetails: { type: Boolean, default: true },
        showItemAddons: { type: Boolean, default: true },
        showAddonPrice: { type: Boolean, default: true },
        showSpecialInstructions: { type: Boolean, default: true },
        showItemPrice: { type: Boolean, default: true },
        showSubtotal: { type: Boolean, default: true },
        showExtraCharges: { type: Boolean, default: true },
        showAdditionalCharges: { type: Boolean, default: true },
        showDiscount: { type: Boolean, default: true },
        showLoyaltyPoints: { type: Boolean, default: true },
        showTaxBreakdown: { type: Boolean, default: true },
        showRoundOff: { type: Boolean, default: true },
        showPaymentMode: { type: Boolean, default: true },
        headerTagline: { type: String, default: "" },
        footerMessage: { type: String, default: "Thank you for dining with us! Please visit again." }
    }
});

module.exports = branchsettingSchema;