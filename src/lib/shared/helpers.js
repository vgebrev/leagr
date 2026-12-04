/** @param {Date} date */
export function dateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
}

/** @param {Date | null | undefined} date */
export function dateTimeString(date) {
    if (!date) return '';
    const time = date.toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });

    const datePart = date.toLocaleDateString(undefined, {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric'
    });

    return `${time}, ${datePart}`;
}

/** @param {string | null | undefined} dateString */
export function formatDisplayDate(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);

    return date.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });
}

/**
 * @param {Date | null | undefined} date
 * @param {number[]} [competitionDays]
 */
export function isCompetitionDay(date, competitionDays = [6]) {
    if (!date) return false;
    if (!competitionDays || !Array.isArray(competitionDays) || competitionDays.length === 0)
        return true;
    return competitionDays.includes(date.getDay());
}

/**
 * @param {Date | string | null | undefined} date
 * @param {number} hours
 */
export function isDateInPast(date, hours = 0) {
    if (!date) return false;
    const limit = new Date(date);
    limit.setDate(limit.getDate() + 1); // Add 1 day to check midnight of the following day
    limit.setHours(hours, 0, 0, 0);
    return limit < new Date();
}

/**
 * @param {string | null | undefined} dateString
 * @param {LeagueSettings | null | undefined} settings
 * @param {Date} [now] - The moment to judge by (injectable for server-side callers' tests)
 */
export function isCompetitionEnded(dateString, settings, now = new Date()) {
    if (!dateString) return false;

    if (!settings || !settings.registrationWindow?.enabled) {
        return isDateInPast(dateString);
    }

    const [hours, minutes] = settings.registrationWindow.endTime.split(':').map(Number);
    const competitionEndDate = new Date(dateString);
    competitionEndDate.setDate(
        competitionEndDate.getDate() + settings.registrationWindow.endDayOffset
    );
    competitionEndDate.setHours(hours, minutes, 0, 0);

    return now > competitionEndDate;
}

/**
 * Whether the session's registration window has opened.
 *
 * The same gate the players page applies to signups, and now the moment the fantasy
 * market opens too — the pool is what fantasy prices, so the two must agree.
 * @param {string | null | undefined} dateString
 * @param {LeagueSettings | null | undefined} settings
 */
export function isRegistrationOpen(dateString, settings) {
    const opensAt = registrationOpensAt(dateString, settings);
    return opensAt === null || new Date() >= opensAt;
}

/**
 * The moment the session's registration window opens, or null when there is no window
 * (no date, or the league has the window disabled) - i.e. registration is always open.
 *
 * The single definition of "open", shared by isRegistrationOpen() and the scheduler that
 * announces it, so the two can never disagree.
 * @param {string | null | undefined} dateString
 * @param {LeagueSettings | null | undefined} settings
 * @returns {Date | null}
 */
export function registrationOpensAt(dateString, settings) {
    if (!dateString) return null;
    if (!settings?.registrationWindow?.enabled) return null;

    const [hours, minutes] = settings.registrationWindow.startTime.split(':').map(Number);

    const openDate = new Date(dateString);
    openDate.setDate(openDate.getDate() + settings.registrationWindow.startDayOffset);
    openDate.setHours(hours, minutes, 0, 0);

    return openDate;
}

/**
 * @param {string | null | undefined} dateString
 * @param {LeagueSettings | null | undefined} settings
 */
export function isTeamDrawOpen(dateString, settings) {
    if (!dateString) return true;
    if (!settings?.registrationWindow?.enabled) return true;

    const dayOffset = settings.registrationWindow.teamDrawDayOffset ?? -1;
    const time = settings.registrationWindow.teamDrawTime ?? '16:00';
    const [hours, minutes] = time.split(':').map(Number);

    const drawOpenDate = new Date(dateString);
    drawOpenDate.setDate(drawOpenDate.getDate() + dayOffset);
    drawOpenDate.setHours(hours, minutes, 0, 0);

    return new Date() >= drawOpenDate;
}

/**
 * Whether any match in the session has a recorded score.
 *
 * This is the moment a fantasy squad locks: once football has been played there is no
 * more picking. Any score counts, not just the opening fixture's — scores are entered
 * from the match tracker in whatever order the admin opens them, and a squad edited
 * after the second round was written down is no less late. Byes carry no score and can
 * never be played, and a blank sheet of nulls is a schedule, not a result.
 * @param {{rounds?: Array<Array<Record<string, any>>>, 'knockout-games'?: {bracket?: Array<Record<string, any>>}}|null|undefined} games
 * @returns {boolean}
 */
