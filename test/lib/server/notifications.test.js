import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { createNotifications, leagueLink, displayTeamName, plainText } =
    await import('#lib/server/notifications.js');
const { createEventBus } = await import('#lib/server/events.js');
const { logger } = await import('#lib/server/logger.js');

const APP_URL = 'https://leagr.co.za';
const DATE = '2026-12-05';
const OG = Buffer.from('og-image');
const CODE = 'AB12-CD34-EF56';
const LINK = `https://pirates.leagr.co.za/players?date=${DATE}&code=${CODE}`;

/** @param {Partial<WhatsAppSettings>} [whatsapp] */
function league(whatsapp = {}) {
    return {
        id: 'pirates',
        name: 'Pirates Saturday Footy',
        accessCode: CODE,
        settings: /** @type {LeagueSettings} */ (
            /** @type {unknown} */ ({
                whatsapp: { enabled: true, groupName: 'Saturday 5s', ...whatsapp }
            })
        )
    };
}

/**
 * A bus with notifications registered against a recording client.
 * @param {{info?: LeagueInfo | null, now?: Date}} [options]
 */
function setup({ info = league(), now = new Date(2026, 11, 3, 9, 0) } = {}) {
    const bus = createEventBus();
    const send = vi.fn(async () => ({ ok: true }));
    const notifications = createNotifications({
        bus,
        appUrl: APP_URL,
        getClient: () => /** @type {any} */ ({ send }),
        loadLeagueInfo: () => info,
        loadPreviewImage: async () => OG,
        now: () => now
    });
    const off = notifications.register();
    return { bus, send, off };
}

/** @param {Record<string, unknown>} [overrides] */
const removed = (overrides = {}) => ({
    leagueId: 'pirates',
    date: DATE,
    playerName: 'Sipho',
    wasAvailable: true,
    team: null,
    availableCount: 22,
    playerLimit: 24,
    nextOnWaitingList: null,
    ...overrides
});

