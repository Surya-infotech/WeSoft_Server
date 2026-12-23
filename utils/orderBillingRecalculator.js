/**
 * Order Billing & Tax Calculator
 * 
 * Provides unified, mathematically consistent tax, charge, and total calculations across:
 * - Owner Panel POS
 * - Public POS
 * - Employee Waiter App
 * - Employee Cashier App
 * - Customer User App
 * - Adding Items / Updating Existing Orders
 */

const normalizeOrderType = (str) => {
    return String(str || '').toLowerCase().replace(/[\s_-]+/g, '');
};

const computeCouponDiscount = (coupon, subtotal, decimalPlaces = 2) => {
    const sub = Math.max(0, Number(subtotal) || 0);
    if (!coupon || sub <= 0) return 0;

    let raw;
    const type = String(coupon.discounttype || '').toLowerCase();
    const val = Number(coupon.discountvalue) || 0;

    if (type === 'percentage') {
        raw = sub * (val / 100);
        const cap = Number(coupon.maxdiscountamount) || 0;
        if (cap > 0) {
            raw = Math.min(raw, cap);
        }
    } else {
        raw = val;
    }

    const clamped = Math.min(sub, Math.max(0, raw));
    return parseFloat(clamped.toFixed(decimalPlaces));
};

const computeMembershipDiscount = (membership, subtotal, decimalPlaces = 2) => {
    const sub = Math.max(0, Number(subtotal) || 0);
    if (!membership || sub <= 0) {
        return { orderDiscount: 0, allowanceSavings: 0, totalDiscount: 0 };
    }

    const allowanceSavings = parseFloat(
        Math.min(sub, Math.max(0, Number(membership.allowanceSavings) || 0)).toFixed(decimalPlaces)
    );
    const remainingSub = Math.max(0, parseFloat((sub - allowanceSavings).toFixed(decimalPlaces)));
    const type = String(membership.discounttype || 'none').toLowerCase();
    const val = Number(membership.discountvalue) || 0;
    const precomputedOrderDiscount = Number(membership.discountamount);

    let orderDiscount = 0;
    if (remainingSub > 0) {
        if (type === 'percentage' && val > 0) {
            let raw = remainingSub * (val / 100);
            const cap = Number(membership.maxdiscountamount) || 0;
            if (cap > 0) raw = Math.min(raw, cap);
            // Preserve tighter monthly cap if precomputedOrderDiscount was already constrained
            if (Number.isFinite(precomputedOrderDiscount) && precomputedOrderDiscount >= 0 && membership._preservePrecomputedCap) {
                raw = Math.min(raw, precomputedOrderDiscount);
            }
            orderDiscount = Math.min(remainingSub, Math.max(0, raw));
        } else if (type === 'fixed' && val > 0) {
            const target = Number.isFinite(precomputedOrderDiscount) && precomputedOrderDiscount >= 0
                ? Math.min(val, precomputedOrderDiscount)
                : val;
            orderDiscount = Math.min(remainingSub, Math.max(0, target));
        } else if (Number.isFinite(precomputedOrderDiscount) && precomputedOrderDiscount > 0) {
            orderDiscount = Math.min(remainingSub, precomputedOrderDiscount);
        }
    }

    const roundedOrderDiscount = parseFloat(orderDiscount.toFixed(decimalPlaces));
    const totalDiscount = parseFloat(
        Math.min(sub, roundedOrderDiscount + allowanceSavings).toFixed(decimalPlaces)
    );
    return {
        orderDiscount: roundedOrderDiscount,
        allowanceSavings,
        totalDiscount,
    };
};

