import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { createWhatsAppClient, DISCONNECT } = await import('#lib/server/whatsapp.js');
const { logger } = await import('#lib/server/logger.js');

/**
 * A stand-in for the Baileys-backed connection: records sends, and lets tests drive
 * connection.update events.
 */
function fakeConnection({ groups = [{ id: 'g1@g.us', subject: 'Saturday 5s' }] } = {}) {
    /** @type {Array<(u: any) => void>} */
    const handlers = [];
    const conn = {
        groups,
        sent: /** @type {Array<{jid: string, content: any}>} */ ([]),
        ended: false,
        userId: '27820000000:5@s.whatsapp.net',
        onUpdate: (/** @type {(u: any) => void} */ h) => handlers.push(h),
        emit: (/** @type {any} */ u) => handlers.forEach((h) => h(u)),
        sendMessage: vi.fn(async (/** @type {string} */ jid, /** @type {any} */ content) => {
            conn.sent.push({ jid, content });
            return { key: { id: `m${conn.sent.length}` }, message: { conversation: 'x' } };
        }),
        fetchGroups: vi.fn(async () => conn.groups),
        linkThumbnail: vi.fn(async () => ({ jpegThumbnail: Buffer.from('jpg') })),
        end: vi.fn(() => {
            conn.ended = true;
        })
    };
    return conn;
}

/** @param {number} code */
const closed = (code) => ({ connection: 'close', statusCode: code });

/**
 * A client whose connection factory hands out fresh fakes, recorded in order.
 * @param {Record<string, any>} [options]
 */
function setup(options = {}) {
    /** @type {ReturnType<typeof fakeConnection>[]} */
    const connections = [];
    const client = createWhatsAppClient({
        authPath: '/tmp/unused',
        sendGapMs: 0,
        connect: async () => {
            const conn = fakeConnection(options.fake);
            connections.push(conn);
            return conn;
        },
        ...options.client
    });
    const latest = () => connections[connections.length - 1];
    return { client, connections, latest };
}

/** Start the client and bring its first connection up. */
async function connected(options = {}) {
    const s = setup(options);
    await s.client.start();
    s.latest().emit({ connection: 'open' });
    await vi.waitFor(() => expect(s.client.getStatus().status).toBe('connected'));
    return s;
}

