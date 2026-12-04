import { describe, it, expect, vi } from 'vitest';
import { createCaptureClient } from '#lib/server/capture.js';

const REQUEST = /** @type {const} */ ({
    url: 'https://pirates.leagr.co.za/teams?date=2026-12-05&capture=teams&code=X',
    kind: 'image',
    clipSelector: '[data-capture-clip]'
});

/** @param {Response | Error} response */
function client(response) {
    const fetchFn = vi.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
    });
    return {
        fetchFn,
        capture: createCaptureClient({ baseUrl: 'http://leagr-capture:3000', fetchFn })
    };
}

describe('createCaptureClient', () => {
    it('is unconfigured without a base URL', async () => {
        const capture = createCaptureClient({ baseUrl: undefined });
        expect(capture.configured).toBe(false);
        expect(await capture.capture(REQUEST)).toEqual({ ok: false, reason: 'not-configured' });
    });

    it('posts the request and returns the file', async () => {
        const { fetchFn, capture } = client(
            new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        );

        const result = await capture.capture(REQUEST);

        expect(result).toEqual({ ok: true, data: Buffer.from([1, 2, 3]) });
        const [url, init] = /** @type {any} */ (fetchFn.mock.calls[0]);
        expect(url).toBe('http://leagr-capture:3000/capture');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual(REQUEST);
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("reports the service's error", async () => {
        const { capture } = client(
            new Response(JSON.stringify({ error: 'Timed out waiting for the page to be ready' }), {
                status: 504
            })
        );
        expect(await capture.capture(REQUEST)).toEqual({
            ok: false,
            reason: '504: Timed out waiting for the page to be ready'
        });
    });

    it('lists the soundtrack library', async () => {
        const { fetchFn, capture } = client(
            new Response(JSON.stringify({ tracks: ['a.mp3', 'b.mp3'] }), { status: 200 })
        );
        expect(await capture.tracks()).toEqual(['a.mp3', 'b.mp3']);
        expect(/** @type {any} */ (fetchFn.mock.calls[0])[0]).toBe(
            'http://leagr-capture:3000/tracks'
        );
    });

    it('lists no tracks when the service is unreachable or unconfigured', async () => {
        expect(await client(new Error('down')).capture.tracks()).toBeNull();
        expect(await createCaptureClient({ baseUrl: undefined }).tracks()).toBeNull();
    });

    it('reports an unreachable service', async () => {
        const { capture } = client(new Error('fetch failed'));
        expect(await capture.capture(REQUEST)).toEqual({ ok: false, reason: 'fetch failed' });
    });
});
