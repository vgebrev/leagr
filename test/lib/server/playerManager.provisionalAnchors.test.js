import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createPlayerManager } from '#lib/server/playerManager.js';
import { createTeamGenerator } from '#lib/server/teamGenerator.js';
import fs from 'fs/promises';
import path from 'path';

const LEAGUE = 'test-provisional-anchors';
const DATA_PATH = path.join(process.cwd(), 'data', LEAGUE);
const DATE = '2026-02-14';

/** A player whose history stores eloGames in the given shape. */
const player = (rating, attacking, control, eloGames) => ({
    appearances: 20,
    rankingPoints: 100,
    elo: { rating, gamesPlayed: 140, lastDecayAt: '2026-02-07' },
    attackingRating: attacking,
    controlRating: control,
    history: {
        '2026-02-07': { ratings: { elo: rating, eloGames, attacking, control } }
    }
});

describe('PlayerManager provisional anchors', () => {
    beforeEach(() => fs.mkdir(DATA_PATH, { recursive: true }));
    afterEach(() => fs.rm(DATA_PATH, { recursive: true, force: true }));

    it.each([
        ['{ allTime, season }', { allTime: 140, season: 30 }],
        ['a plain number (older files)', 140]
    ])('rates a newcomer as the draw does when eloGames is %s', async (_, eloGames) => {
        // Strong has the lowest attack, Weak the lowest ELO: the anchor is Weak's own ratings.
        const rankings = {
            calculatedDates: ['2026-02-07'],
            rankingMetadata: {},
            players: {
                Strong: player(1200, 0.1, 0.9, eloGames),
                Weak: player(900, 0.6, 0.4, eloGames)
            }
        };
        const available = ['Strong', 'Weak', 'Newcomer'];
        await fs.writeFile(path.join(DATA_PATH, 'rankings-2026.json'), JSON.stringify(rankings));
        await fs.writeFile(
            path.join(DATA_PATH, `${DATE}.json`),
            JSON.stringify({ players: { available, waitingList: [] } })
        );

        const { players } = await createPlayerManager()
            .setDate(DATE)
            .setLeague(LEAGUE)
            .getAllDataWithElo();
        const shown = players.available.find((p) => p.name === 'Newcomer');

        expect(shown).toMatchObject({ elo: 891, actualElo: 1000, isProvisional: true });

        const generator = createTeamGenerator().setRankings(rankings);
        const drawn = generator.getProvisionalPlayerData(
            'Newcomer',
            generator.prepareAnchors(available)
        );
        expect(shown.elo).toBe(drawn.elo);
        expect(shown.attackingRating).toBeCloseTo(drawn.attackingRating, 6);
        expect(shown.controlRating).toBeCloseTo(drawn.controlRating, 6);
    });
});
