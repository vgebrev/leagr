import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const generateLogosForDraw = vi.fn();
const generateTeams = vi.fn();
const emit = vi.fn();

/** A chainable stand-in for the real fluent player manager. */
function playerManagerStub() {
    const stub = {
        setDate: () => stub,
        setLeague: () => stub,
        setAccessControl: () => stub,
        getData: async () => ({
            players: { available: ['A', 'B', 'C', 'D'], waitingList: [] },
            settings: {
                competitionDays: [6],
                playerLimit: 24,
                registrationWindow: { enabled: false },
                teamLogos: settings.teamLogos
            }
        }),
        validateAndCleanup: async () => {},
        getAllDataWithElo: async () => ({ teams: { Blue: [], White: [] } }),
        getOwnedPlayersForCurrentClient: async () => []
    };
    return stub;
}

/** A chainable stand-in for the team generator. */
function teamGeneratorStub() {
    /** @type {Record<string, any>} */
    const stub = {};
    for (const m of [
        'setLeague',
        'setSettings',
        'setPlayers',
        'setRankings',
        'setPreviousYearRankings',
        'setTeammateHistory',
        'setOverduePairs',
        'setHistoryRecording'
    ]) {
        stub[m] = () => stub;
    }
    stub.generateTeams = (/** @type {any[]} */ ...a) => generateTeams(...a);
    return stub;
}

/** @type {{teamLogos: {enabled: boolean} | undefined}} */
const settings = { teamLogos: undefined };

vi.mock('#lib/server/playerManager.js', () => ({
    createPlayerManager: () => playerManagerStub(),
    PlayerError: class PlayerError extends Error {}
}));
vi.mock('#lib/server/teamGenerator.js', () => ({
    createTeamGenerator: () => teamGeneratorStub(),
    TeamError: class TeamError extends Error {}
}));
vi.mock('#lib/server/playerAccessControl.js', () => ({
    createPlayerAccessControl: () => ({ setContext: () => ({}) })
}));
vi.mock('#lib/server/teamGenerationContext.js', () => ({
    buildTeamGenerationContext: async () => ({
        rankings: {},
        previousYearRankings: null,
        teammateHistory: null,
        overduePairs: []
    })
}));
vi.mock('#lib/server/teamLogoManager.js', () => ({
    LOGO_WAIT_CEILING_MS: 5 * 60 * 1000,
    createTeamLogoManager: () => ({
        setLeague: () => ({
            generateLogosForDraw: (/** @type {any[]} */ ...a) => generateLogosForDraw(...a)
        })
    })
}));
vi.mock('#lib/server/league.js', () => ({
    validateLeagueForAPI: () => ({ leagueId: 'pirates', isValid: true })
}));
vi.mock('#lib/server/data.js', () => ({ data: { set: vi.fn(async () => ({})) } }));
vi.mock('#lib/server/events.js', () => ({
    appEvents: { emit: (/** @type {any[]} */ ...a) => emit(...a) }
}));
vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { POST } = await import('../../../../src/routes/api/teams/+server.js');
const { LOGO_WAIT_CEILING_MS } = await import('#lib/server/teamLogoManager.js');

const DATE = '2026-12-05';

function post() {
    return POST({
        request: new Request(`http://pirates.leagr.co.za/api/teams?date=${DATE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                method: 'seeded',
                teamConfig: { teams: 2, teamSizes: [2, 2] }
            })
        }),
        url: new URL(`http://pirates.leagr.co.za/api/teams?date=${DATE}`),
        locals: { leagueId: 'pirates', clientId: 'lcid_test', isAdmin: true, adminUnlockDate: null }
    });
}

describe('POST /api/teams: teams.drawn event', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(new Date(`${DATE}T08:00:00`));
        settings.teamLogos = { enabled: true };
        generateTeams.mockResolvedValue({
            teams: { Blue: ['A', 'B'], White: ['C', 'D'] },
            config: {},
            drawHistory: null
        });
    });

    afterEach(() => vi.useRealTimers());

    it('responds without waiting for logos, and emits once they have settled', async () => {
        /** @type {(v: string) => void} */
        let finishLogos = () => {};
        generateLogosForDraw.mockReturnValue(new Promise((r) => (finishLogos = r)));

        const response = await post();

        expect(response.status).toBe(200);
        expect(emit).not.toHaveBeenCalled();

        finishLogos('ready');
        await vi.waitFor(() =>
            expect(emit).toHaveBeenCalledWith('teams.drawn', {
                leagueId: 'pirates',
                date: DATE,
                logos: 'ready'
            })
        );
    });

    it("passes on a 'partial' outcome", async () => {
        generateLogosForDraw.mockResolvedValue('partial');
        await post();
        await vi.waitFor(() =>
            expect(emit).toHaveBeenCalledWith(
                'teams.drawn',
                expect.objectContaining({ logos: 'partial' })
            )
        );
    });

    it("emits 'disabled' straight away when the league has logos off", async () => {
        settings.teamLogos = { enabled: false };
        await post();
        await vi.waitFor(() =>
            expect(emit).toHaveBeenCalledWith(
                'teams.drawn',
                expect.objectContaining({ logos: 'disabled' })
            )
        );
        expect(generateLogosForDraw).not.toHaveBeenCalled();
    });

    it("gives up waiting after the ceiling and emits 'partial'", async () => {
        generateLogosForDraw.mockReturnValue(new Promise(() => {}));
        await post();
        expect(emit).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(LOGO_WAIT_CEILING_MS);

        expect(emit).toHaveBeenCalledWith(
            'teams.drawn',
            expect.objectContaining({ logos: 'partial' })
        );
    });

    it("treats a crashed logo run as 'partial'", async () => {
        generateLogosForDraw.mockRejectedValue(new Error('boom'));
        await post();
        await vi.waitFor(() =>
            expect(emit).toHaveBeenCalledWith(
                'teams.drawn',
                expect.objectContaining({ logos: 'partial' })
            )
        );
    });

    it('is not raised when team generation fails', async () => {
        generateTeams.mockRejectedValue(new Error('not enough players'));
        await expect(post()).rejects.toBeDefined();
        await vi.advanceTimersByTimeAsync(LOGO_WAIT_CEILING_MS);
        expect(emit).not.toHaveBeenCalled();
    });
});
