import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { createEventBus } = await import('#lib/server/events.js');
const { logger } = await import('#lib/server/logger.js');

const PAYLOAD = { leagueId: 'pirates', date: '2026-12-05' };

describe('createEventBus', () => {
    beforeEach(() => vi.clearAllMocks());

    it('delivers the payload to every listener of that event', () => {
        const bus = createEventBus();
        const a = vi.fn();
        const b = vi.fn();
        bus.on('registration.opened', a);
        bus.on('registration.opened', b);

        bus.emit('registration.opened', PAYLOAD);

        expect(a).toHaveBeenCalledWith(PAYLOAD);
        expect(b).toHaveBeenCalledWith(PAYLOAD);
    });

    it('does not deliver to listeners of other events', () => {
        const bus = createEventBus();
        const listener = vi.fn();
        bus.on('teams.drawn', listener);

        bus.emit('registration.opened', PAYLOAD);

        expect(listener).not.toHaveBeenCalled();
    });

    it('emitting with no listeners is a no-op', () => {
        const bus = createEventBus();
        expect(() => bus.emit('registration.opened', PAYLOAD)).not.toThrow();
    });

    it('stops delivering after unsubscribe', () => {
        const bus = createEventBus();
        const listener = vi.fn();
        const off = bus.on('registration.opened', listener);

        off();
        bus.emit('registration.opened', PAYLOAD);

        expect(listener).not.toHaveBeenCalled();
    });

    // The producer is an API route or the scheduler: nothing downstream may fail it.
    it('isolates a listener that throws: emit does not throw and later listeners still run', () => {
        const bus = createEventBus();
        const after = vi.fn();
        bus.on('registration.opened', () => {
            throw new Error('boom');
        });
        bus.on('registration.opened', after);

        expect(() => bus.emit('registration.opened', PAYLOAD)).not.toThrow();
        expect(after).toHaveBeenCalledWith(PAYLOAD);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('registration.opened'),
            expect.objectContaining({ error: 'boom' })
        );
    });

    it('catches and logs an async listener that rejects', async () => {
        const bus = createEventBus();
        bus.on('registration.opened', async () => {
            throw new Error('async boom');
        });

        bus.emit('registration.opened', PAYLOAD);
        await vi.waitFor(() =>
            expect(logger.error).toHaveBeenCalledWith(
                expect.stringContaining('registration.opened'),
                expect.objectContaining({ error: 'async boom' })
            )
        );
    });

    it('is synchronous: emit returns before an async listener finishes', () => {
        const bus = createEventBus();
        let finished = false;
        bus.on('registration.opened', async () => {
            await new Promise((r) => setTimeout(r, 10));
            finished = true;
        });

        bus.emit('registration.opened', PAYLOAD);

        expect(finished).toBe(false);
    });

    it('a listener unsubscribing during emit does not skip the next listener', () => {
        const bus = createEventBus();
        const second = vi.fn();
        /** @type {() => void} */
        let off = () => {};
        off = bus.on('registration.opened', () => off());
        bus.on('registration.opened', second);

        bus.emit('registration.opened', PAYLOAD);

        expect(second).toHaveBeenCalled();
    });
});