const resolveActiveCharges = (
    branchSetting,
    existingOrder,
    reqBody,
    netSubtotal,
    decimalPlaces = 2,
    hasActiveItems = true
) => {
    const branchSpecialDays = Array.isArray(branchSetting?.specialDayCharges) && branchSetting.specialDayCharges.length > 0
        ? branchSetting.specialDayCharges
        : (Array.isArray(existingOrder?.specialDayCharges) && existingOrder.specialDayCharges.length > 0
            ? existingOrder.specialDayCharges
            : (reqBody?.specialDayCharges || reqBody?.special_charges || reqBody?.specialdaycharges || []));

    const todayDate = new Date();
    todayDate.setUTCHours(0, 0, 0, 0);
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDayName = dayNames[todayDate.getUTCDay()];

    const activeSpecialDays = branchSpecialDays.filter(sp => {
        if (!sp.status && sp.status !== undefined) return false;
        try {
            const sDate = new Date(sp.startdate ?? sp.startDate);
            sDate.setUTCHours(0, 0, 0, 0);
            const eDate = new Date(sp.enddate ?? sp.endDate ?? sp.startdate ?? sp.startDate);
            eDate.setUTCHours(0, 0, 0, 0);
            return todayDate >= sDate && todayDate <= eDate;
        } catch {
            return false;
        }
    });

    const isSpecialDay = activeSpecialDays.length > 0;
    let activeChargesList;
    if (isSpecialDay) {
        activeChargesList = activeSpecialDays;
    } else {
        const branchAddCharges = Array.isArray(branchSetting?.additionalCharges) && branchSetting.additionalCharges.length > 0
            ? branchSetting.additionalCharges
            : (Array.isArray(existingOrder?.additionalCharges) && existingOrder.additionalCharges.length > 0
                ? existingOrder.additionalCharges
                : (reqBody?.additionalCharges || reqBody?.additional_charges || reqBody?.beforeTaxCharges || []));
        activeChargesList = branchAddCharges.filter(c => {
            if (!c.status && c.status !== undefined) return false;
            if (Array.isArray(c.applicableDays) && c.applicableDays.length > 0) {
                return c.applicableDays.includes(todayDayName);
            }
            return true;
        });
    }

    if (activeChargesList.length === 0) {
        const fallbackCharges = (reqBody?.beforeTaxCharges || reqBody?.additionalCharges || existingOrder?.additionalCharges || [])
            .concat(reqBody?.afterTaxCharges || reqBody?.specialDayCharges || existingOrder?.specialDayCharges || []);
        activeChargesList = fallbackCharges;
    }

    const dedupedChargesMap = new Map();
    for (const c of activeChargesList) {
        if (!c) continue;
        const name = String(c.name || c.chargename || c.eventname || '').trim();
        if (!name) continue;
        const key = (c.chargeid || c.specialdayid || c.id || c._id || name).toString().toLowerCase();
        if (!dedupedChargesMap.has(key)) {
            dedupedChargesMap.set(key, c);
        }
    }
    const finalActiveCharges = Array.from(dedupedChargesMap.values());

    let totalBeforeTaxChargeAmount = 0;
    const beforeTaxCharges = finalActiveCharges
        .filter(c => (c.applicationtiming || 'before_tax') === 'before_tax')
        .map(c => {
            const chg = c.toObject ? c.toObject() : { ...c };
            const name = String(chg.name || chg.chargename || chg.eventname || '');
            const cVal = parseFloat(chg.chargevalue ?? chg.chargeValue ?? chg.val ?? chg.value ?? chg.price ?? chg.amount ?? 0);
            const cType = String(chg.chargetype || chg.chargeType || 'percentage').toLowerCase() === 'fixed' ? 'fixed' : 'percentage';
            const cAmt = !hasActiveItems ? 0 : (cType === 'percentage'
                ? parseFloat(((netSubtotal * cVal) / 100).toFixed(decimalPlaces))
                : parseFloat(cVal.toFixed(decimalPlaces)));
            totalBeforeTaxChargeAmount += cAmt;
            return {
                name,
                amount: cAmt,
                chargetype: cType,
                chargevalue: cVal,
                applicationtiming: 'before_tax',
            };
        });

    return {
        isSpecialDay,
        finalActiveCharges,
        beforeTaxCharges,
        totalBeforeTaxChargeAmount: parseFloat(totalBeforeTaxChargeAmount.toFixed(decimalPlaces)),
    };
};

const computeSplitTenderBalanceSummary = ({
    totalprice = 0,
    reservationDepositApplied = 0,
    giftCardPaidAmount = 0,
    walletPaidAmount = 0,
    decimalPlaces = 2,
}) => {
    const grossTotal = Math.max(0, Number(totalprice) || 0);
    const depApplied = Math.min(grossTotal, Math.max(0, Number(reservationDepositApplied) || 0));
    const afterDeposit = Math.max(0, parseFloat((grossTotal - depApplied).toFixed(decimalPlaces)));
    const gcPaid = Math.min(afterDeposit, Math.max(0, Number(giftCardPaidAmount) || 0));
    const afterGiftCard = Math.max(0, parseFloat((afterDeposit - gcPaid).toFixed(decimalPlaces)));
    const walPaid = Math.min(afterGiftCard, Math.max(0, Number(walletPaidAmount) || 0));
    const remPaid = Math.max(0, parseFloat((afterGiftCard - walPaid).toFixed(decimalPlaces)));
    const hasSplitOrDeposit = depApplied > 0 || gcPaid > 0 || walPaid > 0;
    return {
        reservationDepositApplied: parseFloat(depApplied.toFixed(decimalPlaces)),
        giftCardPaidAmount: parseFloat(gcPaid.toFixed(decimalPlaces)),
        walletPaidAmount: parseFloat(walPaid.toFixed(decimalPlaces)),
        remainingPaidAmount: remPaid,
        balanceDue: hasSplitOrDeposit ? remPaid : null,
    };
};

