const mongoose = require("mongoose");

const TaxDetailSchema = new mongoose.Schema({
    taxid: { type: Number, required: false },
    taxname: { type: String, required: false },
    taxtype: { type: String, enum: ["fixed", "percentage"], required: false },
    taxcomputation: { type: String, enum: ["inclusive", "exclusive"], default: "exclusive" },
    taxLevel: { type: String, enum: ["branch", "ordertype", "item"], default: "branch" },
    price: { type: Number, required: false },
    calculatedAmount: { type: Number, required: false },
}, { _id: false });

const orderSchema = new mongoose.Schema({
    ownerid: {
        type: Number,
        required: true,
    },
    fiscalyearid: {
        type: Number,
        required: true,
    },
    currencyid: {
        type: Number,
        require: true,
    },
    customerid: {
        type: Number,
        require: true,
    },
    customername: {
        type: String,
        require: true,
    },
    customerphone: {
        type: String,
        default: "",
    },
    employeeid: {
        type: Number,
        require: true,
    },
    employeename: {
        type: String,
        require: true,
    },
    businessid: {
        type: Number,
        require: true,
    },
    branchid: {
        type: Number,
        required: true,
    },
    areatabledetails: [
        {
            areaid: {
                type: Number,
                required: true,
            },
            areaname: {
                type: String,
                required: true,
            },
            tables: [
                {
                    tableid: {
                        type: Number,
                        required: true,
                    },
                    tableno: {
                        type: String,
                        required: true,
                    },
                }
            ]
        }
    ],
    businessname: {
        type: String,
        require: true,
    },
    branchname: {
        type: String,
        require: true,
    },
    ordertype: {
        type: String,
        enum: ["Delivery", "Pickup", "Takeaway", "Dine-in", "Quick Order"],
        required: true,
    },
    posstationid: {
        type: Number,
        default: null,
    },
    posstationname: {
        type: String,
        default: "",
    },
    registershiftid: {
        type: Number,
        default: null,
    },
    locationid: {
        type: Number,
        required: false,
    },
    locationdetails: {
        addressid: {
            type: Number,
        },
        address: {
            type: String,
        },
        addresstype: {
            type: String,
        },
        city: {
            type: String,
        },
        state: {
            type: String,
        },
        country: {
            type: String,
        },
        postalcode: {
            type: String,
        },
    },
    orderno: {
        type: Number,
        required: true,
    },
    currency: {
        type: String,
        require: true,
    },
    currencysymbol: {
        type: String,
        require: true,
    },
    currencyposition: {
        type: String,
        require: true,
    },
    decimal: {
        type: Number,
        require: true,
    },
    thousandseparator: {
        type: String,
        require: true,
    },
    decimalseparator: {
        type: String,
        require: true,
    },
    kotDetails: [
        {
            kotNo: {
                type: Number,
                required: true,
            },
            kotStationId: {
                type: Number,
                default: null,
            },
            kotStationName: {
                type: String,
                default: "",
            },
            kotStationCode: {
                type: String,
                default: "",
            },
            kotGeneratedAt: {
                type: String,
                required: true,
            },
            inventoryDeducted: {
                type: Boolean,
                default: false,
            },
            inventoryRestored: {
                type: Boolean,
                default: false,
            },
            kotItems: [
                {
                    _id: {
                        type: mongoose.Schema.Types.ObjectId,
                        required: true,
                    },
                    inventoryDeducted: {
                        type: Boolean,
                        default: false,
                    },
                    inventoryRestored: {
                        type: Boolean,
                        default: false,
                    },
                    itemid: {
                        type: Number,
                        required: false,
                    },
                    menuid: {
                        type: Number,
                        required: false,
                    },
                    itemname: {
                        type: String,
                        required: true,
                    },
                    isDeal: {
                        type: Boolean,
                        default: false,
                    },
                    dealGroupId: {
                        type: String,
                        required: false,
                    },
                    parentDealItemId: {
                        type: String,
                        required: false,
                    },
                    dealsbundlesid: {
                        type: Number,
                        required: false,
                    },
                    bundletype: {
                        type: String,
                        required: false,
                    },
                    bundleItems: [
                        {
                            itemid: { type: Number, required: false },
                            itemname: { type: String, required: false },
                            quantity: { type: Number, default: 1 },
                            qty: { type: Number, default: 1 },
                            isunlimited: { type: Boolean, default: false },
                        }
                    ],
                    qty: {
                        type: Number,
                        require: true,
                    },
                    price: {
                        type: Number,
                        require: true,
                    },
                    amount: {
                        type: Number,
                        require: true,
                    },
                    addons: [
                        {
                            addonid: {
                                type: Number,
                                required: false,
                            },
                            addonname: {
                                type: String,
                                required: true,
                            },
                            addonprice: {
                                type: Number,
                                require: true,
                            }
                        }
                    ],
                    taxes: [TaxDetailSchema],
                    appliedTaxes: [TaxDetailSchema],
                    specialInstructions: {
                        type: String,
                        default: "",
                    },
                    pricingMode: {
                        type: String,
                        enum: ["fixed", "weight"],
                        default: "fixed",
                    },
                    weightUnit: {
                        type: String,
                        enum: ["kg", "g", "lb"],
                        default: "kg",
                    },
                    scannedBarcode: {
                        type: String,
                        default: "",
                    },
                    scaleEmbeddedPrice: {
                        type: Number,
                        default: null,
                    },
                    itemtype: {
                        type: String,
                        enum: ["Veg", "Non-Veg"],
                        require: true,
                    },
                    itemStatus: {
                        type: String,
                        require: true,
                    },
                    itemstatusLogs: [
                        {
                            newitemStatus: {
                                type: String,
                                required: true,
                            },
                            updatedAt: {
                                type: String,
                                require: true
                            }
                        }
                    ],
                    assignedToEmployeeId: {
                        type: Number,
                        default: null,
                    },
                    assignedToEmployeeName: {
                        type: String,
                        default: null,
                    },
                    itemAssignmentLogs: [
                        {
                            assignedToEmployeeId: { type: Number },
                            assignedToEmployeeName: { type: String },
                            assignedAt: { type: Date, default: Date.now }
                        }
                    ],
                    cancelreason: {
                        type: String,
                        default: "",
                    },
                    cancelledby: {
                        type: String,
                        default: "",
                    },
                    cancelledat: {
                        type: String,
                        default: null,
                    },
                }
            ],
            kotStatus: {
                type: String,
                require: true,
            },
            kotstatusLogs: [
                {
                    newkotStatus: {
                        type: String,
                        required: true,
                    },
                    updatedAt: {
                        type: String,
                        require: true
                    }
                }
            ],
            cancelreason: {
                type: String,
                default: "",
            },
            cancelledby: {
                type: String,
                default: "",
            },
            cancelledat: {
                type: String,
                default: null,
            },
        }
    ],
    subtotalprice: {
        type: Number,
        required: true,
    },
    discountAmount: {
        type: Number,
        default: 0,
    },
    coupon: {
        type: new mongoose.Schema({
            couponid: { type: Number },
            couponcode: { type: String },
            couponname: { type: String },
            discounttype: { type: String },
            discountvalue: { type: Number },
            maxdiscountamount: { type: Number },
            discountamount: { type: Number },
        }, { _id: false }),
        default: null,
    },
    membershipDiscountAmount: {
        type: Number,
        default: 0,
    },
    membership: {
        type: new mongoose.Schema({
            membershipid: { type: Number },
            memberCode: { type: String },
            planid: { type: Number },
            planname: { type: String },
            badgeText: { type: String },
            badgeColor: { type: String },
            discounttype: { type: String },
            discountvalue: { type: Number },
            maxdiscountamount: { type: Number },
            discountamount: { type: Number },
            allowCouponStacking: { type: Boolean, default: false },
            allowanceSavings: { type: Number, default: 0 },
            redeemedAllowances: [
                {
                    itemid: { type: Number },
                    itemname: { type: String },
                    qty: { type: Number },
                    periodKey: { type: String },
                    savedAmount: { type: Number },
                },
            ],
        }, { _id: false }),
        default: null,
    },
    loyaltyPointsDiscount: {
        type: Number,
        default: 0,
    },
    loyalty: {
        type: new mongoose.Schema({
            accountId: { type: Number, default: null },
            pointsRedeemed: { type: Number, default: 0 },
            discountAmount: { type: Number, default: 0 },
            rewardId: { type: String, default: "" },
            rewardTitle: { type: String, default: "" },
            pointsEarned: { type: Number, default: 0 },
            earnedPosted: { type: Boolean, default: false },
            earnedAt: { type: String, default: "" },
            availablePointsAfter: { type: Number, default: null },
        }, { _id: false }),
        default: null,
    },
    additionalCharges: [
        {
            name: { type: String, required: true },
            amount: { type: Number, required: true },
            chargetype: { type: String, enum: ["fixed", "percentage"], default: "fixed" },
            chargevalue: { type: Number, default: 0 },
            applicationtiming: { type: String, enum: ["before_tax", "after_tax"], default: "before_tax" },
        }
    ],
    specialDayCharges: [
        {
            name: { type: String, required: true },
            amount: { type: Number, required: true },
            chargetype: { type: String, enum: ["fixed", "percentage"], default: "fixed" },
            chargevalue: { type: Number, default: 0 },
            applicationtiming: { type: String, enum: ["before_tax", "after_tax"], default: "before_tax" },
        }
    ],
    taxes: [TaxDetailSchema],
    branchTaxes: [TaxDetailSchema],
    orderTypeTaxes: [TaxDetailSchema],
    itemTaxes: [TaxDetailSchema],
    roundoff: {
        status: { type: Boolean, default: false },
        roundtype: { type: String, default: null },
        roundedAmount: { type: Number, default: 0 },
    },
    roundoffAmount: {
        type: Number,
        default: 0,
    },
    inclusiveTaxIncreasesPrice: {
        type: Boolean,
        default: false,
    },
    taxApplicationMode: {
        type: String,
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
    orderstatus: {
        type: String,
        required: true,
    },
    paymentmethod: {
        type: String,
        enum: ["Cash", "Online", "GiftCard", "Wallet", "Split"],
        default: "Cash",
    },
    paymentstatus: {
        type: String,
        required: true,
    },
    paymentconfirmemployee: {
        type: String,
        require: true,
    },
    paymentTransactionRef: {
        type: String,
        default: "",
    },
    paymentProvider: {
        type: String,
        default: "",
    },
    providerPaymentId: {
        type: String,
        default: "",
    },
    totaltax: {
        type: Number,
        required: true,
    },
    totalprice: {
        type: Number,
        required: true,
    },
    refundAmount: {
        type: Number,
        default: 0,
    },
    refundDetails: [
        {
            refundType: {
                type: String,
                enum: ["item", "kot", "order"],
                default: "item",
            },
            itemId: {
                type: String,
                default: null,
            },
            itemname: {
                type: String,
                default: "",
            },
            kotNo: {
                type: Number,
                default: null,
            },
            qty: {
                type: Number,
                default: 1,
            },
            amount: {
                type: Number,
                required: true,
            },
            reason: {
                type: String,
                default: "",
            },
            refundedBy: {
                type: String,
                default: "",
            },
            refundedByEmployeeId: {
                type: Number,
                default: null,
            },
            refundedAt: {
                type: String,
                default: null,
            },
            refundMethod: {
                type: String,
                default: "",
            },
        }
    ],
    refundedCashOrGatewayToWallet: {
        type: Number,
        default: 0,
        min: 0,
    },
    createdAt: {
        type: String,
        required: true,
    },
    updatedAt: {
        type: String,
        require: true
    },
    createdBy: {
        type: String,
        default: null,
    },
    createdByEmployeeId: {
        type: Number,
        default: null,
    },
    createdByEmployeeName: {
        type: String,
        default: null,
    },
    settledByEmployeeId: {
        type: Number,
        default: null,
    },
    settledByEmployeeName: {
        type: String,
        default: "",
    },
    totalDiscountAmount: {
        type: Number,
        default: 0,
    },
    linkedReservationId: {
        type: Number,
        default: null,
    },
    reservationDepositApplied: {
        type: Number,
        default: 0,
        min: 0,
    },
    balanceDue: {
        type: Number,
        default: null,
    },
    giftCardPaidAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    giftCardPayments: {
        type: [
            new mongoose.Schema(
                {
                    giftCardId: { type: Number, required: true },
                    cardNumberLast4: { type: String, default: "" },
                    amountApplied: { type: Number, required: true, min: 0 },
                },
                { _id: false }
            ),
        ],
        default: [],
    },
    walletPaidAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    remainingPaidAmount: {
        type: Number,
        default: 0,
        min: 0,
    },
    remainingPaymentMethod: {
        type: String,
        enum: ["", "Cash", "Online"],
        default: "",
    },
    cashback: {
        type: new mongoose.Schema(
            {
                credited: { type: Boolean, default: false },
                amount: { type: Number, default: 0 },
                ruleId: { type: Number, default: null },
                ruleTitle: { type: String, default: "" },
                creditedAt: { type: String, default: "" },
                clawbackAmount: { type: Number, default: 0 },
            },
            { _id: false }
        ),
        default: null,
    },
    discountApprovedById: {
        type: Number,
        default: null,
    },
    voidedByEmployeeId: {
        type: Number,
        default: null,
    },
    refundedByEmployeeId: {
        type: Number,
        default: null,
    },
    voidOrRefundReason: {
        type: String,
        default: "",
    },
    assignedDriverId: {
        type: Number,
        default: null,
    },
    assignedDriverName: {
        type: String,
        default: null,
    },
    driverAssignedAt: {
        type: String,
        default: null,
    },
    cancelreason: {
        type: String,
        default: "",
    },
    cancelledby: {
        type: String,
        default: "",
    },
    cancelledat: {
        type: String,
        default: null,
    },
    statusLogs: [
        {
            newStatus: {
                type: String,
                required: true,
            },
            updatedByEmployeeName: {
                type: String,
                default: null,
            },
            updatedAt: {
                type: String,
                require: true
            }
        }
    ],
    inventoryDeducted: {
        type: Boolean,
        default: false,
    },
    inventoryRestored: {
        type: Boolean,
        default: false,
    }
}, { collection: "orders" });

orderSchema.index({ ownerid: 1, branchid: 1, fiscalyearid: 1, orderno: -1 });
orderSchema.index({ ownerid: 1, branchid: 1, orderstatus: 1 });
orderSchema.index({ customerid: 1, createdAt: -1 });
orderSchema.index({ customerid: 1, branchid: 1, createdAt: -1 });
orderSchema.index({ customerphone: 1, createdAt: -1 });

module.exports = orderSchema;