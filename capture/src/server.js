import { createServer } from 'node:http';
import { CaptureError, listMusic, runCapture } from './capture.js';
import { listTracks, parseCaptureRequest, redactUrl } from './options.js';

/**
 * leagr-capture: a headless browser that records a page or screenshots an element, for
 * whoever is allowed to ask. It knows nothing about Leagr beyond the page protocol in
 * capture.js. Reached only over the internal Docker network; it publishes no port.
 *
 *   POST /capture  {url, kind, clipSelector?, viewport?, scale?, colorScheme?, timeoutMs?, soundtrack?}
 *                  → 200 video/mp4 | image/png, or {error} with 400/403/422/503/504/500
 *   GET  /tracks   → {tracks}: the soundtrack library, for callers that rotate through it
 *   GET  /health   → {ok, busy, queued}
 *
 * Jobs run one at a time: a browser plus ffmpeg is the memory budget.
 *
 * Environment:
 *   CAPTURE_ALLOWED_HOSTS  comma-separated hosts whose pages (and subdomains) may be opened
 *   MUSIC_DIR              soundtrack library (default /music)
 *   PORT                   default 3000
 */

const PORT = Number(process.env.PORT) || 3000;
const MUSIC_DIR = process.env.MUSIC_DIR || '/music';
const ALLOWED_HOSTS = (process.env.CAPTURE_ALLOWED_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_QUEUED = 4;

/**
 * One JSON line per event on stdout, for `docker logs`.
 * @param {string} message
 * @param {Record<string, unknown>} [fields]
 */
const log = (message, fields = {}) =>
    process.stdout.write(
        `${JSON.stringify({ time: new Date().toISOString(), message, ...fields })}\n`
    );

let queue = Promise.resolve();
let queued = 0;
let busy = false;

/**
 * Run jobs strictly one after another.
 * @template T
 * @param {() => Promise<T>} job
 * @returns {Promise<T>}
 */
function enqueue(job) {
    queued++;
    const run = queue.then(async () => {
        queued--;
        busy = true;
        try {
            return await job();
        } finally {
            busy = false;
        }
    });
    queue = run.then(
        () => {},
        () => {}
    );
    return run;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
async function readJson(req) {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) throw new CaptureError(413, 'Body too large');
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new CaptureError(400, 'Body is not valid JSON');
    }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
        return sendJson(res, 200, { ok: true, busy, queued });
    }
    if (req.method === 'GET' && req.url === '/tracks') {
        return sendJson(res, 200, { tracks: listTracks(await listMusic(MUSIC_DIR)) });
    }
    if (req.method !== 'POST' || req.url !== '/capture') {
        return sendJson(res, 404, { error: 'Not found' });
    }

    try {
        const parsed = parseCaptureRequest(await readJson(req), ALLOWED_HOSTS);
        if (!parsed.ok) return sendJson(res, parsed.status, { error: parsed.error });
        const request = parsed.value;

        if (queued >= MAX_QUEUED) return sendJson(res, 503, { error: 'Too many queued captures' });

        const started = Date.now();
        const result = await enqueue(() => runCapture(request, { musicDir: MUSIC_DIR }));
        log('Captured', {
            kind: request.kind,
            url: redactUrl(request.url),
            ms: Date.now() - started,
            ...result.info
        });
        res.writeHead(200, {
            'Content-Type': result.contentType,
            'Content-Length': result.data.length
        });
        res.end(result.data);
    } catch (err) {
        const status = err instanceof CaptureError ? err.status : 500;
        const message = err instanceof Error ? err.message : String(err);
        log('Capture failed', { status, error: message });
        if (!res.headersSent) sendJson(res, status, { error: message });
    }
});

server.listen(PORT, () => {
    log('leagr-capture listening', {
        port: PORT,
        allowedHosts: ALLOWED_HOSTS,
        musicDir: MUSIC_DIR
    });
    if (ALLOWED_HOSTS.length === 0)
        log('CAPTURE_ALLOWED_HOSTS is empty: every capture will be refused');
});

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
