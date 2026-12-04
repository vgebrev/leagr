import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
const start = vi.fn();
const stop = vi.fn();
const createScheduler = vi.fn(() => ({ start, stop, tick: vi.fn() }));
vi.mock('#lib/server/scheduler.js', () => ({
    createScheduler: (/** @type {any} */ o) => createScheduler(o)
}));

const startWhatsApp = vi.fn();
const stopWhatsApp = vi.fn();
vi.mock('#lib/server/whatsapp.js', () => ({
    startWhatsApp: (/** @type {any} */ o) => startWhatsApp(o),
    stopWhatsApp: () => stopWhatsApp()
}));

const registerNotifications = vi.fn(() => () => {});
const createNotifications = vi.fn(() => ({ register: registerNotifications }));
vi.mock('#lib/server/notifications.js', () => ({
    createNotifications: (/** @type {any} */ o) => createNotifications(o)
}));

const { startBackgroundServices } = await import('#lib/server/backgroundServices.js');
const { createEventBus } = await import('#lib/server/events.js');
const { logger } = await import('#lib/server/logger.js');

describe('startBackgroundServices', () => {
    /** @type {{stop: () => void} | null} */
    let handle = null;

    beforeEach(() => vi.clearAllMocks());
    afterEach(() => handle?.stop());

    it('logs every application event', () => {
        const bus = createEventBus();
        handle = startBackgroundServices({ bus, schedulerEnabled: false });

        bus.emit('registration.opened', { leagueId: 'pirates', date: '2026-12-05' });

        expect(logger.info).toHaveBeenCalledWith('[events] registration.opened', {
            leagueId: 'pirates',
            date: '2026-12-05'
        });
    });

    it('starts the scheduler on the same bus when enabled', () => {
        const bus = createEventBus();
        handle = startBackgroundServices({ bus, schedulerEnabled: true });

        expect(createScheduler).toHaveBeenCalledWith({ bus });
        expect(start).toHaveBeenCalled();
    });

    it('does not start the scheduler when disabled', () => {
        handle = startBackgroundServices({ bus: createEventBus(), schedulerEnabled: false });
        expect(createScheduler).not.toHaveBeenCalled();
    });

    it('starts WhatsApp with its options when configured, and stops it on stop()', () => {
        const options = { authPath: '/data/whatsapp-auth', devDestination: '27820000000' };
        handle = startBackgroundServices({
            bus: createEventBus(),
            schedulerEnabled: false,
            whatsapp: options
        });
        expect(startWhatsApp).toHaveBeenCalledWith(options);
        expect(registerNotifications).toHaveBeenCalled();

        handle.stop();
        handle = null;
        expect(stopWhatsApp).toHaveBeenCalled();
    });

    it('leaves WhatsApp off when not configured', () => {
        handle = startBackgroundServices({ bus: createEventBus(), schedulerEnabled: false });
        expect(startWhatsApp).not.toHaveBeenCalled();
        expect(createNotifications).not.toHaveBeenCalled();
    });

    // Dev-server hook reloads call init again: never run two schedulers or double-log.
    it('stops the previous instance when started again', () => {
        const bus = createEventBus();
        startBackgroundServices({ bus, schedulerEnabled: true });
        handle = startBackgroundServices({ bus, schedulerEnabled: true });

        expect(stop).toHaveBeenCalledTimes(1);
        vi.mocked(logger.info).mockClear();
        bus.emit('registration.opened', { leagueId: 'pirates', date: '2026-12-05' });
        expect(logger.info).toHaveBeenCalledTimes(1);
    });
});
