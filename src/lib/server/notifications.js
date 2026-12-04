import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appEvents } from './events.js';
import { getLeagueInfo } from './league.js';
import { logger } from './logger.js';
import { getWhatsApp } from './whatsapp.js';
import { createCaptureClient } from './capture.js';
import { createSoundtrackPool } from './soundtrackPool.js';
import { data } from './data.js';
import { getEffectiveLeagueSettings, getEffectiveWhatsAppSettings } from '#lib/shared/defaults.js';
import { isCompetitionEnded, errorMessage } from '#lib/shared/helpers.js';
import { pageMeta } from '#lib/shared/pageMeta.js';

/**
 * The orchestrator: turns application events into WhatsApp group messages, per each league's
 * `settings.whatsapp`. It is the only module that knows both the events and the sender; neither
 * knows about the other.
 *
 * Every handler is fire-and-forget from the emitter's point of view, and never throws: a
 * notification that cannot be sent is logged and dropped.
 */

/**
 * WhatsApp's formatting markers. Removed from free-text values (player names) so a name
 * cannot unbalance or inject formatting into the message around it.
 */
const FORMATTING = /[*_~`]/g;

/**
 * @param {string} value
 * @returns {string}
 */
export function plainText(value) {
    return value.replace(FORMATTING, '').replace(/\s+/g, ' ').trim();
}

/**
 * Team keys are stored lowercased ('blue crabs'); messages show them as the app does.
 * @param {string} team
 * @returns {string}
 */
export function displayTeamName(team) {
    return plainText(team).replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

/**
 * A link into a league's subdomain. Carries the access code, as the app's own share link does:
 * whoever is given the link is meant to be let straight in.
 * @param {string} appUrl - The configured base URL, e.g. https://leagr.co.za
 * @param {string} leagueId
 * @param {string} pathname
 * @param {{date: string, code?: string} & Record<string, string | undefined>} params - In
 *   URL order; undefined values are left out
 * @returns {string}
 */
export function leagueLink(appUrl, leagueId, pathname, params) {
    const url = new URL(appUrl);
    url.hostname = `${leagueId}.${url.hostname}`;
    url.pathname = pathname;
    url.search = '';
    for (const [name, value] of Object.entries(params)) {
        if (value) url.searchParams.set(name, value);
    }
    return url.toString();
}

/** The capture service crops to this; see #lib/client/capture.js */
const CAPTURE_CLIP = '[data-capture-clip]';
/** Tall enough that the whole teams grid (waiting list included) fits without scrolling. */
const TEAMS_SCREENSHOT_VIEWPORT = { width: 430, height: 1800 };
/** The teams image follows the video after a random gap in this range: reads as a person. */
const IMAGE_GAP_MS = { min: 60_000, max: 90_000 };

/**
 * Claim the session's one draw-media send. Written before capturing, so a failure loses one
 * send but a second draw can never send twice. Delete `notificationsSent.drawMedia` from the
 * day file to send again.
 * @param {string} leagueId
 * @param {string} date
 * @returns {Promise<boolean>}
 */
function claimDrawMediaMarker(leagueId, date) {
    return data.setIfAbsent(
        'notificationsSent.drawMedia',
        date,
        new Date().toISOString(),
        leagueId
    );
}

/** @typedef {import('./whatsapp.js').WhatsAppMessage} WhatsAppMessage */
/** @typedef {import('./whatsapp.js').WhatsAppLinkPreview} WhatsAppLinkPreview */

/** The share image: build/client in the runtime image, static/ under vite dev. */
const PREVIEW_IMAGE_PATHS = ['build/client/og-image.png', 'static/og-image.png'];

/** @type {Promise<Buffer | null> | null} */
let previewImage = null;

/**
 * Read once and kept; null (logged) if neither location has it.
 * @returns {Promise<Buffer | null>}
 */
function readPreviewImage() {
    previewImage ??= (async () => {
        for (const candidate of PREVIEW_IMAGE_PATHS) {
            try {
                return await readFile(path.resolve(candidate));
            } catch {
                // try the next location
            }
        }
        logger.warn('[notifications] No og-image.png found; link previews will have no image');
        return null;
    })();
    return previewImage;
}

/**
 * @typedef {object} NotificationOptions
 * @property {import('./events.js').EventBus} [bus]
 * @property {string | undefined} [appUrl] - Base URL for links; without it nothing is sent
 * @property {() => Pick<ReturnType<typeof getWhatsApp>, 'send'>} [getClient]
 * @property {(leagueId: string) => LeagueInfo | null} [loadLeagueInfo]
 * @property {() => Promise<Buffer | null>} [loadPreviewImage]
 * @property {() => Date} [now]
 * @property {ReturnType<typeof createCaptureClient>} [captureClient]
 * @property {(leagueId: string, date: string) => Promise<boolean>} [claimDrawMedia]
 * @property {(leagueId: string, tracks: string[]) => Promise<string | null>} [nextTrack] - The
 *   league's soundtrack rotation
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {() => number} [random] - [0, 1)
 */

/**
 * @param {NotificationOptions} [options]
 * @returns {{register: () => () => void}}
 */
export function createNotifications({
    bus = appEvents,
    appUrl = process.env.APP_URL,
    getClient = getWhatsApp,
    loadLeagueInfo = getLeagueInfo,
    loadPreviewImage = readPreviewImage,
    now = () => new Date(),
    captureClient = createCaptureClient(),
    claimDrawMedia = claimDrawMediaMarker,
    nextTrack = createSoundtrackPool().next,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random
} = {}) {
    /**
     * The league and its group, if this notification should go out at all.
     * @param {string} leagueId
     * @param {keyof WhatsAppNotificationToggles} toggle
     * @returns {{info: LeagueInfo, groupName: string} | null}
     */
    function target(leagueId, toggle) {
        const info = loadLeagueInfo(leagueId);
        if (!info) return null;
        const whatsapp = getEffectiveWhatsAppSettings(info.settings);
        if (!whatsapp.enabled || !whatsapp.groupName || !whatsapp.notifications[toggle]) {
            return null;
        }
        return { info, groupName: whatsapp.groupName };
    }

    /**
     * Text with a link to a league page, and a preview card built from the page's own
     * share metadata (never fetched: see the ADR's Link previews section).
     * @param {LeagueInfo} info
     * @param {string} date
     * @param {string} headline - Shown bold
     * @param {string[]} lines - Plain lines under the headline
     * @returns {Promise<{text: string, preview: WhatsAppLinkPreview}>}
     */
    async function linkMessage(info, date, headline, lines) {
        const url = leagueLink(/** @type {string} */ (appUrl), info.id, '/players', {
            date,
            code: info.accessCode
        });
        const meta = pageMeta({
            routeId: '/players',
            params: {},
            leagueName: info.name || info.id,
            date
        });
        const image = await loadPreviewImage();
        return {
            text: [`*${headline}*`, ...lines, url].join('\n'),
            preview: {
                url,
                title: meta.title,
                description: meta.description,
                ...(image ? { image } : {})
            }
        };
    }

    /**
     * @param {string} event
     * @param {string} leagueId
     * @param {string} groupName
     * @param {WhatsAppMessage} message
     * @returns {Promise<void>}
     */
    async function deliver(event, leagueId, groupName, message) {
        const result = await getClient().send(groupName, message);
        if (!result.ok) {
            logger.warn('[notifications] Message not sent', {
                leagueId,
                event,
                groupName,
                reason: result.reason
            });
        }
    }

    /**
     * Wrap a handler so a failure is logged, never thrown into the event bus.
     * @template {keyof AppEventMap} E
     * @param {E} event
     * @param {(payload: AppEventMap[E]) => Promise<void>} handler
     * @returns {(payload: AppEventMap[E]) => Promise<void>}
     */
    function guarded(event, handler) {
        return async (payload) => {
            if (!appUrl) return;
            try {
                await handler(payload);
            } catch (err) {
                logger.error('[notifications] Handler failed', {
                    event,
                    leagueId: payload.leagueId,
                    error: errorMessage(err)
                });
            }
        };
    }

    const onRegistrationOpened = guarded('registration.opened', async ({ leagueId, date }) => {
        const to = target(leagueId, 'registrationOpen');
        if (!to) return;
        const when = formatDay(date);
        const message = await linkMessage(to.info, date, `Registration is open for ${when}`, []);
        message.text = `📋 ${message.text}`;
        await deliver('registration.opened', leagueId, to.groupName, message);
    });

    const onPlayerRemoved = guarded('player.removed', async (payload) => {
        const { leagueId, date } = payload;
        // A waiting-list player leaving frees no place, so there is nothing to announce.
        if (!payload.wasAvailable) return;
        const to = target(leagueId, 'playerRemoved');
        if (!to) return;
        // An admin tidying up a finished session is not a dropout.
        if (isCompetitionEnded(date, getEffectiveLeagueSettings(to.info), now())) return;

        const player = plainText(payload.playerName);
        const when = formatDay(date);
        const next = payload.nextOnWaitingList ? plainText(payload.nextOnWaitingList) : null;

        const headline = payload.team
            ? `${player} has dropped out of ${displayTeamName(payload.team)} for ${when}`
            : `${player} has dropped out for ${when}`;
        const waiting = next ? `Next on the waiting list: ${next}` : 'Nobody on the waiting list.';
        const lines = payload.team
            ? [waiting]
            : [`${payload.availableCount} of ${payload.playerLimit} places taken. ${waiting}`];

        // Just the news: no link or preview, the group already knows where to sign up.
        const text = [`⚠️ *${headline}*`, ...lines].join('\n');
        await deliver('player.removed', leagueId, to.groupName, { text });
    });

    const onTeamsDrawn = guarded('teams.drawn', async ({ leagueId, date, logos }) => {
        const to = target(leagueId, 'drawReplay');
        if (!to) return;
        if (!captureClient.configured) {
            logger.warn('[notifications] CAPTURE_URL is not set; draw media not sent', {
                leagueId,
                date
            });
            return;
        }
        if (!(await claimDrawMedia(leagueId, date))) return;
        if (logos !== 'ready') {
            logger.info('[notifications] Capturing the draw with fallback logos', {
                leagueId,
                date,
                logos
            });
        }

        /** @param {'replay' | 'teams'} mode */
        const captureUrl = (mode) =>
            leagueLink(/** @type {string} */ (appUrl), to.info.id, '/teams', {
                date,
                capture: mode,
                code: to.info.accessCode
            });
        /**
         * @param {'video' | 'image'} kind
         * @param {import('./capture.js').CaptureResult} result
         */
        const logFailure = (kind, result) => {
            if (!result.ok) {
                logger.warn('[notifications] Draw capture failed', {
                    leagueId,
                    date,
                    kind,
                    reason: result.reason
                });
            }
        };

        // The league's rotation through the service's library; without one the service picks
        const library = await captureClient.tracks();
        const track = library?.length ? await nextTrack(leagueId, library) : null;

        // Back to back: the service runs one job at a time, and the image must exist before
        // the gap starts.
        const video = await captureClient.capture({
            url: captureUrl('replay'),
            kind: 'video',
            clipSelector: CAPTURE_CLIP,
            ...(track ? { track } : {})
        });
        logFailure('video', video);
        const image = await captureClient.capture({
            url: captureUrl('teams'),
            kind: 'image',
            clipSelector: CAPTURE_CLIP,
            viewport: TEAMS_SCREENSHOT_VIEWPORT
        });
        logFailure('image', image);

        const when = formatDay(date);
        if (video.ok) {
            await deliver('teams.drawn', leagueId, to.groupName, {
                video: video.data,
                caption: `🎲 *The draw for ${when} is done!*`
            });
        }
        if (!image.ok) return;
        // The gap runs even when the video failed, so the image never arrives early.
        await sleep(
            IMAGE_GAP_MS.min + Math.round(random() * (IMAGE_GAP_MS.max - IMAGE_GAP_MS.min))
        );
        await deliver('teams.drawn', leagueId, to.groupName, {
            image: image.data,
            caption: `⚽ *Teams for ${when}*`
        });
    });

    return {
        register() {
            if (!appUrl) {
                logger.warn('[notifications] APP_URL is not set; WhatsApp notifications are off');
            }
            const offs = [
                bus.on('registration.opened', onRegistrationOpened),
                bus.on('player.removed', onPlayerRemoved),
                bus.on('teams.drawn', onTeamsDrawn)
            ];
            return () => offs.forEach((off) => off());
        }
    };
}

/**
 * 'Saturday 5 December', built from the date's parts so the server's timezone can't shift it.
 * @param {string} date - YYYY-MM-DD
 * @returns {string}
 */
function formatDay(date) {
    const [year, month, day] = date.split('-').map(Number);
    return new Date(year, month - 1, day).toLocaleDateString('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long'
    });
}
