import { describe, it, expect } from 'vitest';
import {
    parseCaptureRequest,
    isAllowedHost,
    encodeArgs,
    muxArgs,
    pickTrack,
    chooseTrack,
    redactUrl,
    DEFAULTS
} from '../../capture/src/options.js';

const ALLOWED = ['leagr.co.za'];
const URL_OK =
    'https://pirates.leagr.co.za/teams?date=2026-12-05&capture=replay&code=AB12-CD34-EF56';

describe('isAllowedHost', () => {
    it.each([
        ['pirates.leagr.co.za', true],
        ['leagr.co.za', true],
        ['evil-leagr.co.za', false],
        ['leagr.co.za.evil.com', false],
        ['localhost', false]
    ])('%s → %s', (host, allowed) => {
        expect(isAllowedHost(host, ALLOWED)).toBe(allowed);
    });

    it('allows nothing when no hosts are configured', () => {
        expect(isAllowedHost('pirates.leagr.co.za', [])).toBe(false);
    });
});

describe('parseCaptureRequest', () => {
    it('fills the defaults: phone viewport, 2x, dark, soundtrack on', () => {
        const result = parseCaptureRequest(
            { url: URL_OK, kind: 'video', clipSelector: '[data-capture-clip]' },
            ALLOWED
        );
        expect(result).toEqual({
            ok: true,
            value: {
                url: URL_OK,
                kind: 'video',
                clipSelector: '[data-capture-clip]',
                viewport: DEFAULTS.viewport,
                scale: 2,
                colorScheme: 'dark',
                timeoutMs: DEFAULTS.timeoutMs,
                soundtrack: true,
                track: null
            }
        });
    });

    it('accepts explicit options', () => {
        const result = parseCaptureRequest(
            {
                url: URL_OK,
                kind: 'image',
                viewport: { width: 430, height: 1800 },
                scale: 3,
                colorScheme: 'light',
                timeoutMs: 30000,
                soundtrack: false
            },
            ALLOWED
        );
        expect(result.ok && result.value).toMatchObject({
            kind: 'image',
            clipSelector: null,
            viewport: { width: 430, height: 1800 },
            scale: 3,
            colorScheme: 'light',
            timeoutMs: 30000,
            soundtrack: false
        });
    });

    it('refuses a host outside the allowlist with 403', () => {
        expect(
            parseCaptureRequest({ url: 'http://169.254.169.254/latest', kind: 'image' }, ALLOWED)
        ).toEqual({ ok: false, status: 403, error: expect.stringContaining('not allowed') });
    });

    it.each([
        ['no body', null],
        ['no url', { kind: 'image' }],
        ['a bad url', { url: 'not a url', kind: 'image' }],
        ['a non-http url', { url: 'file:///etc/passwd', kind: 'image' }],
        ['a bad kind', { url: URL_OK, kind: 'gif' }],
        ['a tiny viewport', { url: URL_OK, kind: 'image', viewport: { width: 10, height: 10 } }],
        ['a huge viewport', { url: URL_OK, kind: 'image', viewport: { width: 430, height: 9000 } }],
        ['a bad scale', { url: URL_OK, kind: 'image', scale: 5 }],
        ['a bad colour scheme', { url: URL_OK, kind: 'image', colorScheme: 'sepia' }],
        ['a long timeout', { url: URL_OK, kind: 'image', timeoutMs: 3_600_000 }],
        ['a non-string selector', { url: URL_OK, kind: 'image', clipSelector: 5 }],
        ['an over-long selector', { url: URL_OK, kind: 'image', clipSelector: 'x'.repeat(300) }],
        ['a track with a path', { url: URL_OK, kind: 'video', track: '../etc/x.mp3' }],
        ['a track that is not an MP3', { url: URL_OK, kind: 'video', track: 'notes.txt' }],
        ['a non-string track', { url: URL_OK, kind: 'video', track: 3 }]
    ])('rejects %s with 400', (_label, body) => {
        expect(parseCaptureRequest(body, ALLOWED)).toMatchObject({ ok: false, status: 400 });
    });
});

describe('parseCaptureRequest: track', () => {
    it('accepts a plain MP3 file name', () => {
        const result = parseCaptureRequest(
            { url: URL_OK, kind: 'video', track: 'mixkit-a-game-777.mp3' },
            ALLOWED
        );
        expect(result.ok && result.value.track).toBe('mixkit-a-game-777.mp3');
    });
});

describe('chooseTrack', () => {
    const library = ['a.mp3', 'b.mp3', 'LICENSES.md'];

    it('uses the requested track when the library has it', () => {
        expect(chooseTrack(library, 'b.mp3', () => 0)).toBe('b.mp3');
    });

    it('falls back to a random track when the requested one is missing', () => {
        expect(chooseTrack(library, 'gone.mp3', () => 0)).toBe('a.mp3');
    });

    it('picks at random when none is requested', () => {
        expect(chooseTrack(library, null, () => 0.99)).toBe('b.mp3');
    });
});

describe('encodeArgs', () => {
    it('encodes the numbered frames at a constant rate, trimmed to even dimensions for H.264', () => {
        const args = encodeArgs({ fps: 30, frames: '/t/f%05d.jpg', out: '/t/v.mp4' });
        expect(args.join(' ')).toBe(
            '-v error -y -framerate 30 -i /t/f%05d.jpg ' +
                '-vf crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0,format=yuv420p ' +
                '-c:v libx264 -preset veryfast -crf 20 /t/v.mp4'
        );
    });
});

describe('muxArgs', () => {
    it('adds the track with fades, cut to the video, streamable', () => {
        const args = muxArgs({
            video: '/t/v.mp4',
            track: '/music/a.mp3',
            durationSec: 40,
            out: '/t/o.mp4'
        });
        expect(args.join(' ')).toBe(
            '-v error -y -i /t/v.mp4 -i /music/a.mp3 -map 0:v -map 1:a -c:v copy ' +
                '-af afade=t=in:d=0.5,afade=t=out:st=38:d=2 -c:a aac -b:a 160k -shortest ' +
                '-movflags +faststart /t/o.mp4'
        );
    });

    it('only makes the file streamable when there is no track', () => {
        expect(
            muxArgs({ video: '/t/v.mp4', track: null, durationSec: 40, out: '/t/o.mp4' }).join(' ')
        ).toBe('-v error -y -i /t/v.mp4 -c copy -movflags +faststart /t/o.mp4');
    });

    it('never starts the fade-out before zero on a very short clip', () => {
        expect(muxArgs({ video: 'v', track: 't', durationSec: 1, out: 'o' }).join(' ')).toContain(
            'afade=t=out:st=0:d=2'
        );
    });
});

describe('pickTrack', () => {
    it('picks an MP3 using the random source', () => {
        expect(pickTrack(['b.mp3', 'LICENSES.md', 'a.MP3', 'c.wav'], () => 0.99)).toBe('b.mp3');
        expect(pickTrack(['b.mp3', 'a.MP3'], () => 0)).toBe('a.MP3');
    });

    it('is null when there are none', () => {
        expect(pickTrack(['LICENSES.md'], Math.random)).toBeNull();
    });
});

describe('redactUrl', () => {
    it('hides the access code for logging', () => {
        expect(redactUrl(URL_OK)).toBe(
            'https://pirates.leagr.co.za/teams?date=2026-12-05&capture=replay&code=***'
        );
    });
});
