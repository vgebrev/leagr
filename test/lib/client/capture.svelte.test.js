import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    getCaptureMode,
    setCaptureState,
    finishCaptureAfter,
    FINAL_TEAMS_HOLD_MS,
    teamLogoUrls,
    preloadImages,
    CAPTURE_START_EVENT
} from '#lib/client/capture.js';

describe('client capture helpers', () => {
    afterEach(() => {
        delete document.documentElement.dataset.capture;
        vi.unstubAllGlobals();
    });

    it.each([
        ['?capture=replay', 'replay'],
        ['?capture=teams', 'teams'],
        ['?capture=other', null],
        ['', null]
    ])('reads the mode from %j', (search, mode) => {
        expect(getCaptureMode(new URL(`https://p.leagr.co.za/teams${search}`))).toBe(mode);
    });

    it('publishes the state on <html> for the capture service', () => {
        setCaptureState('ready');
        expect(document.documentElement.dataset.capture).toBe('ready');
    });

    it('holds the final teams on screen for 8 s before reporting done', () => {
        vi.useFakeTimers();
        try {
            expect(FINAL_TEAMS_HOLD_MS).toBe(8000);
            finishCaptureAfter(FINAL_TEAMS_HOLD_MS);
            vi.advanceTimersByTime(7999);
            expect(document.documentElement.dataset.capture).toBeUndefined();
            vi.advanceTimersByTime(1);
            expect(document.documentElement.dataset.capture).toBe('done');
        } finally {
            vi.useRealTimers();
        }
    });

    it('names a start event', () => {
        expect(CAPTURE_START_EVENT).toBe('capture:start');
    });

    // Must match the URLs DrawReplay (256) and TeamTable (512) render, or the preload is wasted.
    it('lists every logo URL the replay and team tables use', () => {
        expect(teamLogoUrls(['blue crabs', 'white sparks'], '2026-12-05')).toEqual([
            '/api/teams/logos/blue%20crabs?date=2026-12-05&size=256',
            '/api/teams/logos/blue%20crabs?date=2026-12-05&size=512',
            '/api/teams/logos/white%20sparks?date=2026-12-05&size=256',
            '/api/teams/logos/white%20sparks?date=2026-12-05&size=512'
        ]);
    });

    describe('preloadImages', () => {
        /** @param {(src: string) => Promise<void>} decode */
        function stubImage(decode) {
            /** @type {string[]} */
            const loaded = [];
            vi.stubGlobal(
                'Image',
                class {
                    src = '';
                    decode() {
                        loaded.push(this.src);
                        return decode(this.src);
                    }
                }
            );
            return loaded;
        }

        it('decodes every image', async () => {
            const loaded = stubImage(async () => {});
            await preloadImages(['/a', '/b']);
            expect(loaded).toEqual(['/a', '/b']);
        });

        it('settles even when an image fails', async () => {
            stubImage(async (src) => {
                if (src === '/bad') throw new Error('404');
            });
            await expect(preloadImages(['/bad', '/ok'])).resolves.toBeUndefined();
        });

        it('gives up waiting after the timeout', async () => {
            vi.useFakeTimers();
            stubImage(() => new Promise(() => {}));
            const done = preloadImages(['/slow'], 1000);
            await vi.advanceTimersByTimeAsync(1000);
            await expect(done).resolves.toBeUndefined();
            vi.useRealTimers();
        });
    });
});
