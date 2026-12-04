import { errorMessage } from '#lib/shared/helpers.js';

/**
 * Client for the leagr-capture service (`capture/` at the repo root): a headless browser in its
 * own container that records a page or screenshots an element. Generic: callers supply the
 * URL and selector. Configured by CAPTURE_URL (e.g. http://leagr-capture:3000); without it,
 * every capture reports `not-configured`.
 */

/**
 * @typedef {object} CaptureRequest
 * @property {string} url
 * @property {'video' | 'image'} kind
 * @property {string} [clipSelector]
 * @property {{width: number, height: number}} [viewport] - CSS pixels (service default: 430x932)
 * @property {number} [scale] - Device pixel ratio (service default: 2)
 * @property {number} [timeoutMs] - Per wait inside the service (default 120 s)
 * @property {boolean} [soundtrack]
 * @property {string} [track] - Soundtrack file from the library (see tracks()); random if absent
 */

/** @typedef {{ok: true, data: Buffer} | {ok: false, reason: string}} CaptureResult */

/**
 * The service waits up to timeoutMs for the page, then renders up to timeoutMs of video frame
 * by frame, which takes about 2.5x real time (and is capped at 4x). Allow for all of it.
 */
const DEFAULT_SERVICE_TIMEOUT_MS = 120_000;
const ENCODE_ALLOWANCE_MS = 60_000;

/**
 * @param {{baseUrl?: string, fetchFn?: typeof fetch}} [options]
 * @returns {{
 *   configured: boolean,
 *   capture: (request: CaptureRequest) => Promise<CaptureResult>,
 *   tracks: () => Promise<string[] | null>
 * }}
 */
export function createCaptureClient({ baseUrl = process.env.CAPTURE_URL, fetchFn = fetch } = {}) {
    return {
        configured: Boolean(baseUrl),
        async tracks() {
            if (!baseUrl) return null;
            try {
                const response = await fetchFn(new URL('/tracks', baseUrl).toString(), {
                    signal: AbortSignal.timeout(10_000)
                });
                if (!response.ok) return null;
                const body = await response.json();
                return Array.isArray(body?.tracks) ? body.tracks : null;
            } catch {
                return null;
            }
        },
        async capture(request) {
            if (!baseUrl) return { ok: false, reason: 'not-configured' };
            const timeoutMs =
                5 * (request.timeoutMs ?? DEFAULT_SERVICE_TIMEOUT_MS) + ENCODE_ALLOWANCE_MS;
            try {
                const response = await fetchFn(new URL('/capture', baseUrl).toString(), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(request),
                    signal: AbortSignal.timeout(timeoutMs)
                });
                if (!response.ok) {
                    const body = await response.json().catch(() => null);
                    return { ok: false, reason: `${response.status}: ${body?.error ?? 'failed'}` };
                }
                return { ok: true, data: Buffer.from(await response.arrayBuffer()) };
            } catch (err) {
                return { ok: false, reason: errorMessage(err) || 'capture failed' };
            }
        }
    };
}