describe('whatsapp adapter', () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.useRealTimers());

    describe('status', () => {
        it('is connecting after start, connected once open', async () => {
            const { client, latest } = setup();
            await client.start();
            expect(client.getStatus().status).toBe('connecting');
            latest().emit({ connection: 'open' });
            await vi.waitFor(() =>
                expect(client.getStatus()).toEqual({
                    status: 'connected',
                    account: '27820000000'
                })
            );
            client.stop();
        });

        // The server never shows a QR: an unpaired session is reported, not left looping.
        it('reports unpaired and stops when WhatsApp asks for a QR', async () => {
            const { client, latest, connections } = setup();
            await client.start();
            latest().emit({ qr: 'qr-data' });

            expect(client.getStatus().status).toBe('unpaired');
            expect(latest().ended).toBe(true);
            latest().emit(closed(DISCONNECT.connectionClosed));
            await new Promise((r) => setTimeout(r, 20));
            expect(connections).toHaveLength(1);
            expect(logger.error).toHaveBeenCalled();
        });

        it('hands the QR to onQr when pairing, and keeps the connection', async () => {
            const onQr = vi.fn();
            const { client, latest } = setup({ client: { onQr } });
            await client.start();
            latest().emit({ qr: 'qr-data' });

            expect(onQr).toHaveBeenCalledWith('qr-data');
            expect(latest().ended).toBe(false);
            client.stop();
        });

        it('stops for good when logged out (401)', async () => {
            const { client, latest, connections } = await connected();
            latest().emit(closed(DISCONNECT.loggedOut));

            expect(client.getStatus().status).toBe('logged-out');
            await new Promise((r) => setTimeout(r, 20));
            expect(connections).toHaveLength(1);
            expect(logger.error).toHaveBeenCalled();
        });

        // Two processes on one session (dev and prod) would otherwise evict each other forever.
        it('stops for good when another client replaces the session (440)', async () => {
            const { client, latest, connections } = await connected();
            latest().emit(closed(DISCONNECT.connectionReplaced));

            expect(client.getStatus().status).toBe('replaced');
            await new Promise((r) => setTimeout(r, 20));
            expect(connections).toHaveLength(1);
        });

        it('reconnects straight away on restart-required (515), as after pairing', async () => {
            const { client, latest, connections } = await connected();
            latest().emit(closed(DISCONNECT.restartRequired));

            await vi.waitFor(() => expect(connections).toHaveLength(2));
            latest().emit({ connection: 'open' });
            await vi.waitFor(() => expect(client.getStatus().status).toBe('connected'));
            client.stop();
        });

        it('reconnects with growing backoff on other drops, resetting once connected', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const { client, latest, connections } = setup({
                client: { backoff: { initialMs: 1000, maxMs: 4000 } }
            });
            await client.start();

            latest().emit(closed(DISCONNECT.connectionLost));
            expect(client.getStatus().status).toBe('connecting');
            await vi.advanceTimersByTimeAsync(999);
            expect(connections).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(connections).toHaveLength(2);

            latest().emit(closed(DISCONNECT.connectionLost));
            await vi.advanceTimersByTimeAsync(1999);
            expect(connections).toHaveLength(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(connections).toHaveLength(3);

            latest().emit({ connection: 'open' });
            await vi.advanceTimersByTimeAsync(0);
            latest().emit(closed(DISCONNECT.connectionLost));
            await vi.advanceTimersByTimeAsync(1000);
            expect(connections).toHaveLength(4);
            client.stop();
        });

        it('retries with backoff when connecting itself throws', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            let attempts = 0;
            const client = createWhatsAppClient({
                authPath: '/tmp/unused',
                backoff: { initialMs: 1000, maxMs: 4000 },
                connect: async () => {
                    attempts++;
                    throw new Error('network down');
                }
            });
            await client.start();
            expect(attempts).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(attempts).toBe(2);
            client.stop();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(attempts).toBe(2);
        });

        it('stop() ends the connection and prevents reconnects', async () => {
            const { client, latest, connections } = await connected();
            client.stop();
            expect(latest().ended).toBe(true);
            latest().emit(closed(DISCONNECT.connectionLost));
            await new Promise((r) => setTimeout(r, 20));
            expect(connections).toHaveLength(1);
        });
    });

    describe('send', () => {
        it('is refused while not connected', async () => {
            const { client } = setup();
            await client.start();
            await expect(client.send('Saturday 5s', { text: 'hi' })).resolves.toEqual({
                ok: false,
                reason: 'not-connected'
            });
        });

        it('sends text to the group resolved by name, never letting Baileys fetch a preview', async () => {
            const { client, latest } = await connected();

            await expect(client.send('Saturday 5s', { text: 'hello' })).resolves.toEqual({
                ok: true
            });
            expect(latest().sent).toEqual([
                { jid: 'g1@g.us', content: { text: 'hello', linkPreview: null } }
            ]);
            client.stop();
        });

        it('builds the link preview from what the caller supplies', async () => {
            const { client, latest } = await connected();
            const url = 'https://pirates.leagr.co.za/players?date=2026-12-05&code=X';

            await client.send('Saturday 5s', {
                text: `Open!\n${url}`,
                preview: { url, title: 'T', description: 'D', image: Buffer.from('png') }
            });

            expect(latest().linkThumbnail).toHaveBeenCalledWith(Buffer.from('png'));
            expect(latest().sent[0].content).toEqual({
                text: `Open!\n${url}`,
                linkPreview: {
                    'canonical-url': url,
                    'matched-text': url,
                    title: 'T',
                    description: 'D',
                    jpegThumbnail: Buffer.from('jpg')
                }
            });
            client.stop();
        });

        it('still sends the preview, without an image, when the thumbnail fails', async () => {
            const { client, latest } = await connected();
            latest().linkThumbnail.mockRejectedValueOnce(new Error('upload failed'));
            const url = 'https://x.leagr.co.za/';

            await expect(
                client.send('Saturday 5s', {
                    text: url,
                    preview: { url, title: 'T', description: 'D', image: Buffer.from('png') }
                })
            ).resolves.toEqual({ ok: true });
            expect(latest().sent[0].content.linkPreview).toEqual({
                'canonical-url': url,
                'matched-text': url,
                title: 'T',
                description: 'D'
            });
            client.stop();
        });

        it('maps image and video messages', async () => {
            const { client, latest } = await connected();
            const png = Buffer.from('png');
            const mp4 = Buffer.from('mp4');

            await client.send('Saturday 5s', { image: png, caption: 'Teams' });
            await client.send('Saturday 5s', { video: mp4, caption: 'Draw' });

            expect(latest().sent.map((s) => s.content)).toEqual([
                { image: png, caption: 'Teams' },
                { video: mp4, caption: 'Draw', mimetype: 'video/mp4' }
            ]);
            client.stop();
        });

        it('reports an unknown group, after re-reading groups once', async () => {
            const { client, latest } = await connected();
            const before = latest().fetchGroups.mock.calls.length;

            await expect(client.send('Nope', { text: 'x' })).resolves.toEqual({
                ok: false,
                reason: 'group-not-found'
            });
            expect(latest().fetchGroups.mock.calls.length).toBe(before + 1);
            client.stop();
        });

        it('finds a group the number was added to after connecting', async () => {
            const { client, latest } = await connected();
            latest().groups = [...latest().groups, { id: 'g2@g.us', subject: 'Sunday League' }];

            await expect(client.send('Sunday League', { text: 'x' })).resolves.toEqual({
                ok: true
            });
            expect(latest().sent[0].jid).toBe('g2@g.us');
            client.stop();
        });

        it('refuses an ambiguous group name', async () => {
            const { client } = await connected({
                fake: {
                    groups: [
                        { id: 'a@g.us', subject: 'Footy' },
                        { id: 'b@g.us', subject: 'Footy' }
                    ]
                }
            });
            await expect(client.send('Footy', { text: 'x' })).resolves.toEqual({
                ok: false,
                reason: 'group-ambiguous'
            });
            client.stop();
        });

        it('reports a failed send without throwing', async () => {
            const { client, latest } = await connected();
            latest().sendMessage.mockRejectedValueOnce(new Error('boom'));

            await expect(client.send('Saturday 5s', { text: 'x' })).resolves.toEqual({
                ok: false,
                reason: 'send-failed'
            });
            client.stop();
        });

        it('redirects every send to the dev destination, with a warning', async () => {
            const { client, latest } = await connected({
                client: { devDestination: '+27 82 123 4567' }
            });

            await expect(client.send('Any Group', { text: 'x' })).resolves.toEqual({ ok: true });
            expect(latest().sent[0].jid).toBe('27821234567@s.whatsapp.net');
            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('WHATSAPP_DEV_DESTINATION'),
                expect.objectContaining({ groupName: 'Any Group' })
            );
            client.stop();
        });

        it('sends one message at a time, spaced by the gap', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const { client, latest } = setup({ client: { sendGapMs: 2000 } });
            await client.start();
            latest().emit({ connection: 'open' });
            await vi.advanceTimersByTimeAsync(0);

            const a = client.send('Saturday 5s', { text: 'a' });
            const b = client.send('Saturday 5s', { text: 'b' });
            await vi.advanceTimersByTimeAsync(0);
            expect(latest().sent.map((s) => s.content.text)).toEqual(['a']);

            await vi.advanceTimersByTimeAsync(2000);
            await Promise.all([a, b]);
            expect(latest().sent.map((s) => s.content.text)).toEqual(['a', 'b']);
            client.stop();
        });

        // Group members whose device could not decrypt ask for a resend; Baileys calls
        // getMessage for the original, which must still be available.
        it('remembers sent messages for retry requests', async () => {
            const { client } = await connected();
            await client.send('Saturday 5s', { text: 'x' });
            expect(client.getSentMessage('m1')).toEqual({ conversation: 'x' });
            expect(client.getSentMessage('unknown')).toBeUndefined();
            client.stop();
        });
    });

    describe('listTargets', () => {
        it('lists group names, sorted, re-reading them first', async () => {
            const { client, latest } = await connected({
                fake: {
                    groups: [
                        { id: 'b@g.us', subject: 'Saturday 5s' },
                        { id: 'a@g.us', subject: 'Leagr Development' }
                    ]
                }
            });
            latest().groups = [...latest().groups, { id: 'c@g.us', subject: 'New Group' }];
            await expect(client.listTargets()).resolves.toEqual([
                'Leagr Development',
                'New Group',
                'Saturday 5s'
            ]);
            client.stop();
        });

        it('is null while offline', async () => {
            const { client } = setup();
            await client.start();
            await expect(client.listTargets()).resolves.toBeNull();
        });
    });

    describe('checkTarget', () => {
        it('classifies a group name against the current groups', async () => {
            const { client } = await connected({
                fake: {
                    groups: [
                        { id: 'a@g.us', subject: 'Saturday 5s' },
                        { id: 'b@g.us', subject: 'Footy' },
                        { id: 'c@g.us', subject: 'Footy' }
                    ]
                }
            });
            await expect(client.checkTarget('Saturday 5s')).resolves.toBe('valid');
            await expect(client.checkTarget('Footy')).resolves.toBe('ambiguous');
            await expect(client.checkTarget('Nope')).resolves.toBe('not-found');
            client.stop();
        });

        it('is not-connected while offline', async () => {
            const { client } = setup();
            await client.start();
            await expect(client.checkTarget('Saturday 5s')).resolves.toBe('not-connected');
        });
    });
});
