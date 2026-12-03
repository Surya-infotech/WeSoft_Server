/**
 * FiscalYear documents store `startdate` / `enddate` as `DD-MM-YYYY`.
 * `new Date("31-12-2026")` is Invalid Date in JS (parsed as MM-DD-YYYY).
 * Falls back to `new Date(s)` for ISO-like strings.
 * @param {string} value
 * @returns {Date|null}
 */
function parseFiscalBoundaryUtc(value) {
    const s = String(value || "").trim();
    const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(s);
    if (dmy) {
        const day = parseInt(dmy[1], 10);
        const month = parseInt(dmy[2], 10);
        const year = parseInt(dmy[3], 10);
        if (!Number.isFinite(day) || !Number.isFinite(month) || !Number.isFinite(year)) return null;
        return new Date(Date.UTC(year, month - 1, day));
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
}

module.exports = { parseFiscalBoundaryUtc };
