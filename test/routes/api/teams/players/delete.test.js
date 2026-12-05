import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const getData = vi.fn();
const removePlayerFromTeam = vi.fn();
const removePlayer = vi.fn();
const getAllDataWithElo = vi.fn();
const getOwnedPlayersForCurrentClient = vi.fn();

/** A chainable stand-in for the real fluent manager. */
function managerStub() {
    const stub = {
        setDate: () => stub,
        setLeague: () => stub,
        setAccessControl: () => stub,
        getData: (/** @type {any} */ o) => getData(o),
        removePlayerFromTeam: (/** @type {any[]} */ ...a) => removePlayerFromTeam(...a),
        removePlayer: (/** @type {any} */ n) => removePlayer(n),
        getAllDataWithElo: () => getAllDataWithElo(),
        getOwnedPlayersForCurrentClient: () => getOwnedPlayersForCurrentClient()
    };
    return stub;
}

vi.mock('#lib/server/playerManager.js', () => ({ createPlayerManager: () => managerStub() }));
vi.mock('#lib/server/playerAccessControl.js', () => ({
    createPlayerAccessControl: () => ({ setContext: () => ({}) })
}));
const recordNoShow = vi.fn();
vi.mock('#lib/server/discipline.js', () => ({
    createDisciplineManager: () => ({
        setLeague() {
            return this;
        },
        recordNoShow: (/** @type {any[]} */ ...a) => recordNoShow(...a),
        updateSuspensionReadinessIfNeeded: vi.fn()
    })
}));
const emit = vi.fn();
vi.mock('#lib/server/events.js', () => ({ appEvents: { emit: (...a) => emit(...a) } }));
vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { DELETE } = await import('../../../../../src/routes/api/teams/players/+server.js');

const DATE = '2026-09-15';

/** @param {Record<string, unknown>} body */
function del(body) {
    return DELETE({
        request: new Request(`http://pirates.leagr.co.za/api/teams/players?date=${DATE}`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }),
        url: new URL(`http://pirates.leagr.co.za/api/teams/players?date=${DATE}`),
        locals: {
            leagueId: 'pirates',
            leagueInfo: { id: 'pirates' },
            clientId: 'lcid_test',
            isAdmin: false,
            adminUnlockDate: null
        }
    });
}

describe('DELETE /api/teams/players', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Pin the clock so the fixed DATE never trips the competition-ended gate.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(`${DATE}T08:00:00`));
        getData.mockResolvedValue({
            settings: { [DATE]: {}, competitionDays: [6], playerLimit: 24 }
        });
        removePlayerFromTeam.mockResolvedValue({
            players: { available: ['A', 'B'], waitingList: ['Thabo', 'Kim'] },
            teams: { 'white atoms': ['A'], 'blue eagles': ['B'] },
            previous: { location: 'available', teamName: 'white atoms', isAssigned: true }
        });
        getAllDataWithElo.mockResolvedValue({ players: {}, teams: {} });
        getOwnedPlayersForCurrentClient.mockResolvedValue([]);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('player.removed event', () => {
        it('is raised when a player is removed completely from a team', async () => {
            await del({ playerName: 'Mike W', teamName: 'white atoms', action: 'remove' });

            expect(emit).toHaveBeenCalledWith('player.removed', {
                leagueId: 'pirates',
                date: DATE,
                playerName: 'Mike W',
                wasAvailable: true,
                team: 'white atoms',
                availableCount: 2,
                playerLimit: 24,
                nextOnWaitingList: 'Thabo'
            });
        });

        it('uses the day-level player limit when one is set', async () => {
            getData.mockResolvedValue({
                settings: { [DATE]: { playerLimit: 18 }, competitionDays: [6], playerLimit: 24 }
            });

            await del({ playerName: 'Mike W', teamName: 'white atoms', action: 'remove' });

            expect(emit).toHaveBeenCalledWith(
                'player.removed',
                expect.objectContaining({ playerLimit: 18 })
            );
        });

        // Moving to the waiting list shuffles teams or parks a latecomer - not a dropout.
        it.each(['waitingList', 'unassign', 'no-show'])('is not raised for %s', async (action) => {
            await del({ playerName: 'Mike W', teamName: 'white atoms', action });

            expect(removePlayerFromTeam).toHaveBeenCalled();
            expect(emit).not.toHaveBeenCalled();
        });

        it('is not raised for the default action (waiting list)', async () => {
            await del({ playerName: 'Mike W', teamName: 'white atoms' });

            expect(emit).not.toHaveBeenCalled();
        });

        it('is not raised when the removal fails', async () => {
            removePlayerFromTeam.mockRejectedValue(new Error('not assigned'));

            await expect(
                del({ playerName: 'Mike W', teamName: 'white atoms', action: 'remove' })
            ).rejects.toBeDefined();

            expect(emit).not.toHaveBeenCalled();
        });
    });

    it('does not add the prior location to the response', async () => {
        const response = await del({
            playerName: 'Mike W',
            teamName: 'white atoms',
            action: 'remove'
        });
        expect(await response.json()).not.toHaveProperty('previous');
    });
});
