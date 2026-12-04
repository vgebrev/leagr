import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { chooseTrack, encodeArgs, muxArgs } from './options.js';

/**
 * Runs one capture job. The page protocol (see the app's src/lib/client/capture.js):
 * `<html data-capture="ready" | "unavailable">` once loaded; for video, the page plays when
 * `capture:start` is dispatched on window and sets `data-capture="done"` when finished.
 *
 * Video is rendered frame by frame on a virtual clock, not recorded in real time. There is no
 * GPU in the container, so Chromium's software rendering cannot animate the page smoothly at
 * full speed (measured: ~29 fps with stalls at 2x under a 1.5-CPU limit). Instead the page's
 * time is frozen and stepped exactly one frame at a time:
 * - JavaScript time (timers, requestAnimationFrame, Date, performance.now) via Playwright's clock;
 * - CSS transitions and animations, and Svelte's transitions, which are all Web Animations,
 *   by pausing each one and setting its current time from the same clock.
 * Each step is then screenshotted. The video is smooth whatever the hardware; rendering it just
 * takes longer than real time (about 2.5x).
 */

const FPS = 30;
const FRAME_MS = 1000 / FPS;
/** Before playback starts and after it ends, so the clip doesn't begin or end abruptly. */
const HEAD_FRAMES = Math.round(700 / FRAME_MS);
const TAIL_FRAMES = Math.round(1500 / FRAME_MS);
/** Lets the last decoded images paint before a screenshot. */
const SETTLE_MS = 300;

export class CaptureError extends Error {
    /**
     * @param {number} status - HTTP status for the response
     * @param {string} message
     */
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/**
 * @param {import('./options.js').CaptureRequest} request
 * @param {{musicDir: string}} options
 * @returns {Promise<{contentType: string, data: Buffer, info: Record<string, unknown>}>}
 */
export async function runCapture(request, { musicDir }) {
    const { viewport, scale } = request;
    // Chromium's own scale factor (rather than Playwright's emulation) so the page renders at
    // device pixels; viewport: null below leaves the window size and scale to these flags.
    const browser = await chromium.launch({
        args: [
            `--force-device-scale-factor=${scale}`,
            `--window-size=${viewport.width},${viewport.height}`,
            '--disable-dev-shm-usage'
        ]
    });
    const workDir = await mkdtemp(path.join(tmpdir(), 'capture-'));
    try {
        const context = await browser.newContext({
            viewport: null,
            colorScheme: request.colorScheme
        });
        const page = await context.newPage();
        // Fake timers from the first script on; time still flows normally until record() pauses it
        if (request.kind === 'video') await page.clock.install();
        await page.goto(request.url, { waitUntil: 'domcontentloaded', timeout: request.timeoutMs });
        await waitForState(
            page,
            ['ready', 'unavailable'],
            request.timeoutMs,
            'the page to be ready'
        );
        if ((await captureState(page)) === 'unavailable') {
            throw new CaptureError(422, 'The page reports nothing to capture');
        }

        return request.kind === 'image'
            ? await screenshot(page, request)
            : await record(page, request, { workDir, musicDir });
    } finally {
        await browser.close().catch(() => {});
        await rm(workDir, { recursive: true, force: true });
    }
}

/**
 * @param {import('playwright-core').Page} page
 * @param {import('./options.js').CaptureRequest} request
 */
async function screenshot(page, request) {
    await page.waitForTimeout(SETTLE_MS);
    const target = request.clipSelector ? page.locator(request.clipSelector).first() : page;
    const data = await target.screenshot({
        type: 'png',
        animations: 'disabled',
        timeout: request.timeoutMs
    });
    return { contentType: 'image/png', data, info: { bytes: data.length } };
}

/**
 * @param {import('playwright-core').Page} page
 * @param {import('./options.js').CaptureRequest} request
 * @param {{workDir: string, musicDir: string}} paths
 */
async function record(page, request, { workDir, musicDir }) {
    const box = request.clipSelector
        ? await page.locator(request.clipSelector).first().boundingBox()
        : { x: 0, y: 0, ...request.viewport };
    if (!box) throw new CaptureError(422, `Nothing matches ${request.clipSelector}`);

    const frameDir = path.join(workDir, 'frames');
    await mkdir(frameDir);
    const frameCount = await renderFrames(page, request, box, frameDir);

    const video = path.join(workDir, 'video.mp4');
    await ffmpeg(encodeArgs({ fps: FPS, frames: path.join(frameDir, 'f%05d.jpg'), out: video }));

    const durationSec = frameCount / FPS;
    const trackName = request.soundtrack
        ? chooseTrack(await listMusic(musicDir), request.track, Math.random)
        : null;
    const track = trackName ? path.join(musicDir, trackName) : null;
    const out = path.join(workDir, 'out.mp4');
    await ffmpeg(muxArgs({ video, track, durationSec, out }));
    const data = await readFile(out);
    return {
        contentType: 'video/mp4',
        data,
        info: { bytes: data.length, durationSec, frames: frameCount, track: trackName, box }
    };
}

/**
 * Step the page's frozen clock one frame at a time, screenshotting the clip after each step.
 * Page time is capped at `timeoutMs` (the longest video), and wall time at four times that.
 * @param {import('playwright-core').Page} page
 * @param {import('./options.js').CaptureRequest} request
 * @param {{x: number, y: number, width: number, height: number}} box
 * @param {string} dir
 * @returns {Promise<number>} frames written
 */
async function renderFrames(page, request, box, dir) {
    const cdp = await page.context().newCDPSession(page);
    const startedAt = Date.now();
    const maxFrames = Math.ceil(request.timeoutMs / FRAME_MS);
    const pageNow = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(pageNow + 50);

    let frame = 0;
    let tail = -1;
    while (tail < TAIL_FRAMES) {
        if (frame === HEAD_FRAMES) {
            await page.evaluate(() => window.dispatchEvent(new Event('capture:start')));
        }
        await page.clock.runFor(FRAME_MS);
        const state = await page.evaluate(syncAnimations);

        const { data } = await cdp.send('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 90,
            optimizeForSpeed: true,
            clip: { ...box, scale: 1 }
        });
        const file = path.join(dir, `f${String(frame).padStart(5, '0')}.jpg`);
        await writeFile(file, Buffer.from(data, 'base64'));
        frame++;

        if (tail >= 0) tail++;
        else if (state === 'done') tail = 0;
        if (frame >= maxFrames || Date.now() - startedAt > 4 * request.timeoutMs) {
            throw new CaptureError(504, 'Timed out waiting for playback to finish');
        }
    }
    return frame;
}

