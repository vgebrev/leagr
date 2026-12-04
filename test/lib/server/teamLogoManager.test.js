import { describe, it, expect, vi, beforeEach } from 'vitest';

const env = { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-image-2' };
vi.mock('$app/env/private', () => ({
    get OPENAI_API_KEY() {
        return env.OPENAI_API_KEY;
    },
    get OPENAI_MODEL() {
        return env.OPENAI_MODEL;
    }
}));
const generateTeamLogo = vi.fn();
vi.mock('#lib/server/openaiImageClient.js', () => ({
    generateTeamLogo: (/** @type {any[]} */ ...a) => generateTeamLogo(...a),
    pickBadgeShapes: (/** @type {number} */ n) => Array(n).fill('shield')
}));
vi.mock('#lib/server/imageProcessor.js', () => ({
    removeCornerBackground: async (/** @type {Buffer} */ b) => b
}));
vi.mock('#lib/server/logger.js', () => ({
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const { createTeamLogoManager } = await import('#lib/server/teamLogoManager.js');

const DATE = '2026-12-05';
const TEAMS = { 'Blue Crabs': ['A'], 'White Sparks': ['B'] };

/** A manager with storage stubbed, so only the generation outcome is under test. */
function manager() {
    const m = createTeamLogoManager().setLeague('pirates');
    vi.spyOn(m, 'hasLogo').mockResolvedValue(false);
    vi.spyOn(m, 'saveRawLogo').mockResolvedValue(undefined);
    vi.spyOn(m, 'saveLogo').mockResolvedValue('logo.webp');
    return m;
}

// The draw-media pipeline waits on this outcome before recording the replay.
describe('generateLogosForDraw outcome', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        env.OPENAI_API_KEY = 'sk-test';
        generateTeamLogo.mockResolvedValue(Buffer.from('png'));
    });

    it("is 'ready' when every team's logo was generated", async () => {
        await expect(manager().generateLogosForDraw(DATE, TEAMS)).resolves.toBe('ready');
        expect(generateTeamLogo).toHaveBeenCalledTimes(2);
    });

    it("is 'ready' when logos already existed", async () => {
        const m = manager();
        vi.mocked(m.hasLogo).mockResolvedValue(true);
        await expect(m.generateLogosForDraw(DATE, TEAMS)).resolves.toBe('ready');
        expect(generateTeamLogo).not.toHaveBeenCalled();
    });

    it("is 'partial' when any team's logo failed", async () => {
        generateTeamLogo
            .mockResolvedValueOnce(Buffer.from('png'))
            .mockRejectedValueOnce(new Error('rate limited'));
        await expect(manager().generateLogosForDraw(DATE, TEAMS)).resolves.toBe('partial');
    });

    it("is 'disabled' without an API key", async () => {
        env.OPENAI_API_KEY = '';
        await expect(manager().generateLogosForDraw(DATE, TEAMS)).resolves.toBe('disabled');
        expect(generateTeamLogo).not.toHaveBeenCalled();
    });
});
