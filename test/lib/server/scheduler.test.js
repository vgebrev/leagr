import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { createScheduler, CATCH_UP_MS } = await import('#lib/server/scheduler.js');
const { createEventBus } = await import('#lib/server/events.js');
const { logger } = await import('#lib/server/logger.js');

// Saturday 5 December 2026. With the default window (startDayOffset -2, startTime 07:30)
// registration opens on Thursday 3 December at 07:30 local time.
const SESSION = '2026-12-05';
const OPENS = new Date(2026, 11, 3, 7, 30);
const at = (/** @type {number} */ offsetMs) => new Date(OPENS.getTime() + offsetMs);
const MIN = 60_000;

/** @type {string} */
let root;

/**
 * @param {string} leagueId
 * @param {Record<string, any>} [settings]
 */
async function addLeague(leagueId, settings) {
    await mkdir(join(root, leagueId), { recursive: true });
    await writeFile(
        join(root, leagueId, 'info.json'),
        JSON.stringify({ id: leagueId, name: leagueId, ...(settings ? { settings } : {}) })
    );
}

/** @param {string} leagueId */
async function readState(leagueId) {
    return JSON.parse(await readFile(join(root, leagueId, 'scheduler.json'), 'utf-8'));
}

/**
 * A scheduler on the temp data root, with its clock pinned and its emits recorded.
 * @param {Date} now
 */
function setup(now) {
    const bus = createEventBus();
    /** @type {Array<{leagueId: string, date: string}>} */
    const opened = [];
    bus.on('registration.opened', (p) => {
        opened.push(p);
    });
    const clock = { now };
    const scheduler = createScheduler({ bus, dataRoot: root, now: () => clock.now });
    return { scheduler, opened, bus, clock };
}

