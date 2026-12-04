/**
 * Pure helpers for the capture service: request validation and the ffmpeg command lines.
 * No I/O and no Playwright here, so the app's test suite can cover them directly.
 */

/** @typedef {{width: number, height: number}} Viewport */

/**
 * @typedef {object} CaptureRequest
 * @property {string} url
 * @property {'video' | 'image'} kind
 * @property {string | null} clipSelector - Crop to this element; null for the whole viewport
 * @property {Viewport} viewport - CSS pixels
 * @property {number} scale - Device pixel ratio
 * @property {'dark' | 'light'} colorScheme
 * @property {number} timeoutMs - Per wait (page ready, playback done)
 * @property {boolean} soundtrack - Videos only: add a track from the music library
 * @property {string | null} track - The library file to use (the caller's rotation); random if
 *   null or missing from the library
 */

export const DEFAULTS = Object.freeze({
    viewport: Object.freeze({ width: 430, height: 932 }),
    scale: 2,
    colorScheme: /** @type {const} */ ('dark'),
    timeoutMs: 120_000
});

const LIMITS = {
    minSide: 200,
    maxWidth: 1600,
    maxHeight: 4000,
    maxScale: 3,
    maxTimeoutMs: 600_000
};
const MAX_SELECTOR_LENGTH = 200;
/** A bare file name: no directories, so a request can't reach outside the library. */
const TRACK_NAME = /^[\w][\w .()-]{0,195}\.mp3$/i;

/**
 * Whether a hostname is one of the allowed hosts or a subdomain of one. The service opens
 * whatever URL it is given, so this is what keeps it from being an open fetch proxy.
 * @param {string} hostname
 * @param {string[]} allowedHosts
 * @returns {boolean}
 */