export function hasSessionStarted(games) {
    /** @param {Record<string, any>|null|undefined} match */
    const isPlayed = (match) =>
        match != null && !match.bye && match.homeScore != null && match.awayScore != null;

    const rounds = Array.isArray(games?.rounds) ? games.rounds : [];
    if (rounds.some((round) => Array.isArray(round) && round.some(isPlayed))) return true;

    const bracket = games?.['knockout-games']?.bracket;
    return Array.isArray(bracket) && bracket.some(isPlayed);
}

/**
 * @param {unknown} val
 * @returns {val is Record<string, unknown>}
 */
export function isObject(val) {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/** @param {string | null | undefined} str */
export function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
}

/** @param {string | null | undefined} str */
export function titleCase(str) {
    if (!str) return '';
    return str
        .split(' ')
        .map((word) => capitalize(word))
        .join(' ');
}

/**
 * @template T
 * @param {T[]} arr
 * @param {number} offset
 * @returns {T[]}
 */
export function rotateArray(arr, offset) {
    const len = arr.length;
    const shift = offset % len;
    return arr.slice(shift).concat(arr.slice(0, shift));
}

/** @type {TeamColour[]} */
/** @type {TeamColour[]} */
export const teamColours = ['blue', 'white', 'orange', 'green', 'black'];

/** @type {Record<TeamColour, TeamStyle>} */
export const teamStyles = {
    blue: {
        text: '!text-blue-100 bg-blue-500 dark:bg-blue-500',
        header: 'bg-blue-600 dark:bg-blue-600 text-white',
        row: 'bg-blue-500',
        button: 'white',
        buttonClass:
            '!text-blue-100 !border-blue-100 hover:!bg-blue-600 hover:!text-white focus:!ring-blue-600 active:!ring-blue-600',
        border: 'border !border-blue-600',
        confetti: ['#2b7fff', '#bedbff'],
        bgHex: '#3b82f6',
        logoPrompt: { primary: 'royal blue', secondary: ['white', 'gold', 'silver', 'sky blue'] }
    },
    orange: {
        text: '!text-orange-100 bg-orange-500 dark:bg-orange-500',
        header: 'bg-orange-600 dark:bg-orange-600 text-white',
        row: 'bg-orange-500',
        button: 'white',
        buttonClass:
            '!text-orange-100 !border-orange-100 hover:!bg-orange-600 hover:!text-white focus:!ring-orange-600 active:!ring-orange-600',
        border: 'border !border-orange-600',
        confetti: ['#ff6900', '#ffd6a8'],
        bgHex: '#f97316',
        logoPrompt: { primary: 'vibrant orange', secondary: ['black', 'white', 'gold', 'dark red'] }
    },
    green: {
        text: '!text-green-100 bg-green-500 dark:bg-green-500',
        header: 'bg-green-600 dark:bg-green-600 text-white',
        row: 'bg-green-500',
        button: 'white',
        buttonClass:
            '!text-green-100 !border-green-100 hover:!bg-green-600 hover:!text-white focus:!ring-green-600 active:!ring-green-600',
        border: 'border !border-green-600',
        confetti: ['#00c951', '#b9f8cf'],
        bgHex: '#22c55e',
        logoPrompt: {
            primary: 'emerald green',
            secondary: ['white', 'gold', 'lime green', 'dark green']
        }
    },
    white: {
        text: '!text-gray-800 bg-gray-100 dark:bg-gray-100',
        header: 'bg-gray-200 dark:bg-gray-200 text-gray-800 dark:text-gray-800',
        row: 'bg-gray-100',
        button: 'black',
        buttonClass:
            '!text-gray-800 !border-gray-800 hover:!bg-gray-200 hover:!text-gray-800 focus:!ring-gray-200 active:!ring-gray-200',
        border: 'border !border-gray-200',
        confetti: ['#6a7282', '#e5e7eb'],
        bgHex: '#f3f4f6',
        logoPrompt: { primary: 'white', secondary: ['silver', 'light grey', 'gold', 'platinum'] }
    },
    black: {
        text: '!text-gray-100 bg-gray-800 dark:bg-gray-800',
        header: 'bg-gray-900 dark:bg-gray-900 text-white',
        row: 'bg-gray-700',
        button: 'white',
        buttonClass:
            '!text-gray-100 !border-gray-100 hover:!bg-gray-900 hover:!text-white focus:!ring-gray-900 active:!ring-gray-900',
        border: 'border !border-gray-900',
        confetti: ['#1c1917', '#79716b'],
        bgHex: '#374151',
        logoPrompt: { primary: 'black', secondary: ['gold', 'silver', 'crimson red', 'white'] }
    },
    red: {
        text: '!text-red-100 bg-red-500 dark:bg-red-500',
        header: 'bg-red-600 dark:bg-red-600 text-white',
        row: 'bg-red-500',
        button: 'white',
        buttonClass:
            '!text-red-100 !border-red-100 hover:!bg-red-600 hover:!text-white focus:!ring-red-600 active:!ring-red-600',
        border: 'border !border-red-600',
        confetti: ['#dc2626', '#fecaca']
    },
    gray: {
        text: '!text-gray-700 dark:!text-gray-200 dark:bg-gray-700 bg-gray-200',
        header: 'dark:bg-gray-700 bg-gray-200 text-gray-700 dark:text-gray-200',
        row: 'bg-gray-100 dark:bg-gray-600',
        button: 'primary',
        buttonClass:
            '!text-gray-700 !border-gray-700 hover:!bg-gray-200 hover:!text-gray-700 focus:!ring-gray-200 active:!ring-gray-200 dark:!text-gray-200 dark:!border-gray-200 dark:hover:!bg-gray-700 dark:hover:!text-gray-200 dark:focus:!ring-gray-700 dark:active:!ring-gray-700',
        border: 'border !border-gray-200 dark:!border-gray-700',
        confetti: ['#6a7282', '#e5e7eb']
    },
    default: {
        text: '!text-gray-700 dark:!text-gray-200 dark:bg-gray-700 bg-gray-200',
        header: 'dark:bg-gray-700 bg-gray-200 text-gray-700 dark:text-gray-200',
        row: 'bg-gray-100 dark:bg-gray-600',
        button: 'primary',
        buttonClass:
            '!text-gray-700 !border-gray-700 hover:!bg-gray-200 hover:!text-gray-700 focus:!ring-gray-200 active:!ring-gray-200 dark:!text-gray-200 dark:!border-gray-200 dark:hover:!bg-gray-700 dark:hover:!text-gray-200 dark:focus:!ring-gray-700 dark:active:!ring-gray-700',
        border: 'border !border-gray-200 dark:!border-gray-700',
        confetti: ['#6a7282', '#e5e7eb']
    }
};