describe('notifications', () => {
    beforeEach(() => vi.clearAllMocks());

    describe('registration.opened', () => {
        it('posts the registration link with a preview to the league group', async () => {
            const { bus, send } = setup();
            bus.emit('registration.opened', { leagueId: 'pirates', date: DATE });

            await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
            expect(send).toHaveBeenCalledWith('Saturday 5s', {
                text: `📋 *Registration is open for Saturday 5 December*\n${LINK}`,
                preview: {
                    url: LINK,
                    title: 'Players > Pirates Saturday Footy > Leagr',
                    description:
                        "Sign up for Pirates Saturday Footy on Saturday 5 December. See who's in and how many spots are left.",
                    image: OG
                }
            });
        });

        it.each([
            ['WhatsApp is disabled for the league', league({ enabled: false })],
            [
                'the notification is switched off',
                league({
                    notifications: {
                        registrationOpen: false,
                        drawReplay: true,
                        playerRemoved: true
                    }
                })
            ],
            ['no group is configured', league({ groupName: '' })],
            ['the league has no whatsapp block', { ...league(), settings: undefined }],
            ['the league cannot be loaded', null]
        ])('sends nothing when %s', async (_label, info) => {
            const { bus, send } = setup({ info: /** @type {any} */ (info) });
            bus.emit('registration.opened', { leagueId: 'pirates', date: DATE });
            await new Promise((r) => setTimeout(r, 10));
            expect(send).not.toHaveBeenCalled();
        });

        it('still sends, without an image, when the preview image cannot be read', async () => {
            const bus = createEventBus();
            const send = vi.fn(async () => ({ ok: true }));
            createNotifications({
                bus,
                appUrl: APP_URL,
                getClient: () => /** @type {any} */ ({ send }),
                loadLeagueInfo: () => league(),
                loadPreviewImage: async () => null
            }).register();

            bus.emit('registration.opened', { leagueId: 'pirates', date: DATE });

            await vi.waitFor(() => expect(send).toHaveBeenCalled());
            expect(/** @type {any} */ (send.mock.calls[0])[1].preview).not.toHaveProperty('image');
        });

        it('logs a failed send', async () => {
            const { bus, send } = setup();
            send.mockResolvedValueOnce(
                /** @type {any} */ ({ ok: false, reason: 'group-not-found' })
            );
            bus.emit('registration.opened', { leagueId: 'pirates', date: DATE });
            await vi.waitFor(() =>
                expect(logger.warn).toHaveBeenCalledWith(
                    expect.stringContaining('not sent'),
                    expect.objectContaining({
                        leagueId: 'pirates',
                        event: 'registration.opened',
                        reason: 'group-not-found'
                    })
                )
            );
        });

        it('stops after unregister', async () => {
            const { bus, send, off } = setup();
            off();
            bus.emit('registration.opened', { leagueId: 'pirates', date: DATE });
            await new Promise((r) => setTimeout(r, 10));
            expect(send).not.toHaveBeenCalled();
        });
    });

    describe('player.removed', () => {
        it('names the team a drawn player left, and who is next', async () => {
            const { bus, send } = setup();
            bus.emit('player.removed', removed({ team: 'blue crabs', nextOnWaitingList: 'Thabo' }));

            await vi.waitFor(() => expect(send).toHaveBeenCalled());
            expect(send).toHaveBeenCalledWith('Saturday 5s', {
                text:
                    `⚠️ *Sipho has dropped out of Blue Crabs for Saturday 5 December*\n` +
                    `Next on the waiting list: Thabo`
            });
        });

        it('gives the places taken for an active-list player, and an empty waiting list', async () => {
            const { bus, send } = setup();
            bus.emit('player.removed', removed());

            await vi.waitFor(() => expect(send).toHaveBeenCalled());
            expect(/** @type {any} */ (send.mock.calls[0])[1].text).toBe(
                `⚠️ *Sipho has dropped out for Saturday 5 December*\n` +
                    `22 of 24 places taken. Nobody on the waiting list.`
            );
        });

        it('sends nothing for a waiting-list player: no place was freed', async () => {
            const { bus, send } = setup();
            bus.emit('player.removed', removed({ wasAvailable: false }));
            await new Promise((r) => setTimeout(r, 10));
            expect(send).not.toHaveBeenCalled();
        });

        it('sends nothing when the notification is switched off', async () => {
            const { bus, send } = setup({
                info: league({
                    notifications: {
                        registrationOpen: true,
                        drawReplay: true,
                        playerRemoved: false
                    }
                })
            });
            bus.emit('player.removed', removed());
            await new Promise((r) => setTimeout(r, 10));
            expect(send).not.toHaveBeenCalled();
        });

        // An admin tidying up an unlocked past session is not a dropout.
        it('sends nothing once the session has ended', async () => {
            const { bus, send } = setup({ now: new Date(2026, 11, 5, 18, 0) });
            bus.emit('player.removed', removed());
            await new Promise((r) => setTimeout(r, 10));
            expect(send).not.toHaveBeenCalled();
        });

        // Names are free text: they must not be able to break the message's formatting.
        it("strips WhatsApp formatting characters from the player's name", async () => {
            const { bus, send } = setup();
            bus.emit('player.removed', removed({ playerName: '*Big* _Mike_ ~x~ `y`' }));

            await vi.waitFor(() => expect(send).toHaveBeenCalled());
            expect(/** @type {any} */ (send.mock.calls[0])[1].text).toMatch(
                /^⚠️ \*Big Mike x y has dropped out/
            );
        });
    });
});

