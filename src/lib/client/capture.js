/**
 * Capture mode: `/teams?capture=replay|teams` is opened by the capture service (a headless
 * browser in its own container) to record the draw replay or screenshot the teams.
 *
 * The page and the service talk through one attribute and one event, so the service needs
 * no knowledge of Leagr:
 * - the page sets `<html data-capture="ready">` once everything is loaded (logos included),
 *   or `"unavailable"` if there is nothing to capture;
 * - for a recording, the service starts recording and then dispatches `capture:start` on
 *   `window`; the page plays and sets `data-capture="done"` when the animation ends.
 */

/** @typedef {'replay' | 'teams'} CaptureMode */
/** @typedef {'ready' | 'done' | 'unavailable'} CaptureState */

export const CAPTURE_START_EVENT = 'capture:start';

/** @type {readonly CaptureMode[]} */
const MODES = ['replay', 'teams'];

/**
 * @param {{searchParams: {get: (name: string) => string | null}}} url - a URL, or SvelteKit's page.url
 * @returns {CaptureMode | null}
 */
export function getCaptureMode(url) {
    const mode = url.searchParams.get('capture');
    return MODES.find((m) => m === mode) ?? null;
}

/**
 * @param {CaptureState} state
 * @returns {void}
 */
export function setCaptureState(state) {
    document.documentElement.dataset.capture = state;
}

/**
 * How long the recording lingers on the finished draw, so viewers can read the final teams.
 * The service steps the page's (fake) clock, so this costs render time, not a real wait.
 */
export const FINAL_TEAMS_HOLD_MS = 8000;

/**
 * Report the recording done after `holdMs`.
 * @param {number} holdMs
 * @returns {void}
 */
export function finishCaptureAfter(holdMs) {
    setTimeout(() => setCaptureState('done'), holdMs);
}

/**
 * Every team-logo URL the page can show: the replay's flying logo (256) and the team
 * tables' watermark (512). Must stay in step with DrawReplay.svelte and TeamTable.svelte.
 * @param {string[]} teamNames
 * @param {string} date
 * @returns {string[]}
 */
export function teamLogoUrls(teamNames, date) {
    return teamNames.flatMap((name) =>
        [256, 512].map(
            (size) => `/api/teams/logos/${encodeURIComponent(name)}?date=${date}&size=${size}`
        )
    );
}

/**
 * Load and decode images so they paint instantly when shown. Logos are CSS backgrounds,
 * so waiting for network idle is not enough. Never rejects; gives up after `timeoutMs`
 * (a missing logo must not stop the capture).
 * @param {string[]} urls
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export async function preloadImages(urls, timeoutMs = 20000) {
    const all = Promise.allSettled(
        urls.map((src) => {
            const image = new Image();
            image.src = src;
            return image.decode();
        })
    );
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)));
    await Promise.race([all, timeout]);
    clearTimeout(timer);
}