const calculateOrderBilling = ({
    items = [],
    ordertype = 'Dine-in',
    branchSetting = {},
    branchData = {},
    existingOrder = null,
    catalogItems = [],
    reqBody = {},
    decimalPlaces = 2,
    coupon = undefined,
    discountAmount = undefined,
    membership = undefined,
    loyalty = undefined,
    reservationDepositApplied = undefined,
    giftCardPaidAmount = undefined,
    walletPaidAmount = undefined,
}) => {
    const resolvePositiveQty = (item) => {
        const raw = Number(item?.qty ?? item?.quantity);
        return Number.isFinite(raw) && raw > 0 ? raw : 1;
    };
    const useExactEmbeddedPrice = branchSetting?.scaleBarcodeConfig?.useExactEmbeddedPrice !== false;

    // 1. Calculate cumulative subtotal across all items
    let cumulativeSubtotal = 0;
    for (const item of items) {
        const itemPrice = parseFloat(item.price || 0);
        const itemQty = resolvePositiveQty(item);
        const isWeightedItem = item?.pricingMode === 'weight';
        const embeddedPrice = (
            isWeightedItem &&
            useExactEmbeddedPrice &&
            item?.scaleEmbeddedPrice != null &&
            Number.isFinite(Number(item.scaleEmbeddedPrice))
        ) ? Number(item.scaleEmbeddedPrice) : null;
        const baseLineAmount = embeddedPrice !== null ? embeddedPrice : (itemPrice * itemQty);
        const selectedAddons = (item.addons || []).filter(a => a.selected === true || a.selected === undefined);
        const addonMultiplier = isWeightedItem ? 1 : itemQty;
        const addonsTotal = selectedAddons.reduce((sum, a) => sum + (parseFloat(a.addonprice ?? a.price ?? 0) * addonMultiplier), 0);
        const itemAmount = parseFloat((baseLineAmount + addonsTotal).toFixed(decimalPlaces));
        item.amount = itemAmount;
        cumulativeSubtotal += itemAmount;
    }
    cumulativeSubtotal = parseFloat(cumulativeSubtotal.toFixed(decimalPlaces));

    // 1b. Pre-Tax Membership & Coupon Discount Resolution
    const isMembershipRemoved = membership === null || reqBody?.removeMembership === true;
    let activeMembership = null;
    let membershipPassedExplicitly = false;
    if (!isMembershipRemoved) {
        if (membership && (membership.membershipid || membership.memberCode)) {
            activeMembership = typeof membership.toObject === 'function' ? membership.toObject() : { ...membership };
            membershipPassedExplicitly = true;
        } else if (existingOrder?.membership && (existingOrder.membership.membershipid || existingOrder.membership.memberCode)) {
            activeMembership = typeof existingOrder.membership.toObject === 'function'
                ? existingOrder.membership.toObject()
                : { ...existingOrder.membership };
        }
    }

    let resolvedMembershipDiscount = 0;
    let resolvedMembershipOrderDiscount = 0;
    let resolvedMembershipAllowanceSavings = 0;
    if (cumulativeSubtotal > 0 && activeMembership && !isMembershipRemoved) {
        const memberDisc = computeMembershipDiscount(
            { ...activeMembership, _preservePrecomputedCap: membershipPassedExplicitly },
            cumulativeSubtotal,
            decimalPlaces
        );
        resolvedMembershipOrderDiscount = memberDisc.orderDiscount;
        resolvedMembershipAllowanceSavings = memberDisc.allowanceSavings;
        resolvedMembershipDiscount = memberDisc.totalDiscount;
    }

    const isCouponRemoved = coupon === null || reqBody?.removeCoupon === true;
    let activeCoupon = null;
    if (!isCouponRemoved) {
        if (coupon && coupon.couponcode) {
            activeCoupon = typeof coupon.toObject === 'function' ? coupon.toObject() : { ...coupon };
        } else if (existingOrder?.coupon?.couponcode) {
            activeCoupon = typeof existingOrder.coupon.toObject === 'function'
                ? existingOrder.coupon.toObject()
                : { ...existingOrder.coupon };
        }
    }

    const remainingAfterMembership = parseFloat(Math.max(0, cumulativeSubtotal - resolvedMembershipDiscount).toFixed(decimalPlaces));
    let resolvedDiscountAmount = 0;
    if (remainingAfterMembership > 0 && !isCouponRemoved) {
        if (activeCoupon) {
            resolvedDiscountAmount = computeCouponDiscount(activeCoupon, remainingAfterMembership, decimalPlaces);
        } else if (discountAmount !== undefined && discountAmount !== null) {
            resolvedDiscountAmount = parseFloat(
                Math.min(remainingAfterMembership, Math.max(0, Number(discountAmount) || 0)).toFixed(decimalPlaces)
            );
        } else if (existingOrder && Number(existingOrder.discountAmount) > 0) {
            resolvedDiscountAmount = parseFloat(
                Math.min(remainingAfterMembership, Math.max(0, Number(existingOrder.discountAmount) || 0)).toFixed(decimalPlaces)
            );
        }
    }

    const couponSnapshot =
        activeCoupon && remainingAfterMembership > 0 && resolvedDiscountAmount > 0
            ? {
                couponid: activeCoupon.couponid,
                couponcode: activeCoupon.couponcode,
                couponname: activeCoupon.couponname,
                discounttype: activeCoupon.discounttype,
                discountvalue: activeCoupon.discountvalue,
                maxdiscountamount: activeCoupon.maxdiscountamount || 0,
                discountamount: resolvedDiscountAmount,
            }
            : null;

    const remainingAfterMemberAndCoupon = parseFloat(
        Math.max(0, cumulativeSubtotal - resolvedMembershipDiscount - resolvedDiscountAmount).toFixed(decimalPlaces)
    );
    const isLoyaltyRemoved = loyalty === null || reqBody?.removeLoyalty === true;
    let activeLoyalty = null;
    if (!isLoyaltyRemoved) {
        if (loyalty && (loyalty.discountAmount != null || loyalty.pointsRedeemed > 0 || loyalty.rewardId)) {
            activeLoyalty = typeof loyalty.toObject === 'function' ? loyalty.toObject() : { ...loyalty };
        } else if (existingOrder?.loyalty && (existingOrder.loyalty.pointsRedeemed > 0 || existingOrder.loyalty.discountAmount > 0 || existingOrder.loyalty.rewardId || existingOrder.loyalty.earnedPosted)) {
            activeLoyalty = typeof existingOrder.loyalty.toObject === 'function'
                ? existingOrder.loyalty.toObject()
                : { ...existingOrder.loyalty };
        }
    }

    let resolvedLoyaltyDiscount = 0;
    if (remainingAfterMemberAndCoupon > 0 && !isLoyaltyRemoved) {
        const rawLoyaltyDisc = activeLoyalty?.discountAmount ?? existingOrder?.loyaltyPointsDiscount ?? 0;
        resolvedLoyaltyDiscount = parseFloat(
            Math.min(remainingAfterMemberAndCoupon, Math.max(0, Number(rawLoyaltyDisc) || 0)).toFixed(decimalPlaces)
        );
    }

    const loyaltySnapshot = activeLoyalty
        ? {
            accountId: activeLoyalty.accountId ?? null,
            pointsRedeemed: Math.max(0, Number(activeLoyalty.pointsRedeemed || 0)),
            discountAmount: resolvedLoyaltyDiscount,
            rewardId: activeLoyalty.rewardId ? String(activeLoyalty.rewardId) : '',
            rewardTitle: activeLoyalty.rewardTitle ? String(activeLoyalty.rewardTitle) : '',
            pointsEarned: Math.max(0, Number(activeLoyalty.pointsEarned || 0)),
            earnedPosted: Boolean(activeLoyalty.earnedPosted),
            earnedAt: activeLoyalty.earnedAt ? String(activeLoyalty.earnedAt) : '',
        }
        : null;

    const netSubtotal = parseFloat(
        Math.max(0, cumulativeSubtotal - resolvedMembershipDiscount - resolvedDiscountAmount - resolvedLoyaltyDiscount).toFixed(decimalPlaces)
    );
    const discountFactor = cumulativeSubtotal > 0 ? (netSubtotal / cumulativeSubtotal) : 1;

    // 2. Charges resolution
    const { isSpecialDay, finalActiveCharges, beforeTaxCharges, totalBeforeTaxChargeAmount } =
        resolveActiveCharges(
            branchSetting,
            existingOrder,
            reqBody,
            netSubtotal,
            decimalPlaces,
            cumulativeSubtotal > 0
        );

    // 3. Tax Settings & Sources Resolution
    const taxAppMode = String(
        branchSetting?.taxApplicationMode ||
        existingOrder?.taxApplicationMode ||
        reqBody?.taxApplicationMode ||
        'apply_all'
    ).toLowerCase();

    const itemTaxOverridesBranch = branchSetting?.itemTaxOverridesBranch !== undefined
        ? Boolean(branchSetting.itemTaxOverridesBranch)
        : Boolean(existingOrder?.itemTaxOverridesBranch ?? reqBody?.itemTaxOverridesBranch);

    const itemTaxOverridesOrderType = branchSetting?.itemTaxOverridesOrderType !== undefined
        ? Boolean(branchSetting.itemTaxOverridesOrderType)
        : Boolean(existingOrder?.itemTaxOverridesOrderType ?? reqBody?.itemTaxOverridesOrderType);

    const orderTypeTaxOverridesBranch = branchSetting?.orderTypeTaxOverridesBranch !== undefined
        ? Boolean(branchSetting.orderTypeTaxOverridesBranch)
        : Boolean(existingOrder?.orderTypeTaxOverridesBranch ?? reqBody?.orderTypeTaxOverridesBranch);

    const inclusiveTaxIncreasesPrice = branchSetting?.inclusiveTaxIncreasesPrice !== undefined
        ? Boolean(branchSetting.inclusiveTaxIncreasesPrice)
        : Boolean(existingOrder?.inclusiveTaxIncreasesPrice ?? reqBody?.inclusiveTaxIncreasesPrice);

    // Branch Taxes Source
    const rawBranchTaxes = Array.isArray(branchSetting?.taxes) && branchSetting.taxes.length > 0
        ? branchSetting.taxes
        : (Array.isArray(reqBody?.branchTaxes) && reqBody.branchTaxes.length > 0
            ? reqBody.branchTaxes
            : (Array.isArray(existingOrder?.branchTaxes) ? existingOrder.branchTaxes : []));

    const branchTaxesList = rawBranchTaxes.map(t => ({
        taxid: t.taxid != null && !isNaN(Number(t.taxid)) ? Number(t.taxid) : undefined,
        taxname: String(t.taxname || ''),
        taxtype: String(t.taxtype || 'percentage').toLowerCase() === 'fixed' ? 'fixed' : 'percentage',
        taxcomputation: String(t.taxcomputation || 'exclusive').toLowerCase() === 'inclusive' ? 'inclusive' : 'exclusive',
        taxLevel: 'branch',
        price: parseFloat(t.price ?? t.rate ?? 0),
    })).filter(t => t.taxname);

    // Order Type Taxes Source
    let rawOrderTypeTaxes = [];
    const normalizedOT = normalizeOrderType(ordertype);
    if (normalizedOT && normalizedOT !== 'quickorder' && normalizedOT !== 'quick') {
        const orderTypesConfig = Array.isArray(branchSetting?.ordertypes) && branchSetting.ordertypes.length > 0
            ? branchSetting.ordertypes
            : (Array.isArray(branchData?.ordertypes) ? branchData.ordertypes : []);

        const matchedOT = orderTypesConfig.find(ot => {
            const otName = normalizeOrderType(ot?.ordertypename);
            return otName === normalizedOT || String(ot?.ordertypeid) === String(ordertype);
        });

        if (matchedOT && Array.isArray(matchedOT.taxes) && matchedOT.taxes.length > 0) {
            rawOrderTypeTaxes = matchedOT.taxes;
        }
    }

    if (rawOrderTypeTaxes.length === 0 && Array.isArray(reqBody?.orderTypeTaxes) && reqBody.orderTypeTaxes.length > 0) {
        rawOrderTypeTaxes = reqBody.orderTypeTaxes;
    }
    if (rawOrderTypeTaxes.length === 0 && Array.isArray(existingOrder?.orderTypeTaxes) && existingOrder.orderTypeTaxes.length > 0) {
        rawOrderTypeTaxes = existingOrder.orderTypeTaxes;
    }

    const orderTypeTaxesList = rawOrderTypeTaxes.map(t => ({
        taxid: t.taxid != null && !isNaN(Number(t.taxid)) ? Number(t.taxid) : undefined,
        taxname: String(t.taxname || ''),
        taxtype: String(t.taxtype || 'percentage').toLowerCase() === 'fixed' ? 'fixed' : 'percentage',
        taxcomputation: String(t.taxcomputation || 'exclusive').toLowerCase() === 'inclusive' ? 'inclusive' : 'exclusive',
        taxLevel: 'ordertype',
        price: parseFloat(t.price ?? t.rate ?? 0),
    })).filter(t => t.taxname);

    // 4. Per-Item Tax Calculation & Aggregation
    const branchTaxesMap = new Map();
    const orderTypeTaxesMap = new Map();
    const itemTaxesMap = new Map();

    for (const item of items) {
        const itemPrice = parseFloat(item.price || 0);
        const itemQty = resolvePositiveQty(item);
        const lineSub = item.amount != null ? parseFloat(item.amount) : parseFloat((itemPrice * itemQty).toFixed(decimalPlaces));
        const lineRatio = cumulativeSubtotal > 0 ? (lineSub / cumulativeSubtotal) : 0;
        const discountedLineSub = lineSub * discountFactor;
        const lineTaxableBase = discountedLineSub + lineRatio * totalBeforeTaxChargeAmount;

        // Resolve item catalog taxes: only taxes specific to this item
        let rawCatalogTaxes = [];

        // 1. If catalogItems from DB is provided, look up this item's true catalog taxes
        if (Array.isArray(catalogItems) && catalogItems.length > 0) {
            const matchedDbItem = catalogItems.find(ci =>
                (item.itemid != null && ci.itemid != null && Number(ci.itemid) === Number(item.itemid)) ||
                (item.itemId != null && ci.itemid != null && Number(ci.itemid) === Number(item.itemId)) ||
                (item._id != null && ci._id != null && String(ci._id) === String(item._id)) ||
                (item.itemname && ci.itemname && ci.itemname.toLowerCase() === String(item.itemname).toLowerCase())
            );
            if (matchedDbItem) {
                const targetBranchId = branchData?.branchid || branchSetting?.branchid || existingOrder?.branchid;
                const branchObj = (matchedDbItem.branches || []).find(b => Number(b.branchid) === Number(targetBranchId)) || (matchedDbItem.branches || [])[0];
                if (branchObj && Array.isArray(branchObj.taxes)) {
                    rawCatalogTaxes = branchObj.taxes;
                }
            }
        }

        // 2. If not matched in catalogItems, resolve from item.taxes / item.appliedTaxes, strictly rejecting any tax that is ordertype or branch tax
        if (rawCatalogTaxes.length === 0) {
            const candidateTaxes = Array.isArray(item.taxes) && item.taxes.length > 0
                ? item.taxes
                : (Array.isArray(item.appliedTaxes) ? item.appliedTaxes : []);

            rawCatalogTaxes = candidateTaxes.filter(t => {
                const lvl = String(t.taxLevel || '').toLowerCase();
                if (lvl === 'ordertype' || lvl === 'branch') return false;
                if (lvl === 'item') return true;

                // If taxLevel is not specified, ensure it does NOT match an orderType tax or branch tax
                const isOT = orderTypeTaxesList.some(ot =>
                    (ot.taxid != null && t.taxid != null && Number(ot.taxid) === Number(t.taxid)) ||
                    (ot.taxname && t.taxname && ot.taxname.toLowerCase() === String(t.taxname).toLowerCase() && Number(ot.price) === Number(t.price ?? t.rate))
                );
                const isBT = branchTaxesList.some(bt =>
                    (bt.taxid != null && t.taxid != null && Number(bt.taxid) === Number(t.taxid)) ||
                    (bt.taxname && t.taxname && bt.taxname.toLowerCase() === String(t.taxname).toLowerCase() && Number(bt.price) === Number(t.price ?? t.rate))
                );
                return !isOT && !isBT;
            });
        }

        const catalogItemTaxes = rawCatalogTaxes.map(t => ({
            taxid: t.taxid != null && !isNaN(Number(t.taxid)) ? Number(t.taxid) : undefined,
            taxname: String(t.taxname || ''),
            taxtype: String(t.taxtype || 'percentage').toLowerCase() === 'fixed' ? 'fixed' : 'percentage',
            taxcomputation: String(t.taxcomputation || 'exclusive').toLowerCase() === 'inclusive' ? 'inclusive' : 'exclusive',
            taxLevel: 'item',
            price: parseFloat(t.price ?? t.rate ?? 0),
            calculatedAmount: 0,
        })).filter(t => t.taxname);

        // Assign clean catalog taxes to item.taxes
        item.taxes = catalogItemTaxes;

        // Candidate taxes for this item based on taxApplicationMode
        let finalBranch = branchTaxesList.map(t => ({ ...t, taxLevel: 'branch' }));
        let finalOrderType = orderTypeTaxesList.map(t => ({ ...t, taxLevel: 'ordertype' }));
        let finalItem = catalogItemTaxes.map(t => ({ ...t, taxLevel: 'item' }));

        if (taxAppMode === 'apply_all') {
            if (itemTaxOverridesBranch && finalItem.length > 0) finalBranch = [];
            if (itemTaxOverridesOrderType && finalItem.length > 0) finalOrderType = [];
            if (orderTypeTaxOverridesBranch && finalOrderType.length > 0) finalBranch = [];
        }

        let applicableCandidates;
        if (taxAppMode === 'branch_level') {
            applicableCandidates = finalBranch;
        } else if (taxAppMode === 'ordertype_level') {
            applicableCandidates = finalOrderType.length > 0 ? finalOrderType : finalBranch;
        } else if (taxAppMode === 'item_level') {
            applicableCandidates = finalItem;
        } else {
            // apply_all: deduplicate keeping highest precedence: item > ordertype > branch
            const candidateMap = new Map();
            finalBranch.forEach(t => candidateMap.set(String(t.taxid ?? t.taxname), t));
            finalOrderType.forEach(t => candidateMap.set(String(t.taxid ?? t.taxname), t));
            finalItem.forEach(t => candidateMap.set(String(t.taxid ?? t.taxname), t));
            applicableCandidates = Array.from(candidateMap.values());
        }

        // Calculate tax amount for each applicable tax on this item.
        // Inclusive percentage taxes use back-extraction (`base * rate / (100 + totalIncPctRate)`)
        // so tax receipts reflect the true embedded tax rather than overstated exclusive math.
        const itemTaxQtyMultiplier = item?.pricingMode === 'weight' ? 1 : itemQty;
        let totalIncPctRate = 0;
        let totalIncFixedAmt = 0;
        for (const cand of applicableCandidates) {
            if (String(cand.taxcomputation || 'exclusive').toLowerCase() === 'inclusive') {
                const r = parseFloat(cand.price || 0);
                if (cand.taxtype === 'fixed') {
                    totalIncFixedAmt += r * itemTaxQtyMultiplier;
                } else {
                    totalIncPctRate += r;
                }
            }
        }
        const inclusivePctBase = Math.max(0, lineTaxableBase - totalIncFixedAmt);

        const itemAppliedTaxes = applicableCandidates.map(tax => {
            const rate = parseFloat(tax.price || 0);
            const isPct = tax.taxtype !== 'fixed';
            const isInclusive = String(tax.taxcomputation || 'exclusive').toLowerCase() === 'inclusive';
            let amt;
            if (!isPct) {
                amt = rate * itemTaxQtyMultiplier;
            } else if (isInclusive) {
                amt = totalIncPctRate > 0 ? (inclusivePctBase * rate) / (100 + totalIncPctRate) : 0;
            } else {
                amt = (lineTaxableBase * rate) / 100;
            }
            const formattedAmt = parseFloat(amt.toFixed(decimalPlaces));

            const taxLevel = tax.taxLevel || 'branch';
            const taxEntry = {
                taxid: tax.taxid != null && !isNaN(Number(tax.taxid)) ? Number(tax.taxid) : undefined,
                taxname: String(tax.taxname),
                taxtype: isPct ? 'percentage' : 'fixed',
                taxcomputation: tax.taxcomputation,
                taxLevel,
                price: rate,
                calculatedAmount: formattedAmt,
            };

            // Aggregate into the appropriate order-level map
            const targetMap = taxLevel === 'branch'
                ? branchTaxesMap
                : (taxLevel === 'ordertype' ? orderTypeTaxesMap : itemTaxesMap);

            const mapKey = String(tax.taxid ?? tax.taxname);
            if (targetMap.has(mapKey)) {
                const existing = targetMap.get(mapKey);
                existing.calculatedAmount = parseFloat((existing.calculatedAmount + formattedAmt).toFixed(decimalPlaces));
            } else {
                targetMap.set(mapKey, { ...taxEntry });
            }

            return taxEntry;
        });

        item.appliedTaxes = itemAppliedTaxes;
    }

    // 5. Build Final Order-Level Taxes Arrays
    let branchTaxes = Array.from(branchTaxesMap.values());
    let orderTypeTaxes = Array.from(orderTypeTaxesMap.values());
    let itemTaxes = Array.from(itemTaxesMap.values());

    let allTaxes = [...branchTaxes, ...orderTypeTaxes, ...itemTaxes];

    if (items.length === 0) {
        // When there are no active items (all items/KOTs cancelled), keep taxes with 0 calculatedAmount
        const prevTaxes = (Array.isArray(existingOrder?.taxes) && existingOrder.taxes.length > 0)
            ? existingOrder.taxes
            : [...branchTaxesList, ...orderTypeTaxesList];

        const zeroTaxesMap = new Map();
        for (const t of prevTaxes) {
            const taxObj = t.toObject ? t.toObject() : { ...t };
            if (!taxObj || !taxObj.taxname) continue;
            const key = String(taxObj.taxid ?? taxObj.taxname);
            if (!zeroTaxesMap.has(key)) {
                zeroTaxesMap.set(key, {
                    ...taxObj,
                    calculatedAmount: 0,
                });
            }
        }
        allTaxes = Array.from(zeroTaxesMap.values());
    }

    let totalExclusiveTax = 0;
    allTaxes.forEach(t => {
        if (t.taxcomputation !== 'inclusive') {
            totalExclusiveTax += (Number(t.calculatedAmount) || 0);
        }
    });
    const totaltax = parseFloat(totalExclusiveTax.toFixed(decimalPlaces));

    // 6. After-Tax Charges
    const afterTaxBase = netSubtotal + totalBeforeTaxChargeAmount + totaltax;
    let totalAfterTaxChargeAmount = 0;
    const afterTaxCharges = finalActiveCharges
        .filter(c => c.applicationtiming === 'after_tax')
        .map(c => {
            const chg = c.toObject ? c.toObject() : { ...c };
            const name = String(chg.name || chg.chargename || chg.eventname || '');
            const cVal = parseFloat(chg.chargevalue ?? chg.chargeValue ?? chg.val ?? chg.value ?? chg.price ?? chg.amount ?? 0);
            const cType = String(chg.chargetype || chg.chargeType || 'percentage').toLowerCase() === 'fixed' ? 'fixed' : 'percentage';
            const cAmt = cumulativeSubtotal <= 0 ? 0 : (cType === 'percentage'
                ? parseFloat(((afterTaxBase * cVal) / 100).toFixed(decimalPlaces))
                : parseFloat(cVal.toFixed(decimalPlaces)));
            totalAfterTaxChargeAmount += cAmt;
            return {
                name,
                amount: cAmt,
                chargetype: cType,
                chargevalue: cVal,
                applicationtiming: 'after_tax',
            };
        });

    const membershipSnapshot = activeMembership
        ? {
            membershipid: activeMembership.membershipid,
            memberCode: activeMembership.memberCode || '',
            planid: activeMembership.planid,
            planname: activeMembership.planname || '',
            badgeText: activeMembership.badgeText || 'VIP',
            badgeColor: activeMembership.badgeColor || '#0d9488',
            discounttype: activeMembership.discounttype || 'none',
            discountvalue: activeMembership.discountvalue || 0,
            maxdiscountamount: activeMembership.maxdiscountamount || 0,
            discountamount: resolvedMembershipOrderDiscount,
            allowCouponStacking: Boolean(activeMembership.allowCouponStacking ?? activeMembership.benefits?.allowCouponStacking),
            allowanceSavings: resolvedMembershipAllowanceSavings,
            redeemedAllowances: Array.isArray(activeMembership.redeemedAllowances) ? activeMembership.redeemedAllowances : [],
        }
        : null;

    const parsedAdditionalCharges = isSpecialDay ? [] : [...beforeTaxCharges, ...afterTaxCharges];
    const parsedSpecialDayCharges = isSpecialDay ? [...beforeTaxCharges, ...afterTaxCharges] : [];

    // 7. Grand Total & Round-Off
    const rawGrandTotal = netSubtotal + totalBeforeTaxChargeAmount + totaltax + totalAfterTaxChargeAmount;
    const roundoffSetting = branchSetting?.roundoff || existingOrder?.roundoff || reqBody?.roundoff || { status: false };

    let roundoffObj = { status: false, roundtype: null, roundedAmount: 0 };
    let finalTotalPrice = parseFloat(rawGrandTotal.toFixed(decimalPlaces));

    if (roundoffSetting && roundoffSetting.status) {
        const rawRoundType = String(roundoffSetting.roundoffType || roundoffSetting.roundtype || 'nearest').toLowerCase();
        let rType;
        let roundedGrand;

        if (rawRoundType === 'round_down' || rawRoundType === 'down' || rawRoundType.includes('down')) {
            rType = 'round_down';
            roundedGrand = Math.floor(rawGrandTotal);
        } else if (rawRoundType === 'nearest_05' || rawRoundType.includes('05') || rawRoundType.includes('0.05') || rawRoundType.includes('5 cent')) {
            rType = 'nearest_05';
            roundedGrand = Math.round(rawGrandTotal / 0.05) * 0.05;
        } else if (rawRoundType === 'nearest_10' || rawRoundType.includes('10') || rawRoundType.includes('0.10') || rawRoundType.includes('10 cent')) {
            rType = 'nearest_10';
            roundedGrand = Math.round(rawGrandTotal / 0.10) * 0.10;
        } else if (rawRoundType === 'nearest_integer' || rawRoundType === 'nearest' || rawRoundType.includes('whole') || rawRoundType.includes('integer')) {
            rType = 'nearest_integer';
            roundedGrand = Math.round(rawGrandTotal);
        } else {
            rType = 'round_up';
            roundedGrand = Math.ceil(rawGrandTotal);
        }

        const scaleFactor = Math.pow(10, decimalPlaces);
        roundedGrand = Math.round(roundedGrand * scaleFactor) / scaleFactor;
        const rAmount = parseFloat((roundedGrand - rawGrandTotal).toFixed(decimalPlaces));
        roundoffObj = {
            status: true,
            roundtype: rType,
            roundoffType: rType,
            roundedAmount: rAmount,
        };
        finalTotalPrice = parseFloat(roundedGrand.toFixed(decimalPlaces));
    }

    const splitSummary = computeSplitTenderBalanceSummary({
        totalprice: finalTotalPrice,
        reservationDepositApplied: reservationDepositApplied ?? existingOrder?.reservationDepositApplied ?? 0,
        giftCardPaidAmount: giftCardPaidAmount ?? existingOrder?.giftCardPaidAmount ?? 0,
        walletPaidAmount: walletPaidAmount ?? existingOrder?.walletPaidAmount ?? 0,
        decimalPlaces,
    });

    return {
        subtotalprice: cumulativeSubtotal,
        discountAmount: resolvedDiscountAmount,
        membershipDiscountAmount: resolvedMembershipDiscount,
        loyaltyPointsDiscount: resolvedLoyaltyDiscount,
        netSubtotal,
        coupon: couponSnapshot,
        membership: membershipSnapshot,
        loyalty: loyaltySnapshot,
        taxes: allTaxes,
        branchTaxes,
        orderTypeTaxes,
        itemTaxes,
        totaltax,
        additionalCharges: parsedAdditionalCharges,
        specialDayCharges: parsedSpecialDayCharges,
        roundoff: roundoffObj,
        roundoffAmount: roundoffObj.roundedAmount,
        totalprice: finalTotalPrice,
        reservationDepositApplied: splitSummary.reservationDepositApplied,
        giftCardPaidAmount: splitSummary.giftCardPaidAmount,
        walletPaidAmount: splitSummary.walletPaidAmount,
        remainingPaidAmount: splitSummary.remainingPaidAmount,
        balanceDue: splitSummary.balanceDue,
        taxApplicationMode: taxAppMode,
        inclusiveTaxIncreasesPrice,
        itemTaxOverridesBranch,
        itemTaxOverridesOrderType,
        orderTypeTaxOverridesBranch,
        items,
    };
};

