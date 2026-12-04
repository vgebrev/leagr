import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

const saveConsolidatedSettings = vi.fn(async (_date, _league, s) => s);
vi.mock('#lib/server/settings.js', () => ({
    getConsolidatedSettings: vi.fn(),
    saveConsolidatedSettings: (/** @type {any[]} */ ...a) => saveConsolidatedSettings(...a)
}));
vi.mock('#lib/server/league.js', () => ({
    validateLeagueForAPI: () => ({ leagueId: 'pirates', isValid: true })
}));

const { POST } = await import('../../../../src/routes/api/settings/+server.js');

const DATE = '2026-12-05';

/** @param {unknown} body */
function post(body) {
    return POST({
        request: new Request(`http://pirates.leagr.co.za/api/settings?date=${DATE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }),
        url: new URL(`http://pirates.leagr.co.za/api/settings?date=${DATE}`),
        locals: { leagueId: 'pirates', isAdmin: true }
    });
}

describe('POST /api/settings: whatsapp block', () => {
    beforeEach(() => vi.clearAllMocks());

    it('saves a normalised block', async () => {
        await post({
            playerLimit: 24,
            whatsapp: { enabled: true, groupName: ' Saturday 5s ', jid: 'x@g.us' }
        });

        expect(saveConsolidatedSettings).toHaveBeenCalledWith(DATE, 'pirates', {
            playerLimit: 24,
            whatsapp: {
                enabled: true,
                groupName: 'Saturday 5s',
                notifications: { registrationOpen: true, drawReplay: true, playerRemoved: true }
            }
        });
    });

    it('rejects an invalid block without saving anything', async () => {
        await expect(post({ playerLimit: 24, whatsapp: { enabled: true } })).rejects.toSatisfy(
            (/** @type {unknown} */ e) => isHttpError(e) && e.status === 400
        );
        expect(saveConsolidatedSettings).not.toHaveBeenCalled();
    });

    it('leaves settings without a whatsapp block untouched', async () => {
        await post({ playerLimit: 20 });
        expect(saveConsolidatedSettings).toHaveBeenCalledWith(DATE, 'pirates', { playerLimit: 20 });
    });
});