/**
 * In the page: put every running animation on the fake clock. Each animation is paused the
 * first time it is seen, then set to its start offset plus the fake time elapsed since; one
 * that has run its course is finished, so its `finish` event fires (Svelte removes outro'd
 * elements on it). Returns the capture state.
 * @returns {string | undefined}
 */
function syncAnimations() {
    const now = performance.now();
    for (const animation of document.getAnimations()) {
        const tracked = /** @type {Animation & {__capture?: {seenAt: number, offset: number}}} */ (
            animation
        );
        if (!tracked.__capture) {
            tracked.__capture = { seenAt: now, offset: Number(animation.currentTime ?? 0) };
            animation.pause();
        }
        const time = tracked.__capture.offset + (now - tracked.__capture.seenAt);
        const end = Number(animation.effect?.getComputedTiming().endTime ?? Infinity);
        if (Number.isFinite(end) && time >= end) animation.finish();
        else animation.currentTime = time;
    }
    return document.documentElement.dataset.capture;
}

/**
 * @param {import('playwright-core').Page} page
 * @returns {Promise<string | undefined>}
 */
function captureState(page) {
    return page.evaluate(() => document.documentElement.dataset.capture);
}

/**
 * @param {import('playwright-core').Page} page
 * @param {string[]} states
 * @param {number} timeout
 * @param {string} what - For the timeout message
 */
async function waitForState(page, states, timeout, what) {
    try {
        await page.waitForFunction(
            (wanted) => wanted.includes(document.documentElement.dataset.capture ?? ''),
            states,
            { timeout, polling: 100 }
        );
    } catch {
        throw new CaptureError(504, `Timed out waiting for ${what}`);
    }
}

/**
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function listMusic(dir) {
    try {
        return await readdir(dir);
    } catch {
        return [];
    }
}

/**
 * @param {string[]} args
 * @returns {Promise<void>}
 */
function ffmpeg(args) {
    let stderr = '';
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-2000)));
    return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) =>
            code === 0
                ? resolve()
                : reject(new CaptureError(500, `ffmpeg failed (${code}): ${stderr.trim()}`))
        );
    });
}