/**
 * Recalculates order billing across all KOT items when new items are added to an existing order.
 */
const recalculateOrderBilling = (existingOrder, branchSettingOrData, branchDataFallback, reqBody = {}, decimalPlaces = 2, catalogItems = null, options = {}) => {
    // Resolve branchSetting and branchData safely from passed arguments
    let branchSetting;
    let branchData;

    if (branchSettingOrData && (branchSettingOrData.taxes !== undefined || branchSettingOrData.ordertypes !== undefined || branchSettingOrData.taxApplicationMode !== undefined)) {
        branchSetting = branchSettingOrData;
        branchData = branchDataFallback || branchSettingOrData;
    } else {
        branchData = branchSettingOrData || branchDataFallback || {};
        branchSetting = branchData.branchSetting || branchDataFallback?.branchSetting || branchData;
    }

    const orderType = existingOrder.ordertype || reqBody?.ordertype || 'Dine-in';
    const dec = branchData.decimal || decimalPlaces || 2;

    // Flatten all items across all active (non-cancelled) KOT details
    const allKotItems = [];
    for (const kot of (existingOrder.kotDetails || [])) {
        if (kot.kotStatus === 'Cancelled') continue;
        for (const item of (kot.kotItems || [])) {
            if (item.itemStatus === 'Cancelled') continue;
            allKotItems.push(item);
        }
    }

    // Run unified calculation across all items in all KOTs
    const billingResult = calculateOrderBilling({
        items: allKotItems,
        ordertype: orderType,
        branchSetting,
        branchData,
        existingOrder,
        catalogItems,
        reqBody,
        decimalPlaces: dec,
        coupon: options?.coupon !== undefined ? options.coupon : (reqBody?.removeCoupon ? null : undefined),
        discountAmount: options?.discountAmount,
        membership: options?.membership !== undefined ? options.membership : (reqBody?.removeMembership ? null : undefined),
        loyalty: options?.loyalty !== undefined ? options.loyalty : (reqBody?.removeLoyalty ? null : undefined),
    });

    // Apply calculated results to existingOrder
    existingOrder.subtotalprice = billingResult.subtotalprice;
    existingOrder.discountAmount = billingResult.discountAmount;
    existingOrder.membershipDiscountAmount = billingResult.membershipDiscountAmount;
    existingOrder.loyaltyPointsDiscount = billingResult.loyaltyPointsDiscount;
    existingOrder.coupon = billingResult.coupon;
    existingOrder.membership = billingResult.membership;
    existingOrder.loyalty = billingResult.loyalty;
    existingOrder.taxes = billingResult.taxes;
    existingOrder.branchTaxes = billingResult.branchTaxes;
    existingOrder.orderTypeTaxes = billingResult.orderTypeTaxes;
    existingOrder.itemTaxes = billingResult.itemTaxes;
    existingOrder.totaltax = billingResult.totaltax;
    existingOrder.additionalCharges = billingResult.additionalCharges;
    existingOrder.specialDayCharges = billingResult.specialDayCharges;
    existingOrder.roundoff = billingResult.roundoff;
    existingOrder.roundoffAmount = billingResult.roundoffAmount;
    existingOrder.totalprice = billingResult.totalprice;
    if (
        Number(existingOrder.reservationDepositApplied || 0) > 0 ||
        Number(existingOrder.giftCardPaidAmount || 0) > 0 ||
        Number(existingOrder.walletPaidAmount || 0) > 0
    ) {
        existingOrder.remainingPaidAmount = billingResult.remainingPaidAmount;
        existingOrder.balanceDue = billingResult.balanceDue;
    }
    existingOrder.taxApplicationMode = billingResult.taxApplicationMode;
    existingOrder.inclusiveTaxIncreasesPrice = billingResult.inclusiveTaxIncreasesPrice;
    existingOrder.itemTaxOverridesBranch = billingResult.itemTaxOverridesBranch;
    existingOrder.itemTaxOverridesOrderType = billingResult.itemTaxOverridesOrderType;
    existingOrder.orderTypeTaxOverridesBranch = billingResult.orderTypeTaxOverridesBranch;

    return billingResult;
};

module.exports = {
    computeSplitTenderBalanceSummary,
    calculateOrderBilling,
    recalculateOrderBilling,
};