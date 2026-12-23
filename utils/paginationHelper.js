/**
 * Universal Server-Side Pagination, Sorting, and Filtering Helper for SavoryOps
 * Handles Mongoose query pagination, regex multi-field search, and sorting.
 *
 * @param {import('mongoose').Model} model - Mongoose model instance
 * @param {Object} queryParams - Express req.query object (page, limit, search, sortBy, order, status)
 * @param {Object} options - Configuration options
 * @param {Array<string>} [options.searchFields=[]] - Fields to search using regex
 * @param {Object} [options.defaultSort={ updatedAt: -1 }] - Fallback sort object
 * @param {Object} [options.baseFilter={}] - Base filter conditions
 * @param {Function} [options.customFilter=null] - Optional function to extend the filter: (filter, queryParams) => filter
 * @returns {Promise<{ isPaginated: boolean, data: Array, totalRecords?: number, totalPages?: number, currentPage?: number, pageSize?: number }>}
 */
async function paginateQuery(model, queryParams = {}, options = {}) {
    const {
        searchFields = [],
        defaultSort = { updatedAt: -1 },
        baseFilter = {},
        customFilter = null,
        transform = null,
    } = options;

    const hasPaginationParam = queryParams.page !== undefined || queryParams.limit !== undefined;

    // 1. Build Base Filter
    let filter = { ...baseFilter };

    if (customFilter && typeof customFilter === 'function') {
        filter = customFilter(filter, queryParams);
    }

    // 2. Status filter if explicitly passed (not empty string)
    if (queryParams.status !== undefined && queryParams.status !== '' && queryParams.status !== 'all') {
        if (queryParams.status === 'true' || queryParams.status === true) {
            filter.status = true;
        } else if (queryParams.status === 'false' || queryParams.status === false) {
            filter.status = false;
        } else {
            filter.status = queryParams.status;
        }
    }

    // 3. Search filter
    if (queryParams.search && searchFields.length > 0) {
        const rawSearch = String(queryParams.search).trim();
        if (rawSearch) {
            const escaped = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const searchRegex = new RegExp(escaped, 'i');

            const searchConditions = searchFields.map((field) => ({
                [field]: searchRegex,
            }));

            // Handle composite full-name searches (e.g., "John Doe")
            const words = rawSearch.split(/\s+/).filter(Boolean);
            if (words.length >= 2) {
                const firstWordRegex = new RegExp(words[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
                const lastWordRegex = new RegExp(words[words.length - 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

                if (searchFields.includes('customerfirstname') && searchFields.includes('customerlastname')) {
                    searchConditions.push({
                        customerfirstname: firstWordRegex,
                        customerlastname: lastWordRegex,
                    });
                }
                if (searchFields.includes('ownerfirstname') && searchFields.includes('ownerlastname')) {
                    searchConditions.push({
                        ownerfirstname: firstWordRegex,
                        ownerlastname: lastWordRegex,
                    });
                }
                if (searchFields.includes('employeefirstname') && searchFields.includes('employeelastname')) {
                    searchConditions.push({
                        employeefirstname: firstWordRegex,
                        employeelastname: lastWordRegex,
                    });
                }
            }

            if (filter.$or) {
                filter = { $and: [{ ...filter }, { $or: searchConditions }] };
            } else {
                filter.$or = searchConditions;
            }
        }
    }

    // 4. Build Sort Object
    let sortObj = { ...defaultSort };
    if (queryParams.sortBy) {
        const sortBy = String(queryParams.sortBy).trim();
        const order =
            queryParams.order === 'asc' || queryParams.order === '1' || queryParams.order === 1
                ? 1
                : -1;

        if (sortBy === 'fullname' || sortBy === 'customername') {
            if (model?.schema?.paths?.customername) {
                sortObj = { customername: order };
            } else {
                sortObj = { customerfirstname: order, customerlastname: order };
            }
        } else if (sortBy === 'ownername') {
            if (model?.schema?.paths?.ownername) {
                sortObj = { ownername: order };
            } else {
                sortObj = { ownerfirstname: order, ownerlastname: order };
            }
        } else if (sortBy === 'employeename') {
            if (model?.schema?.paths?.employeename) {
                sortObj = { employeename: order };
            } else {
                sortObj = { employeefirstname: order, employeelastname: order };
            }
        } else if (sortBy === 'orderDateFormatted' || sortBy === 'orderdate') {
            sortObj = { createdAt: order };
        } else if (sortBy === 'totalDiscount') {
            sortObj = { totalDiscountAmount: order };
        } else {
            sortObj = { [sortBy]: order };
        }
    }

    // 5. If export/unpaginated mode requested (all=true or paginate=false), return filtered flat array
    if (queryParams.all === 'true' || queryParams.all === true || queryParams.paginate === 'false' || queryParams.pagination === 'false') {
        const query = model.find(filter).sort(sortObj);
        try { query.collation({ locale: 'en', strength: 2 }); } catch { /* collation optional */ }
        let records = await query.lean();
        if (typeof transform === 'function' && Array.isArray(records)) {
            records = records.map(transform);
        }
        return {
            isPaginated: false,
            data: records || [],
            totalRecords: records ? records.length : 0,
        };
    }

    // 6. If no pagination requested and no query filters, return legacy flat array
    if (!hasPaginationParam && !queryParams.search && !queryParams.sortBy && queryParams.status === undefined) {
        const query = model.find(filter).sort(sortObj);
        try { query.collation({ locale: 'en', strength: 2 }); } catch { /* collation optional */ }
        let records = await query.lean();
        if (typeof transform === 'function' && Array.isArray(records)) {
            records = records.map(transform);
        }
        return {
            isPaginated: false,
            data: records || [],
            totalRecords: records ? records.length : 0,
        };
    }

    // 7. Paginated Query Execution
    const page = Math.max(1, parseInt(queryParams.page, 10) || 1);
    const limit = Math.max(1, Math.min(200, parseInt(queryParams.limit, 10) || 10));

    const totalRecords = await model.countDocuments(filter);
    const totalPages = Math.ceil(totalRecords / limit) || 1;

    const query = model
        .find(filter)
        .sort(sortObj)
        .skip((page - 1) * limit)
        .limit(limit);

    try { query.collation({ locale: 'en', strength: 2 }); } catch { /* collation optional */ }
    let records = await query.lean();
    if (typeof transform === 'function' && Array.isArray(records)) {
        records = records.map(transform);
    }

    return {
        isPaginated: true,
        data: records || [],
        totalRecords,
        totalPages,
        currentPage: page,
        pageSize: limit,
    };
}

module.exports = { paginateQuery };