describe('teams.drawn', () => {
    const VIDEO = Buffer.from('video');
    const IMAGE = Buffer.from('image');
    const TEAMS = `https://pirates.leagr.co.za/teams?date=${DATE}`;

    /**
     * @param {{info?: LeagueInfo, claimed?: boolean, video?: any, image?: any, configured?: boolean}} [options]
     */
    function drawSetup({
        info = league(),
        claimed = true,
        video = { ok: true, data: VIDEO },
        image = { ok: true, data: IMAGE },
        configured = true
    } = {}) {
        const bus = createEventBus();
        /** @type {string[]} */
        const order = [];
        const send = vi.fn(async (_group, /** @type {any} */ message) => {
            order.push(message.video ? 'send-video' : 'send-image');
            return { ok: true };
        });
        const capture = vi.fn(async (/** @type {any} */ request) => {
            order.push(`capture-${request.kind}`);
            return request.kind === 'video' ? video : image;
        });
        const sleep = vi.fn(async (/** @type {number} */ ms) => {
            order.push(`sleep-${ms}`);
        });
        const claimDrawMedia = vi.fn(async () => claimed);
        const nextTrack = vi.fn(async () => 'b.mp3');
        createNotifications({
            bus,
            appUrl: APP_URL,
            getClient: () => /** @type {any} */ ({ send }),
            loadLeagueInfo: () => info,
            loadPreviewImage: async () => OG,
            captureClient: { configured, capture, tracks: async () => ['a.mp3', 'b.mp3'] },
            claimDrawMedia,
            nextTrack,
            sleep,
            random: () => 0.5
        }).register();
        const done = async () => {
            bus.emit('teams.drawn', { leagueId: 'pirates', date: DATE, logos: 'ready' });
            await new Promise((r) => setTimeout(r, 20));
        };
        return { done, send, capture, sleep, claimDrawMedia, nextTrack, order };
    }

    it('captures both, sends the video, then the teams image 60-90 s later', async () => {
        const { done, send, capture, claimDrawMedia, order } = drawSetup();
        await done();

        expect(claimDrawMedia).toHaveBeenCalledWith('pirates', DATE);
        expect(order).toEqual([
            'capture-video',
            'capture-image',
            'send-video',
            'sleep-75000',
            'send-image'
        ]);
        expect(capture).toHaveBeenCalledWith({
            url: `${TEAMS}&capture=replay&code=${CODE}`,
            kind: 'video',
            clipSelector: '[data-capture-clip]',
            track: 'b.mp3'
        });
        expect(capture).toHaveBeenCalledWith({
            url: `${TEAMS}&capture=teams&code=${CODE}`,
            kind: 'image',
            clipSelector: '[data-capture-clip]',
            viewport: { width: 430, height: 1800 }
        });
        expect(send).toHaveBeenNthCalledWith(1, 'Saturday 5s', {
            video: VIDEO,
            caption: '🎲 *The draw for Saturday 5 December is done!*'
        });
        expect(send).toHaveBeenNthCalledWith(2, 'Saturday 5s', {
            image: IMAGE,
            caption: '⚽ *Teams for Saturday 5 December*'
        });
    });

    it("takes the soundtrack from the league's pool of the service's tracks", async () => {
        const { done, nextTrack } = drawSetup();
        await done();
        expect(nextTrack).toHaveBeenCalledWith('pirates', ['a.mp3', 'b.mp3']);
    });

    it('does nothing once the first-draw marker is taken', async () => {
        const { done, capture, send } = drawSetup({ claimed: false });
        await done();
        expect(capture).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it('does not claim the marker when the notification is off', async () => {
        const { done, claimDrawMedia, capture } = drawSetup({
            info: league({
                notifications: { registrationOpen: true, drawReplay: false, playerRemoved: true }
            })
        });
        await done();
        expect(claimDrawMedia).not.toHaveBeenCalled();
        expect(capture).not.toHaveBeenCalled();
    });

    // Claiming without a capture service would use up the one send for nothing.
    it('does not claim the marker when no capture service is configured', async () => {
        const { done, claimDrawMedia } = drawSetup({ configured: false });
        await done();
        expect(claimDrawMedia).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('CAPTURE_URL'),
            expect.anything()
        );
    });

    it('still sends the image at the same point when the video fails', async () => {
        const { done, order } = drawSetup({ video: { ok: false, reason: '504: timeout' } });
        await done();
        expect(order).toEqual(['capture-video', 'capture-image', 'sleep-75000', 'send-image']);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('capture failed'),
            expect.objectContaining({ kind: 'video', reason: '504: timeout' })
        );
    });

    it('sends the video alone when the image fails', async () => {
        const { done, order } = drawSetup({ image: { ok: false, reason: 'boom' } });
        await done();
        expect(order).toEqual(['capture-video', 'capture-image', 'send-video']);
    });
});

describe('leagueLink', () => {
    it('builds the league subdomain URL with date and access code', () => {
        expect(leagueLink(APP_URL, 'pirates', '/players', { date: DATE, code: CODE })).toBe(LINK);
    });

    it('keeps a port, and omits a missing code', () => {
        expect(leagueLink('http://localhost:5173', 'pirates', '/teams', { date: DATE })).toBe(
            `http://pirates.localhost:5173/teams?date=${DATE}`
        );
    });

    it('adds extra parameters in order, skipping undefined ones', () => {
        expect(
            leagueLink(APP_URL, 'p', '/teams', { date: DATE, capture: 'replay', code: undefined })
        ).toBe(`https://p.leagr.co.za/teams?date=${DATE}&capture=replay`);
    });

    it('encodes the code', () => {
        expect(leagueLink(APP_URL, 'p', '/players', { date: DATE, code: 'a&b' })).toContain(
            'code=a%26b'
        );
    });
});

describe('displayTeamName', () => {
    it('title-cases stored team keys', () => {
        expect(displayTeamName('blue crabs')).toBe('Blue Crabs');
        expect(displayTeamName('orange')).toBe('Orange');
    });
});

describe('plainText', () => {
    it('removes formatting characters and collapses whitespace', () => {
        expect(plainText('  *a*  _b_ ~c~ `d`  ')).toBe('a b c d');
    });
});