describe('scheduler: registration.opened', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        root = await mkdtemp(join(tmpdir(), 'leagr-scheduler-'));
        await addLeague('pirates');
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it('does not emit before the window opens', async () => {
        const { scheduler, opened } = setup(at(-1));
        await scheduler.tick();
        expect(opened).toEqual([]);
        expect(existsSync(join(root, 'pirates', 'scheduler.json'))).toBe(false);
    });

    it('emits once the window has opened', async () => {
        const { scheduler, opened } = setup(at(0));
        await scheduler.tick();
        expect(opened).toEqual([{ leagueId: 'pirates', date: SESSION }]);
    });

    // Marker first: a crash between write and emit loses one notification, never sends two.
    it('has written the marker by the time listeners run', async () => {
        const { scheduler, bus } = setup(at(30_000));
        /** @type {unknown} */
        let stateSeenByListener = null;
        bus.on('registration.opened', () => {
            stateSeenByListener = JSON.parse(
                readFileSync(join(root, 'pirates', 'scheduler.json'), 'utf-8')
            );
        });
        await scheduler.tick();
        expect(stateSeenByListener).toMatchObject({
            'registration.opened': { [SESSION]: expect.any(String) }
        });
    });

    it('does not emit twice across ticks', async () => {
        const { scheduler, opened, clock } = setup(at(0));
        await scheduler.tick();
        clock.now = at(MIN);
        await scheduler.tick();
        clock.now = at(10 * MIN);
        await scheduler.tick();
        expect(opened).toHaveLength(1);
    });

    it('does not emit twice across a restart (a new scheduler on the same data)', async () => {
        const first = setup(at(0));
        await first.scheduler.tick();

        const second = setup(at(5 * MIN));
        await second.scheduler.tick();

        expect(first.opened).toHaveLength(1);
        expect(second.opened).toEqual([]);
    });

    it('catches up when the app was down at the opening time', async () => {
        const { scheduler, opened } = setup(at(CATCH_UP_MS - MIN));
        await scheduler.tick();
        expect(opened).toEqual([{ leagueId: 'pirates', date: SESSION }]);
    });

    it('stays silent once the catch-up window has passed', async () => {
        const { scheduler, opened } = setup(at(CATCH_UP_MS + MIN));
        await scheduler.tick();
        expect(opened).toEqual([]);
    });

    it('does nothing for a league with the registration window disabled', async () => {
        await addLeague('pirates', {
            registrationWindow: { enabled: false, startDayOffset: -2, startTime: '07:30' }
        });
        const { scheduler, opened } = setup(at(0));
        await scheduler.tick();
        expect(opened).toEqual([]);
    });

    it("uses the league's own window and competition days", async () => {
        // Sunday games, registration opening at 18:00 the evening before.
        await addLeague('sundays', {
            competitionDays: [0],
            registrationWindow: {
                enabled: true,
                startDayOffset: -1,
                startTime: '18:00',
                teamDrawDayOffset: 0,
                teamDrawTime: '08:00',
                endDayOffset: 0,
                endTime: '12:00'
            }
        });
        const { scheduler, opened } = setup(new Date(2026, 11, 5, 18, 0));
        await scheduler.tick();
        expect(opened).toEqual([{ leagueId: 'sundays', date: '2026-12-06' }]);
    });

    it('handles several leagues independently', async () => {
        await addLeague('sharks');
        const { scheduler, opened } = setup(at(0));
        await scheduler.tick();
        expect(opened).toEqual(
            expect.arrayContaining([
                { leagueId: 'pirates', date: SESSION },
                { leagueId: 'sharks', date: SESSION }
            ])
        );
        expect(opened).toHaveLength(2);
    });

    it('ignores directories that are not leagues', async () => {
        // whatsapp-auth is a reserved name; it never becomes a league even with an info.json.
        await mkdir(join(root, 'whatsapp-auth'), { recursive: true });
        await writeFile(join(root, 'whatsapp-auth', 'info.json'), '{}');
        await mkdir(join(root, 'no-info-here'), { recursive: true });
        await writeFile(join(root, 'stray-file.json'), '{}');

        const { scheduler, opened } = setup(at(0));
        await scheduler.tick();

        expect(opened).toEqual([{ leagueId: 'pirates', date: SESSION }]);
        expect(existsSync(join(root, 'whatsapp-auth', 'scheduler.json'))).toBe(false);
        expect(existsSync(join(root, 'no-info-here', 'scheduler.json'))).toBe(false);
    });

    it('does not emit when the marker cannot be written', async () => {
        // A directory where the state file should be makes the write fail.
        await mkdir(join(root, 'pirates', 'scheduler.json'));
        const { scheduler, opened } = setup(at(0));

        await scheduler.tick();

        expect(opened).toEqual([]);
        expect(logger.error).toHaveBeenCalled();
    });

    it('one broken league does not stop the others', async () => {
        await addLeague('sharks');
        await writeFile(join(root, 'pirates', 'info.json'), '{not json');
        const { scheduler, opened } = setup(at(0));

        await scheduler.tick();

        expect(opened).toEqual([{ leagueId: 'sharks', date: SESSION }]);
    });

    it('prunes markers for sessions long past', async () => {
        await writeFile(
            join(root, 'pirates', 'scheduler.json'),
            JSON.stringify({
                'registration.opened': {
                    '2026-01-03': '2026-01-01T05:30:00.000Z',
                    '2026-11-28': '2026-11-26T05:30:00.000Z'
                }
            })
        );
        const { scheduler } = setup(at(0));
        await scheduler.tick();

        const state = await readState('pirates');
        expect(Object.keys(state['registration.opened']).sort()).toEqual(['2026-11-28', SESSION]);
    });

    it('start() ticks immediately and then on the interval; stop() ends it', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            const { scheduler } = setup(at(-1));
            const tick = vi.spyOn(scheduler, 'tick');
            scheduler.start(60_000);
            expect(tick).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(60_000);
            expect(tick).toHaveBeenCalledTimes(2);
            scheduler.stop();
            vi.advanceTimersByTime(180_000);
            expect(tick).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});