export function isAllowedHost(hostname, allowedHosts) {
    const host = hostname.toLowerCase();
    return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * @param {unknown} body - Parsed JSON request body
 * @param {string[]} allowedHosts
 * @returns {{ok: true, value: CaptureRequest} | {ok: false, status: number, error: string}}
 */
export function parseCaptureRequest(body, allowedHosts) {
    /** @param {string} error */
    const bad = (error) => /** @type {const} */ ({ ok: false, status: 400, error });

    if (!body || typeof body !== 'object' || Array.isArray(body))
        return bad('Body must be a JSON object');
    const raw = /** @type {Record<string, unknown>} */ (body);

    if (typeof raw.url !== 'string') return bad('url is required');
    /** @type {URL} */
    let url;
    try {
        url = new URL(raw.url);
    } catch {
        return bad('url is not a valid URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return bad('url must be http(s)');
    if (!isAllowedHost(url.hostname, allowedHosts)) {
        return { ok: false, status: 403, error: `Host ${url.hostname} is not allowed` };
    }

    if (raw.kind !== 'video' && raw.kind !== 'image') return bad("kind must be 'video' or 'image'");

    const clipSelector = raw.clipSelector ?? null;
    if (
        clipSelector !== null &&
        (typeof clipSelector !== 'string' || clipSelector.length > MAX_SELECTOR_LENGTH)
    ) {
        return bad('clipSelector must be a CSS selector string');
    }

    const viewport = raw.viewport ?? DEFAULTS.viewport;
    if (!isViewport(viewport)) {
        return bad(
            `viewport must be {width, height} between ${LIMITS.minSide} and ${LIMITS.maxWidth}x${LIMITS.maxHeight}`
        );
    }

    const scale = raw.scale ?? DEFAULTS.scale;
    if (typeof scale !== 'number' || !(scale >= 1 && scale <= LIMITS.maxScale)) {
        return bad(`scale must be between 1 and ${LIMITS.maxScale}`);
    }

    const colorScheme = raw.colorScheme ?? DEFAULTS.colorScheme;
    if (colorScheme !== 'dark' && colorScheme !== 'light')
        return bad("colorScheme must be 'dark' or 'light'");

    const timeoutMs = raw.timeoutMs ?? DEFAULTS.timeoutMs;
    if (typeof timeoutMs !== 'number' || !(timeoutMs > 0 && timeoutMs <= LIMITS.maxTimeoutMs)) {
        return bad(`timeoutMs must be between 1 and ${LIMITS.maxTimeoutMs}`);
    }

    const soundtrack = raw.soundtrack ?? true;
    if (typeof soundtrack !== 'boolean') return bad('soundtrack must be true or false');

    const track = raw.track ?? null;
    if (track !== null && (typeof track !== 'string' || !TRACK_NAME.test(track))) {
        return bad('track must be an MP3 file name from the library');
    }

    return {
        ok: true,
        value: {
            url: raw.url,
            kind: raw.kind,
            clipSelector,
            viewport: { width: viewport.width, height: viewport.height },
            scale,
            colorScheme,
            timeoutMs,
            soundtrack,
            track
        }
    };
}

/**
 * @param {unknown} value
 * @returns {value is Viewport}
 */
function isViewport(value) {
    if (!value || typeof value !== 'object') return false;
    const { width, height } = /** @type {Record<string, unknown>} */ (value);
    return (
        Number.isInteger(width) &&
        Number.isInteger(height) &&
        /** @type {number} */ (width) >= LIMITS.minSide &&
        /** @type {number} */ (width) <= LIMITS.maxWidth &&
        /** @type {number} */ (height) >= LIMITS.minSide &&
        /** @type {number} */ (height) <= LIMITS.maxHeight
    );
}

/**
 * Pass 1: the numbered frames (one per 1/fps of page time) → H.264. Each frame is already
 * cropped to the clip; H.264 with 4:2:0 chroma needs even dimensions, so trim a stray pixel.
 * @param {{fps: number, frames: string, out: string}} options - frames: an ffmpeg image pattern
 * @returns {string[]}
 */
export function encodeArgs({ fps, frames, out }) {
    return [
        ...['-v', 'error', '-y', '-framerate', String(fps), '-i', frames],
        ...['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,format=yuv420p'],
        ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'],
        out
    ];
}

const FADE_IN_SEC = 0.5;
const FADE_OUT_SEC = 2;

/**
 * Pass 2: add the soundtrack (faded in and out, cut to the video's length) and move the
 * index to the front so the file starts playing before it has fully downloaded. Without a
 * track it only does the latter.
 * @param {{video: string, track: string | null, durationSec: number, out: string}} options
 * @returns {string[]}
 */
export function muxArgs({ video, track, durationSec, out }) {
    if (!track)
        return ['-v', 'error', '-y', '-i', video, '-c', 'copy', '-movflags', '+faststart', out];
    const fadeOutStart = Math.max(0, Math.round((durationSec - FADE_OUT_SEC) * 10) / 10);
    return [
        ...['-v', 'error', '-y', '-i', video, '-i', track],
        ...['-map', '0:v', '-map', '1:a', '-c:v', 'copy'],
        ...['-af', `afade=t=in:d=${FADE_IN_SEC},afade=t=out:st=${fadeOutStart}:d=${FADE_OUT_SEC}`],
        ...['-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', out]
    ];
}

/**
 * @param {string[]} files - Names in the music directory
 * @param {() => number} random - [0, 1)
 * @returns {string | null}
 */
export function pickTrack(files, random) {
    const tracks = files.filter((name) => name.toLowerCase().endsWith('.mp3')).sort();
    if (tracks.length === 0) return null;
    return tracks[Math.floor(random() * tracks.length)];
}

/**
 * The requested track if the library has it, otherwise a random one.
 * @param {string[]} files - Names in the music directory
 * @param {string | null} requested
 * @param {() => number} random
 * @returns {string | null}
 */
export function chooseTrack(files, requested, random) {
    if (requested && files.includes(requested)) return requested;
    return pickTrack(files, random);
}

/**
 * The music library's tracks, for callers that keep their own rotation.
 * @param {string[]} files
 * @returns {string[]}
 */
export function listTracks(files) {
    return files.filter((name) => TRACK_NAME.test(name)).sort();
}

/**
 * The URL for logs: the access code in `?code=` is a credential.
 * @param {string} url
 * @returns {string}
 */
export function redactUrl(url) {
    return url.replace(/([?&]code=)[^&]*/gi, '$1***');
}