/**
 * Message from a caught value. `catch` binds `unknown` under strict mode, and a thrown
 * value need not be an Error, so read `.message` through this rather than asserting.
 * @param {unknown} err
 * @param {string} [fallback] - used when the value carries no usable message
 * @returns {string}
 */
export function errorMessage(err, fallback = 'Unknown error') {
    if (err instanceof Error) return err.message;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object' && 'message' in err) {
        return String(/** @type {{message: unknown}} */ (err).message);
    }
    return fallback;
}

/**
 * Node's filesystem/system errno from a caught value, e.g. 'ENOENT'.
 * @param {unknown} err
 * @returns {string | undefined}
 */
export function errorCode(err) {
    if (err && typeof err === 'object' && 'code' in err) {
        return String(/** @type {{code: unknown}} */ (err).code);
    }
    return undefined;
}

/**
 * HTTP status carried by an API error (HttpError, SvelteKit's error()).
 * @param {unknown} err
 * @returns {number | undefined}
 */
export function errorStatus(err) {
    if (err && typeof err === 'object' && 'status' in err) {
        const status = Number(/** @type {{status: unknown}} */ (err).status);
        return Number.isFinite(status) ? status : undefined;
    }
    return undefined;
}

/**
 * A number with its English ordinal suffix: 1st, 2nd, 3rd, 4th, 11th, 22nd.
 * @param {number} n
 * @returns {string}
 */
export function ordinal(n) {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th';
    return `${n}${suffix}`;
}

/**
 * Human-readable label for a cup exit round as stored in rankings history.
 * @param {string|null|undefined} round - 'winner', 'final', 'semi', 'quarter', 'round-of-N'
 * @returns {string|null} Display label, or null when there is no round
 */
export function formatCupRound(round) {
    if (!round) return null;

    switch (round) {
        case 'winner':
            return 'Cup Winner';
        case 'final':
            return 'Final';
        case 'semi':
            return 'Semi Finals';
        case 'quarter':
            return 'Quarter Finals';
        default:
            if (round.startsWith('round-of-')) {
                return `Round of ${round.replace('round-of-', '')}`;
            }
            return round;
    }
}

/**
 * Wait for a promise, but no longer than `ms`: resolves with its value if it settles in
 * time, otherwise (or if it rejects) with `fallback`. Never rejects. The timer is cleared
 * as soon as either side wins, so it never holds a process open.
 * @template T, F
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {F} fallback
 * @returns {Promise<T | F>}
 */
export function settleWithin(promise, ms, fallback) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    /** @type {Promise<F>} */
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
    });
    return Promise.race([promise.catch(() => fallback), timeout]).finally(() =>
        clearTimeout(timer)
    );
}
