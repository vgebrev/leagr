/**
 * "Regular players": the Rankings page's active-player filter, shared so the year
 * recap's team awards use exactly the same rule. A regular has 2+ appearances and
 * last appeared within 2 months of the reference date.
 */

/**
 * The date a year's regulars are judged against: today for the current year,
 * 31 December for a past one.
 * @param {number} year
 * @param {Date} [now]
 * @returns {Date}
 */
export function regularsReferenceDate(year, now = new Date()) {
    return year < now.getFullYear() ? new Date(year, 11, 31) : now;
}

/**
 * @param {string|null|undefined} lastAppearance - YYYY-MM-DD
 * @param {number|null|undefined} appearances
 * @param {Date} referenceDate - see regularsReferenceDate
 * @returns {boolean}
 */
export function isRegularPlayer(lastAppearance, appearances, referenceDate) {
    if (!lastAppearance || (appearances ?? 0) < 2) return false;
    const twoMonthsAgo = new Date(
        referenceDate.getFullYear(),
        referenceDate.getMonth() - 2,
        referenceDate.getDate()
    );
    return new Date(lastAppearance) >= twoMonthsAgo;
}
