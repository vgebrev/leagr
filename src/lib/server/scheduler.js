import { readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appEvents } from './events.js';
import { logger } from './logger.js';
import { getEffectiveLeagueSettings } from '#lib/shared/defaults.js';
import { errorMessage, registrationOpensAt } from '#lib/shared/helpers.js';
import { isValidSubdomain } from '#lib/shared/validation.js';

/**
 * Raises time-based application events (see events.js).
 *
 * Once a minute it asks, for every league: has a scheduled moment just passed that has not
 * been announced yet? v1 raises only `registration.opened`.
 *
 * - **Durable, not in-memory.** What has fired is recorded per league in
 *   `data/{leagueId}/scheduler.json`, so restarts and deploys neither repeat nor lose events.
 *   It is a league-level file, not the session's day file, because the scheduler runs before
 *   anyone has registered: writing a day file would create sessions that rankings, recaps and
 *   the news feed then scan.
 * - **Marker first, then emit.** A crash between the two loses one notification, never sends two.
 * - **Bounded catch-up.** A moment is only announced within CATCH_UP_MS of it passing, so an
 *   outage across the opening time is recovered, but a long one never produces a stale
 *   "registration is open!" hours later.
 * - **Same definition of "open" as the app** (`registrationOpensAt`), evaluated in the
 *   container's time zone (TZ, set from APP_TZ by deploy.sh).
 */

/** How late an event may still be raised after its moment has passed. */
export const CATCH_UP_MS = 2 * 60 * 60 * 1000;

/** Markers older than this (by session date) are dropped on write. */
const RETAIN_DAYS = 60;

/** Session dates considered each tick, relative to today. Covers any sane window offset. */
const LOOK_BACK_DAYS = 7;
const LOOK_AHEAD_DAYS = 14;

const STATE_FILE = 'scheduler.json';

/** @typedef {Partial<Record<keyof AppEventMap, Record<string, string>>>} SchedulerState */

/**
 * @param {Date} date
 * @returns {string} YYYY-MM-DD in local time
 */
function localDateString(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Session dates near `now` that fall on one of the league's competition days.
 * @param {Date} now
 * @param {number[]} competitionDays - weekday numbers (0=Sunday)
 * @returns {string[]}
 */
function candidateSessionDates(now, competitionDays) {
    /** @type {string[]} */
    const dates = [];
    for (let offset = -LOOK_BACK_DAYS; offset <= LOOK_AHEAD_DAYS; offset++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
        if (competitionDays.includes(day.getDay())) dates.push(localDateString(day));
    }
    return dates;
}

/**
 * @param {object} [options]
 * @param {import('./events.js').EventBus} [options.bus]
 * @param {string} [options.dataRoot] - Directory holding one subdirectory per league
 * @param {() => Date} [options.now]
 */
export function createScheduler({
    bus = appEvents,
    dataRoot = join(process.cwd(), 'data'),
    now = () => new Date()
} = {}) {
    /** @type {ReturnType<typeof setInterval> | null} */
    let timer = null;
    let ticking = false;

    /** @returns {Promise<string[]>} league ids: valid league names with an info.json */
    async function listLeagues() {
        const entries = await readdir(dataRoot, { withFileTypes: true });
        return entries
            .filter((e) => e.isDirectory() && isValidSubdomain(e.name))
            .map((e) => e.name)
            .filter((id) => existsSync(join(dataRoot, id, 'info.json')));
    }

    /**
     * @param {string} leagueId
     * @returns {Promise<LeagueSettings>}
     */
    async function loadSettings(leagueId) {
        const info = JSON.parse(await readFile(join(dataRoot, leagueId, 'info.json'), 'utf-8'));
        return getEffectiveLeagueSettings(info);
    }

    /**
     * @param {string} leagueId
     * @returns {Promise<SchedulerState>}
     */
    async function loadState(leagueId) {
        const path = join(dataRoot, leagueId, STATE_FILE);
        if (!existsSync(path)) return {};
        return JSON.parse(await readFile(path, 'utf-8'));
    }

    /**
     * Write via a temp file and rename, so a crash mid-write cannot leave a torn file.
     * @param {string} leagueId
     * @param {SchedulerState} state
     * @param {Date} at
     */
    async function saveState(leagueId, state, at) {
        const cutoff = localDateString(
            new Date(at.getFullYear(), at.getMonth(), at.getDate() - RETAIN_DAYS)
        );
        for (const markers of Object.values(state)) {
            for (const date of Object.keys(markers ?? {})) {
                if (date < cutoff) delete markers?.[date];
            }
        }
        const path = join(dataRoot, leagueId, STATE_FILE);
        await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2));
        await rename(`${path}.tmp`, path);
    }

    /**
     * @param {string} leagueId
     * @param {Date} at
     */
    async function tickLeague(leagueId, at) {
        const settings = await loadSettings(leagueId);
        if (!settings.registrationWindow?.enabled) return;

        /** @type {SchedulerState | null} */
        let state = null;
        for (const date of candidateSessionDates(at, settings.competitionDays ?? [])) {
            const opensAt = registrationOpensAt(date, settings);
            if (!opensAt) continue;
            const lateBy = at.getTime() - opensAt.getTime();
            if (lateBy < 0 || lateBy > CATCH_UP_MS) continue;

            state ??= await loadState(leagueId);
            const markers = (state['registration.opened'] ??= {});
            if (markers[date]) continue;

            markers[date] = at.toISOString();
            try {
                await saveState(leagueId, state, at);
            } catch (err) {
                // Without the marker, emitting could repeat on every tick: stay silent.
                delete markers[date];
                logger.error('[scheduler] Could not record event; not raising it', {
                    leagueId,
                    date,
                    event: 'registration.opened',
                    error: errorMessage(err)
                });
                continue;
            }

            logger.info('[scheduler] Raising registration.opened', {
                leagueId,
                date,
                lateBySeconds: Math.round(lateBy / 1000)
            });
            bus.emit('registration.opened', { leagueId, date });
        }
    }

    const api = {
        /** Evaluate every league once. Safe to call concurrently: overlapping calls are skipped. */
        async tick() {
            if (ticking) return;
            ticking = true;
            try {
                const at = now();
                /** @type {string[]} */
                let leagues = [];
                try {
                    leagues = await listLeagues();
                } catch (err) {
                    logger.error('[scheduler] Could not list leagues', {
                        dataRoot,
                        error: errorMessage(err)
                    });
                }
                for (const leagueId of leagues) {
                    try {
                        await tickLeague(leagueId, at);
                    } catch (err) {
                        logger.error('[scheduler] League tick failed', {
                            leagueId,
                            error: errorMessage(err)
                        });
                    }
                }
            } finally {
                ticking = false;
            }
        },

        /**
         * Tick now (catching up after a restart), then every `intervalMs`. The timer is unref'd
         * so it never keeps the process - or a build - alive on its own.
         * @param {number} [intervalMs]
         */
        start(intervalMs = 60_000) {
            if (timer) return;
            void api.tick();
            timer = setInterval(() => void api.tick(), intervalMs);
            timer.unref?.();
            logger.info('[scheduler] Started', { intervalMs, catchUpMs: CATCH_UP_MS });
        },

        stop() {
            if (timer) clearInterval(timer);
            timer = null;
        }
    };

    return api;
}
